/**
 * The fake network the linking tests share: computers with real keys, pairing routes, links and
 * commands, on one relay domain.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'crypto';
import { vi } from 'vitest';
import { PaneError } from '../../../../../shared/paneError';
import { RemoteRequestError } from '../../../../../shared/remoteClient/remoteDaemonClient';
import { createDefaultRemoteDaemonConfig, type RemoteDaemonConfig } from '../../../../../shared/types/remoteDaemon';
import type { ComputerRoutesReport, RemoteComputer } from '../../../../../shared/types/remoteComputers';
import type { RelayComputer, RelayLinkLifetime, RelayPairedEvent } from '../../../../../shared/types/relay';
import { boundary, decodeBoundary, type JsonObject } from '../../../../../shared/validation/boundaryDecoder';
import type { AppConfig } from '../../../types/config';
import { PaneCommandRegistry, type PaneCommandValue } from '../../commandRegistry';
import { type RelayCommandClient, type RelayConnectionProfile } from '../../../../../shared/remoteClient/relay';
import { mayInvoke } from '../../accessLevel';
import { authenticateRemoteDaemonBearerToken } from '../../auth';
import type { PairingRoute } from '../../httpApiServer';
import { ComputerLinking, createPairingRoute } from '../computerLinking';
import { PairingExchange } from '../pairingExchange';
import { registerRelayCommands } from '../relayCommands';
import { RelayLinks, type CallComputer, type PostToComputer } from '../relayLinks';
import { signRenewal, type PostRenewal } from '../linkRenewal';
import { RelayPreviews } from '../relayPreviews';


export const DOMAIN = 'relay.test';
const nameSchema = boundary.object({ name: boundary.string });

export interface Computer {
  name: string;
  info: RelayComputer;
  registry: PaneCommandRegistry;
  /** A Pane from before access levels. */
  older: boolean;
  /** False for a Pane from before signed requests: it signs nothing, its listener answers 404 to one, and it doesn't know their commands. */
  signs: boolean;
  asleep: boolean;
  /** Answers every call with this refusal instead of running it. */
  refusesWith?: string;
  /** What it logged. */
  logs: string[];
  /** Config writes wait in order until this ends, as Pane's do behind one being written. */
  heldWrites?: Promise<void>;
  /** Holds a request before it runs. */
  beforeAnswer?(channel: string): Promise<void>;
  /** Runs before its renewal route answers: a test's chance to act between the two steps. */
  beforeRenewal?(signed: boolean): Promise<void>;
  links: RelayLinks;
  route: PairingRoute;
  paired: RelayPairedEvent[];
  config(): RemoteDaemonConfig;
  /** How many times its config was written, as Pane rewrites the file each time. */
  configWrites(): number;
  /** The names of the computers this one lists in `client.computers`. */
  listed(): string[];
  seed(computers: RemoteComputer[]): void;
  /** Client ids whose open connections were dropped. */
  disconnected: string[];
  /** Starts its Pane again, from what it saved. */
  restart(): void;
  link(lifetime?: RelayLinkLifetime, access?: 'read' | 'full'): Promise<string>;
  /** A phone redeems a code of this computer's, at its pairing route. */
  pairPhone(link: string, phoneId: string): ReturnType<PairingRoute['exchange']>;
  preview(link: string): Promise<PaneCommandValue>;
  redeem(link: string, access?: 'read' | 'full'): Promise<PaneCommandValue>;
  /** Turns "Keep this computer separate" on or off, as its own config holds it. */
  keepSeparate(on: boolean): void;
}

/**
 * Computers on one relay domain, each with its real pairing exchange, links, commands and pairing
 * route. The network stands in for the relay and the pairing listener: `/pair/*` goes to the
 * route, `/invoke` checks the token against the callee's clients and runs the command as that
 * client, as the listener does.
 */
/** A computer key's fingerprint and the id it names: the first 80 bits of the key's SHA-256 in base32 (relay/PROTOCOL.md). */
const keys = new Map<string, { privateKey: KeyObject; spki: Buffer }>();
/** A real P-256 key per seed, as each computer makes on first use. */
/** The relay key a computer made from `seed` holds, made once per seed. */
export function keyOf(seed: string): { privateKey: KeyObject; spki: Buffer } {
  let key = keys.get(seed);
  if (!key) {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    key = { privateKey: pair.privateKey, spki: pair.publicKey.export({ format: 'der', type: 'spki' }) };
    keys.set(seed, key);
  }
  return key;
}

export function relayIdentity(seed: string): Pick<RelayComputer, 'id' | 'fingerprint'> {
  const digest = createHash('sha256').update(keyOf(seed).spki).digest();
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = '';
  for (const byte of digest.subarray(0, 10)) bits += byte.toString(2).padStart(8, '0');
  let id = '';
  for (let at = 0; at < 80; at += 5) id += alphabet[Number.parseInt(bits.slice(at, at + 5), 2)];
  return { id, fingerprint: digest.toString('base64url') };
}

/** `signs: false`: every computer added is a Pane from before signed requests, which links by the older rules. */
export function network(options: { signs?: boolean } = {}) {
  let now = Date.parse('2026-11-15T09:00:00Z');
  const computers = new Map<string, Computer>();
  /** What the machine at each Tailscale name holds as its relay key; a name not here does not answer. */
  const tailnet = new Map<string, Pick<RelayComputer, 'id' | 'fingerprint'> | null | Promise<null>>();
  const at = (address: string) => {
    const computer = computers.get(new URL(address).hostname.split('.')[0]);
    if (!computer) throw new Error(`Nothing answers at ${address}`);
    return computer;
  };

  const post: PostToComputer = async (address, path, body) => {
    const { route } = at(address);
    // As the listener reads it: JSON off the wire.
    const request = decodeBoundary(JSON.parse(JSON.stringify(body)), boundary.jsonObject);
    const secret = String(request.secret);
    const result = path === '/pair/preview'
      ? await route.preview({ secret, source: '192.168.1.20' })
      : await route.exchange({ secret, label: String(request.label), known: decodeBoundary(request.known ?? [], boundary.array(boundary.string)), computer: request.computer, source: '192.168.1.20' });
    if (!result.ok) return { status: result.status, json: { ok: false, error: { code: result.code, message: result.message } } };
    if ('client' in result) {
      const { client, ...rest } = result;
      return { status: 200, json: { ...rest, clientId: client.id } };
    }
    return { status: 200, json: result };
  };

  /** Every token each computer sent, was sent or got back, by relay id: what it could have kept. */
  const seen = new Map<string, Set<string>>();
  /** Notes each `token` in what went by, read from its JSON text. */
  const saw = (by: string, text: string | undefined): void => {
    for (const match of (text ?? '').matchAll(/"token":"([^"]+)"/g)) {
      const tokens = seen.get(by) ?? new Set<string>();
      tokens.add(match[1]);
      seen.set(by, tokens);
    }
  };

  /** The pairing listener's `/pair/renew`, as it reads and writes JSON. */
  const renew: PostRenewal = async (peer, body) => {
    const callee = at(peer.address);
    if (callee.asleep) throw new Error(`${peer.name} did not answer within 15 seconds.`);
    // Pinned to its saved key or, with none, to its id; the fake network's addresses name the id.
    if (callee.info.id !== peer.id || (peer.fingerprint !== undefined && peer.fingerprint !== callee.info.fingerprint)) throw new Error(`${peer.name} showed a different key.`);
    const notFound = { status: 404, json: { ok: false, error: { code: 'ERR_REMOTE_DAEMON_HTTP_NOT_FOUND', message: 'No such endpoint' } } };
    // A Pane from before signed requests has no such route: its listener answers 404.
    if (!callee.signs) return notFound;
    await callee.beforeRenewal?.(JSON.stringify(body) !== '{}');
    const result = await callee.route.renew({ body: decodeBoundary(JSON.parse(JSON.stringify(body)), boundary.json), source: '192.168.1.20' });
    return result.ok ? { status: 200, json: { ...result } } : { status: result.status, json: { ok: false, error: { code: result.code, message: result.message } } };
  };

  const call: CallComputer = async (profile, channel, args) => {
    const callee = at(profile.baseUrl);
    await callee.beforeAnswer?.(channel);
    if (callee.asleep) throw new Error(`${profile.label} did not answer within 15 seconds.`);
    if (profile.relay?.fingerprint !== callee.info.fingerprint) throw new Error(`${profile.label} showed a different key.`);
    if (callee.refusesWith) throw new RemoteRequestError('Refused', 403, callee.refusesWith);
    const auth = authenticateRemoteDaemonBearerToken(`Bearer ${profile.token}`, callee.config().host.clients);
    if (!auth.ok) throw new RemoteRequestError('Unauthorized', 403, 'ERR_REMOTE_DAEMON_AUTH_INVALID');
    const { client } = auth;
    if (!mayInvoke(client.access === 'read' ? 'read' : 'full', channel)) throw new RemoteRequestError('Read only', 409, 'ERR_READ_ONLY_ACCESS');
    if (callee.older && (channel === 'relay:client:grant-read' || channel.startsWith('relay:client:read-devices'))) throw new RemoteRequestError('Unknown command', 400, 'ERR_UNKNOWN_CHANNEL');
    if (!callee.signs && ['relay:client:phones', 'relay:client:phones-changed', 'relay:client:renew-now'].includes(channel)) throw new RemoteRequestError('Unknown command', 400, 'ERR_UNKNOWN_CHANNEL');
    try {
      // SAFETY: link commands take JSON arguments.
      const first = (args[0] ?? null) as PaneCommandValue;
      const forwarded: PaneCommandValue[] = channel.startsWith('relay:client:') ? [first, { clientId: client.id }] : [first];
      // SAFETY: command results are JSON.
      return await callee.registry.invokeRemote(channel, forwarded) as JsonObject;
    } catch (error) {
      throw new RemoteRequestError(error instanceof Error ? error.message : String(error), 400, error instanceof PaneError ? error.code : null);
    }
  };

  /** What one computer sends and gets back, kept as `seen`. */
  const callFrom = (id: string): CallComputer => async (profile, channel, args) => {
    saw(id, JSON.stringify({ profile, args }));
    saw(profile.relay?.computerId ?? '', JSON.stringify(args));
    const answer = await call(profile, channel, args);
    saw(id, JSON.stringify(answer));
    return answer;
  };
  const postFrom = (id: string): PostToComputer => async (address, path, body, label) => {
    saw(at(address).info.id, JSON.stringify(body));
    const answer = await post(address, path, body, label);
    saw(id, JSON.stringify(answer));
    return answer;
  };
  const renewFrom = (id: string): PostRenewal => async (peer, body) => {
    const answer = await renew(peer, body);
    saw(id, JSON.stringify(answer));
    return answer;
  };

  /**
   * A computer on the network. `waiting`: where it keeps the computers still to hear of an unlink.
   * `restart()` starts its Pane again: links, commands and pairing route anew, from what it saved.
   */
  function add(name: string, seed: string, report: Omit<ComputerRoutesReport, 'name' | 'relay'> = { machineId: `${seed}-install` }, older = false, waiting?: { read(): string | null; write(text: string): void }): Computer {
    const { id, fingerprint } = relayIdentity(seed);
    const info: RelayComputer = { id, name, domain: DOMAIN, address: `https://${id}.${DOMAIN}`, local: [], fingerprint };
    let config = createDefaultRemoteDaemonConfig();
    let separate = false;
    let writes = 0;
    const configManager = {
      getConfig: () => ({ remoteDaemon: config, keepSeparate: separate }),
      updateConfigWith: async (update: (current: AppConfig) => Partial<AppConfig>) => {
        const held = computers.get(id)?.heldWrites;
        if (held) await held;
        writes += 1;
        // SAFETY: the relay code reads and writes only remoteDaemon.
        const current = { remoteDaemon: config, keepSeparate: separate } as AppConfig;
        const patch = update(current);
        if (patch.remoteDaemon) config = patch.remoteDaemon;
        return { ...current, remoteDaemon: config };
      },
    };
    const routes: ComputerRoutesReport = { ...report, name, relay: { id, address: info.address, fingerprint: info.fingerprint, local: [] } };
    const disconnected: string[] = [];
    const logs: string[] = [];
    const log = (line: string) => { logs.push(line); };
    const paired: RelayPairedEvent[] = [];
    let links: RelayLinks | undefined;
    const exchange = new PairingExchange({ now: () => now, addClient: (record, replaces) => (links ? links.addClient(record, replaces) : Promise.reject(new Error('Pane is not running.'))) });
    const start = () => {
      const started: RelayLinks = new RelayLinks({
        config: configManager,
        self: () => info,
        call: callFrom(id),
        sign: (to, challenge) => (computers.get(id)?.signs === false ? undefined : signRenewal({ id, ...keyOf(seed) }, to, challenge)),
        renew: renewFrom(id),
        waiting,
        sharerConfirmed: () => undefined,
        tailnetRelayKey: async (machine) => {
          const held = await tailnet.get(`${machine.name}.${machine.domain}`);
          return held ? { computerId: held.id, fingerprint: held.fingerprint } : held;
        },
        disconnect: (ids) => disconnected.push(...ids),
        connectedClientIds: () => new Set(),
        log,
      });
      links = started;
      const linking = new ComputerLinking({ links: started, self: () => info, routesReport: () => routes, post: postFrom(id), call: callFrom(id), log });
      const route = createPairingRoute({
        host: {
          checkSecret: (secret, source) => exchange.check(secret, source),
          exchangeSecret: async (request) => {
            const result = await exchange.exchange(request);
            return result.ok ? { ...result, computer: info } : result;
          },
          computerInfo: () => info,
          forwardedClient: () => null,
          isLocked: (source) => exchange.isLocked(source),
          countFailure: (source) => exchange.countFailure(source),
        },
        links: started,
        routesReport: () => routes,
        onPaired: (event) => paired.push(event),
      });
      const registry = new PaneCommandRegistry();
      registerRelayCommands(registry, {
        getStatus: () => { throw new Error('not used'); },
        retryNow: () => {},
        computerInfo: () => info,
        // The URL the relay service builds: the maker's domain, the secret, its id and its name.
        createPairingCode: (lifetime, access) => {
          const { secret, expiresAt } = exchange.createSecret(lifetime, access);
          return { url: `https://${DOMAIN}/pair#${new URLSearchParams({ s: secret, c: id, n: name }).toString()}`, expiresAt };
        },
      }, new RelayPreviews({ id: () => null, domain: () => null, isForwardedPort: () => false, clientActive: () => false }), started, linking, configManager);
      return { links: started, route, registry };
    };
    const computer: Computer = {
      name,
      info,
      ...start(),
      older,
      signs: options.signs ?? true,
      asleep: false,
      logs,
      disconnected,
      paired,
      config: () => config,
      configWrites: () => writes,
      listed: () => config.client.computers.map((saved) => saved.label).sort(),
      seed: (saved) => { config = { ...config, client: { ...config.client, computers: saved } }; },
      restart: () => {
        computer.links.stop();
        Object.assign(computer, start());
      },
      link: async (lifetime = '10m', access = 'full') => decodeBoundary(await computer.registry.invoke('relay:pairing-code', [{ expiresIn: lifetime, access }]), boundary.object({ url: boundary.string })).url,
      pairPhone: (link, phoneId) => computer.route.exchange({ secret: new URLSearchParams(new URL(link).hash.slice(1)).get('s') ?? '', label: 'Phone', phoneId, source: '192.168.1.30' }),
      keepSeparate: (on) => { separate = on; },
      preview: (link) => computer.registry.invoke('relay:link-preview', [{ link }]),
      redeem: async (link, access) => computer.registry.invoke('relay:redeem-link', [{ link, access: access ?? (decodeBoundary(await computer.registry.invoke('relay:link-preview', [{ link }]), boundary.object({ access: boundary.optional(boundary.enumeration('read', 'full')) })).access ?? 'full') }]),
    };
    computers.set(id, computer);
    return computer;
  }

  /** Waits for each computer's background renewals, as a person would a moment after. */
  async function settle(): Promise<void> {
    for (let round = 0; round < 4; round += 1) {
      // SAFETY: a Pane from before signed requests has nothing to wait for.
      await Promise.all([...computers.values()].map((computer) => (computer.links as RelayLinks & { settled?: () => Promise<void> }).settled?.()));
      await new Promise((resolve) => { setTimeout(resolve, 5); });
    }
  }

  /** Whether `from` reaches `to` with the token it saved for it. */
  async function reaches(from: Computer, to: Computer): Promise<boolean> {
    // A moment later, as a person would look: the background renewals are done. Not under fake timers, which would hold them.
    if (!vi.isFakeTimers()) await settle();
    const saved = from.config().client.computers.find((computer) => computer.routes.some((route) => route.relay?.computerId === to.info.id && route.kind === 'relay'));
    const route = saved?.routes.find((candidate) => candidate.kind === 'relay');
    if (!saved || !route) return false;
    try {
      const answer = await call({ id: saved.id, label: saved.label, baseUrl: route.baseUrl, token: route.token, transport: 'http+sse', relay: route.relay }, 'relay:client:computer', []);
      return decodeBoundary(answer, nameSchema).name === to.name;
    } catch {
      return false;
    }
  }

  /** Calls `channel` on `to` as `from`, with the token `from` saved for it. */
  async function callAs(from: Computer, to: Computer, channel: string, request: JsonObject): Promise<PaneCommandValue> {
    const saved = from.config().client.computers.find((computer) => computer.routes.some((route) => route.relay?.computerId === to.info.id && route.kind === 'relay'));
    const route = saved?.routes.find((candidate) => candidate.kind === 'relay');
    if (!saved || !route?.relay) throw new Error(`${from.name} has no link to ${to.name}`);
    const profile = { id: saved.id, label: saved.label, baseUrl: route.baseUrl, token: route.token, transport: 'http+sse' as const, relay: route.relay };
    // As Pane on `from` calls: a token refused is replaced once, when it signs. A Pane from before has no such call.
    // SAFETY: link commands answer JSON.
    return await (from.signs ? from.links.callPeer(profile, channel, [request]) : callFrom(from.info.id)(profile, channel, [request])) as PaneCommandValue;
  }

  /** A paired phone: its requests carry its token, as its app's do. */
  function phone(): (profile: RelayConnectionProfile) => RelayCommandClient {
    return (profile) => ({
      // SAFETY: link commands answer JSON, which the caller decodes.
      invoke: async <T>(channel: string, args: unknown[] = []) => await call({ ...profile, relay: profile.relay }, channel, args) as T,
    });
  }

  return { add, tailnet, reaches, callAs, phone, settle, renew, seen, computers, advance: (ms: number) => { now += ms; } };
}

/** The clients `on` has for a computer, and the entries that can call it. */
export const clientsFor = (on: Computer, who: Computer) => on.config().host.clients.filter((client) => client.computerId === who.info.id);
export const entriesFor = (on: Computer, who: Computer) => on.config().client.computers.filter((computer) => computer.routes.some((route) => route.relay?.computerId === who.info.id));
export const refused = { code: 'ERR_RELAY_ALREADY_LINKED' };
export const unconfirmed = { code: 'ERR_RELAY_LINK_UNCONFIRMED' };
export const tokenIn = (answer: PaneCommandValue) => decodeBoundary(answer, boundary.object({ token: boundary.string })).token;
export const accepts = (on: Computer, token: string) => authenticateRemoteDaemonBearerToken(`Bearer ${token}`, on.config().host.clients).ok;
/** The owner's "This is my computer", turned off for X on Host. */
export const turnOff = (host: Computer, x: Computer) => host.seed(host.config().client.computers.map((computer) => (computer.routes.some((route) => route.relay?.computerId === x.info.id) ? { ...computer, mineOverride: false } : computer)));

/** Redeems a link of `on`'s at its pairing route, stating any computer and offering any token. */
export function exchangeAs(on: Computer, link: string, computer: RelayComputer, token: string, machineId?: string): ReturnType<PairingRoute['exchange']> {
  const offer: JsonObject = { computer: decodeBoundary(JSON.parse(JSON.stringify(computer)), boundary.jsonObject), token };
  if (machineId) offer.routes = { machineId, name: computer.name };
  return on.route.exchange({ secret: new URLSearchParams(new URL(link).hash.slice(1)).get('s') ?? '', label: computer.name, source: '192.168.1.40', known: [], computer: offer });
}

/** Host is linked with X and with Y; X and Y are linked too. */
export async function trio(options: { signs?: boolean } = {}) {
  const net = network(options);
  const host = net.add('Host', 'host');
  const x = net.add('X', 'x');
  const y = net.add('Y', 'y');
  await x.redeem(await host.link());
  await y.redeem(await host.link());
  return { net, host, x, y };
}

