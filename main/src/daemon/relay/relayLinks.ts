import { randomUUID } from 'crypto';
import { hashDeviceToken, newDeviceToken } from '../auth';
import { savingClients } from '../glassesAccess';
import { tokenAccess, type ReadOnlyMark } from '../../../../shared/types/accessLevel';
import { pinnedServerIdentity } from './keyPinning';
import https from 'https';
import type { OutgoingHttpHeaders } from 'http';
import tls from 'tls';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import {
  normalizeRemoteDaemonConfig,
  type RemoteDaemonClientRecord,
  type RemoteDaemonConfig,
  type RemotePaneConnectionProfile,
} from '../../../../shared/types/remoteDaemon';
import {
  computerRelayId,
  computerTailnetName,
  foundRoutes,
  isUnlinkedRoute,
  isWatchedComputer,
  routeProfile,
  upsertComputer,
  usableRoutes,
  type ComputerRoute,
  type ComputerRoutesReport,
  type RemoteComputer,
} from '../../../../shared/types/remoteComputers';
import type { RelayComputer, RelayComputerGrant, RelayDevice, RelayExchangeRequest } from '../../../../shared/types/relay';
import { boundary, decodeOptionalBoundary, type BoundarySchema, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import type { AppConfig } from '../../types/config';
import { isRelayComputerUnder, relayComputerAddress, relayKeyMatchesId } from '../../../../shared/remoteClient/relay';
import { RemoteRequestError } from '../../../../shared/remoteClient/remoteDaemonClient';
import { pinnedComputerId, readChallenge, readToken, RENEWAL_CHALLENGE_GONE, RENEWAL_PATH, type PostRenewal, type RenewalRequest } from './linkRenewal';
import { isKeptSeparate, refuseWhileSeparate } from '../../services/computerSeparation';

/** Commands only a linked computer may call, with its link token. */
export const RELAY_COMPUTER_COMMANDS = {
  /** `{label, phoneId}` → `{token}`: a token for a phone that paired with the caller. */
  grantPhone: 'relay:client:grant-phone',
  /** `{peer: RelayComputer}` → `{token}`: a token for a computer that redeemed the caller's link. */
  grantComputer: 'relay:client:grant-computer',
  /** `{label, phoneId}` or `{peer}` → `{token}`: a read-only token for a device that paired Read only with the caller. A Pane from before access levels has no such command, so it hands out nothing. */
  grantRead: 'relay:client:grant-read',
  /** → the devices paired Read only with this computer. The caller keeps the tokens it handed out for those alone. */
  readDevices: 'relay:client:read-devices',
  /** `{devices}`: the caller's own such list, after it changed. */
  readDevicesChanged: 'relay:client:read-devices-changed',
  /** `{computerId}` or `{phoneId}`: stop sharing with that read-only device; a full-access device with the same id stays. */
  removeReadDevice: 'relay:client:remove-read-device',
  /** `{phoneId}`: revoke that phone here ("Remove from all your computers"). */
  removePhone: 'relay:client:remove-phone',
  /** `{computerId}`: forget that computer ("Unlink from all your computers"). */
  forgetComputer: 'relay:client:forget-computer',
  /** → the full-access phones here, each with the computers its access came through. A Pane from before signed requests has none. */
  phones: 'relay:client:phones',
  /** `{phones}`: the caller's own such list, after it changed. */
  phonesChanged: 'relay:client:phones-changed',
  /** The caller replaced the token this computer calls it with: ask it for a new one, signed. */
  renewNow: 'relay:client:renew-now',
} as const;

interface RelayLinksConfig {
  getConfig(): Pick<AppConfig, 'remoteDaemon' | 'keepSeparate'>;
  updateConfigWith(update: (current: AppConfig) => Partial<AppConfig>): Promise<object>;
}

/** A linked computer as the link calls take it: its relay route, with the profile id of its computer. */
export type LinkedComputer = RemotePaneConnectionProfile & { relay: NonNullable<RemotePaneConnectionProfile['relay']> };

/** Calls a linked computer's `/invoke` with its link token; the key fingerprint is checked. Resolves with its JSON result. */
export type CallComputer = (profile: RemotePaneConnectionProfile, channel: string, args: unknown[]) => Promise<JsonValue | undefined>;

export const relayComputerSchema: BoundarySchema<RelayComputer> = boundary.object({
  id: boundary.nonEmptyString,
  name: boundary.nonEmptyString,
  domain: boundary.nonEmptyString,
  address: boundary.nonEmptyString,
  local: boundary.array(boundary.string),
  fingerprint: boundary.nonEmptyString,
});

/** A linked computer's `/invoke` answer. */
const invokeAnswerSchema = boundary.object({
  ok: boundary.optional(boundary.json),
  result: boundary.optional(boundary.json),
  error: boundary.optional(boundary.json),
});
const invokeErrorSchema = boundary.object({ message: boundary.string, code: boundary.optional(boundary.string) });
const grantedTokenSchema = boundary.object({ token: boundary.string });

export interface RelayLinksDeps {
  config: RelayLinksConfig;
  /** This computer, or undefined while phone access is off. */
  self(): RelayComputer | undefined;
  call: CallComputer;
  /** Drops live connections of revoked clients. */
  disconnect(clientIds: string[]): void;
  connectedClientIds(): ReadonlySet<string>;
  /** A linked computer said which devices it still shares with. */
  sharerConfirmed(computerId: string): void;
  /** The relay key the machine at a Tailscale name holds, read over Tailscale: null for none, undefined when it doesn't answer. */
  tailnetRelayKey?(machine: { name: string; domain: string }, secret: string): Promise<{ computerId: string; fingerprint: string } | null | undefined>;
  /** This computer's request for its own token on `to`, signed over `challenge`; undefined until its key is loaded. */
  sign?(to: string, challenge: string): RenewalRequest | undefined;
  /** Posts to a computer's renewal route, pinned to its key. */
  renew?: PostRenewal;
  /** Where the computers still to hear of an unlink are kept across restarts: relay ids only. */
  waiting?: { read(): string | null; write(text: string): void };
  log?(line: string): void;
}

/** A full-access phone here, with the computers its access came through. */
export interface PhoneAccess { phoneId: string; through: string[] }
export const phonesSchema: BoundarySchema<PhoneAccess[]> = boundary.array(boundary.object({ phoneId: boundary.nonEmptyString, through: boundary.array(boundary.nonEmptyString) }));

/** The computers a phone's access here came through: the ones it was handed through, or the computer that handed it out. */
function pathOf(client: RemoteDaemonClientRecord): string[] {
  return client.through ?? (client.grantedBy === undefined ? [] : [client.grantedBy]);
}

/** The computers behind what a device makes here: a computer and what it came through, or a phone's path. */
function makerPath(maker: RemoteDaemonClientRecord): string[] {
  return maker.kind === 'computer' && maker.computerId ? [...new Set([maker.computerId, ...maker.through ?? []])] : pathOf(maker);
}

/** A computer that wasn't told of an unlink yet: told to forget `computerId`, keeping `keep`. */
interface Waiting { to: string; computerId: string; keep: string[] }
const waitingSchema: BoundarySchema<Waiting[]> = boundary.array(boundary.object({ to: boundary.nonEmptyString, computerId: boundary.nonEmptyString, keep: boundary.array(boundary.nonEmptyString) }));

/** How often each computer checks its links: tells computers it couldn't reach, and replaces tokens that weren't asked for. */
const RENEW_EVERY_MS = 60 * 60_000;
/** How long a link being saved waits for a renewal already running: well within the 15 seconds a link's opener waits. */
const QUIET_MS = 3_000;
/** How long a computer that answered as an older Pane is taken as one, before it is asked again. */
const OLDER_FOR_MS = 60 * 60_000;
/** What a fetch of this computer's own token on a peer came to. */
type Fetched = { state: 'renewed'; token: string } | { state: 'old' | 'not-linked' | 'no-answer' };
/** A computer to ask for a token: where it is and the key it must show. */
type Peer = { id: string; name: string; address: string; fingerprint?: string };

/** How long until a linked computer that did not answer is told, and asked, again. */
const RETRY_READ_DEVICES_MS = 30_000;
const MAX_RETRY_READ_DEVICES_MS = 15 * 60_000;
/** The longest a call to a linked computer may take, start to finish. */
const CALL_DEADLINE_MS = 30_000;
/** How long a computer has to say whether it still uses its link. Less than the 15 seconds the caller waits for this one. */
const ASK_DEADLINE_MS = 8_000;
/** How long Tailscale has to say which key a machine holds. */
const TAILNET_KEY_DEADLINE_MS = 4_000;
/** The longest this computer may take over one request that asks others, within those 15 seconds. */
export const ANSWER_DEADLINE_MS = 13_000;

/** `answer`, or `late` when it takes longer than `ms` or fails. */
async function within<T>(ms: number, answer: Promise<T>, late: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([answer, new Promise<T>((resolve) => { timer = setTimeout(() => resolve(late), ms); })]);
  } catch {
    return late;
  } finally {
    clearTimeout(timer);
  }
}

/** What stood for a computer here when it was asked about its link. A change made with it goes ahead only while that is still so. */
export interface Replaceable {
  /** Its full-access client records. */
  clientIds: readonly string[];
  /** The link tokens this computer calls it with; absent when only the records matter. */
  tokens?: readonly string[];
}

/** Every computer called with a link token, each on its relay route. */
function reachableIn(remote: RemoteDaemonConfig): LinkedComputer[] {
  return remote.client.computers.flatMap((computer) => {
    const route = usableRoutes(computer).find((candidate) => candidate.kind === 'relay' && candidate.relay);
    if (!route) return [];
    const profile = routeProfile(computer, route);
    return profile.relay ? [{ ...profile, relay: profile.relay }] : [];
  });
}

/** A computer's link here: its full-access client records, and each entry that calls it. */
function linkOf(remote: RemoteDaemonConfig, computerId: string) {
  return {
    clients: remote.host.clients.filter((client) => client.kind === 'computer' && client.access !== 'read' && client.computerId === computerId),
    routes: reachableIn(remote).filter((profile) => profile.relay.computerId === computerId && tokenAccess(profile.token) !== 'read'),
  };
}

/**
 * The computers linked here, by relay id: ones with a saved full-access route. A route a computer's own report
 * added doesn't count, since no link was saved with it.
 */
function linkedIds(remote: RemoteDaemonConfig): Set<string> {
  return new Set(remote.client.computers.flatMap((computer) => usableRoutes(computer).flatMap((route) => (
    route.kind === 'relay' && route.relay && route.source !== 'found' && tokenAccess(route.token) !== 'read' ? [route.relay.computerId] : []))));
}

function alreadyLinked(name: string): PaneError {
  return new PaneError('ERR_RELAY_ALREADY_LINKED', `${name} is already linked with this computer, so nothing changed.`, 'Nothing to do; to link it again, unlink it first.');
}

/** Refuses a change when the computer's link is no longer the one it was asked about. Called inside the config update, so two changes can't both pass. */
function checkUnchanged(remote: RemoteDaemonConfig, peer: { id: string; name: string }, asked: Replaceable): void {
  const same = (now: readonly string[], then: readonly string[]) => now.length === then.length && now.every((value) => then.includes(value));
  const { clients, routes } = linkOf(remote, peer.id);
  if (!same(clients.map((client) => client.id), asked.clientIds) || (asked.tokens && !same(routes.map((route) => route.token), asked.tokens))) throw alreadyLinked(peer.name);
}

function newToken(access?: ReadOnlyMark) {
  const token = newDeviceToken(access);
  return { token, tokenHash: hashDeviceToken(token, access) };
}

/**
 * A computer without its links to the given relay ids: the routes that carry the revoked link
 * token go. A Tailscale route stays, reached by Tailscale identity alone, so a computer also on the
 * tailnet stays as a Tailscale-only row; a computer left with no route goes. One the person turned off
 * ("This is my computer") and one `stays` picks are kept, with the relay key but no token.
 */
function withoutLinks(computer: RemoteComputer, relayIds: ReadonlySet<string>, stays: (relayId: string) => boolean): RemoteComputer | null {
  const relayId = computerRelayId(computer);
  if (relayId === undefined || !relayIds.has(relayId)) return computer;
  const linked = computer.routes.filter((route) => route.relay?.computerId === relayId);
  const linkTokens = new Set(linked.map((route) => route.token));
  const pin = stays(relayId) ? linked.find((route) => route.kind === 'relay') ?? linked[0] : undefined;
  const routes = computer.routes.flatMap((route): ComputerRoute[] => {
    if (route === pin) return [{ ...route, source: 'link', token: '' }];
    if (route.relay?.computerId === relayId) return [];
    if (!linkTokens.has(route.token)) return [route];
    // A watched computer's Tailscale route came with its token; without it, it would read as full access.
    return route.kind === 'tailscale' && tokenAccess(route.token) !== 'read' ? [{ ...route, token: '' }] : [];
  });
  return routes.length ? { ...computer, routes } : null;
}

/** Who to remove: client records, computers by relay id, and which computers' records stay when only their maker goes. */
interface Seed {
  clients?: (client: RemoteDaemonClientRecord) => boolean;
  computers?: readonly string[];
  keep?: readonly string[];
}

/**
 * The client records, and the computers, that go when `seed` does: each record that names a removed
 * device as its maker (`mintedBy`) or hands out for a removed computer (`grantedBy`), and so on from
 * there. Only a computer linked here keeps a record another computer made for it, and then only if
 * `keep` names it too: the group as the computer asking sees it. A removed phone takes every link it made.
 */
function vouchedFor(remote: RemoteDaemonConfig, seed: Seed) {
  const clients = new Set(remote.host.clients.filter((client) => seed.clients?.(client) === true).map((client) => client.id));
  const computers = new Set(seed.computers);
  const linked = linkedIds(remote);
  const stays = (computerId: string | undefined) => computerId !== undefined && linked.has(computerId) && (seed.keep?.includes(computerId) ?? true);
  const byId = new Map(remote.host.clients.map((client) => [client.id, client]));
  const cascades = (client: RemoteDaemonClientRecord) => {
    const minter = client.mintedBy === undefined ? undefined : byId.get(client.mintedBy);
    if (!minter || !clients.has(minter.id)) return false;
    return minter.kind === undefined || !stays(client.computerId);
  };
  for (let grew = true; grew;) {
    grew = false;
    for (const client of remote.host.clients) {
      // A read-only computer is not linked: nothing here calls it, and it vouches for nothing.
      const linkedComputer = client.kind === 'computer' && client.access !== 'read' ? client.computerId : undefined;
      if (!clients.has(client.id)) {
        const vouched = cascades(client)
          || (linkedComputer !== undefined && computers.has(linkedComputer))
          || (client.grantedBy !== undefined && computers.has(client.grantedBy))
          || (client.kind === undefined && client.through?.some((id) => computers.has(id)) === true);
        if (!vouched) continue;
        clients.add(client.id);
        grew = true;
      }
      if (linkedComputer !== undefined && !computers.has(linkedComputer)) {
        computers.add(linkedComputer);
        grew = true;
      }
    }
  }
  return { clients, computers };
}

/**
 * Removes clients here with everything they vouched for (`vouchedFor`), and the routes that call each
 * computer whose link goes.
 * `named`: the computers the person removes here themself. Any other they turned off stays listed, off and not linked.
 */
export function revokeClients(remote: RemoteDaemonConfig, seed: Seed & { named?: readonly string[] }) {
  const { clients, computers } = vouchedFor(remote, seed);
  const kept = remote.client.computers.flatMap((computer) => {
    const next = withoutLinks(computer, computers, (relayId) => computer.mineOverride === false && !seed.named?.includes(relayId));
    return next ? [next] : [];
  });
  return {
    revoked: [...clients],
    remote: withComputers({ ...remote, host: { ...remote.host, clients: remote.host.clients.filter((client) => !clients.has(client.id)) } }, kept),
  };
}

/** Saves the list of computers; the window goes back to this one when the computer it shows can't be reached by it any more. */
function withComputers(remote: RemoteDaemonConfig, computers: RemoteComputer[]): RemoteDaemonConfig {
  const active = remote.client.activeProfileId;
  const forgetsActive = active !== null && remote.client.computers.some((computer) => computer.id === active) && !computers.some((computer) => computer.id === active && usableRoutes(computer).length > 0);
  return { ...remote, client: { ...remote.client, computers, activeProfileId: forgetsActive ? null : active, mode: forgetsActive ? 'local' : remote.client.mode } };
}

/** Whether a record was made, at any remove, by the holder of `from`. */
function madeThrough(clients: readonly RemoteDaemonClientRecord[], record: RemoteDaemonClientRecord, from: string): boolean {
  const seen = new Set<string>();
  const makers = (client: RemoteDaemonClientRecord) => clients.filter((maker) => maker.id === client.mintedBy
    || (client.grantedBy !== undefined && maker.kind === 'computer' && maker.access !== 'read' && maker.computerId === client.grantedBy));
  const next = makers(record);
  for (let maker = next.pop(); maker; maker = next.pop()) {
    if (maker.id === from) return true;
    if (seen.has(maker.id)) continue;
    seen.add(maker.id);
    next.push(...makers(maker));
  }
  return false;
}

/**
 * Puts a client record in place of the ones it replaces, so each record stays tied to who made it:
 * - A device that renews its own record, itself or through one it made, keeps the maker it had.
 * - What the replaced record made is tied to the new one, so it goes when that does.
 * - Unless the replaced record was made by another device, for one not linked here: that device may have
 *   held it, so what was made with it goes now, except the records of computers linked here and
 *   a phone's glasses, which stay tied to the computer that gave it its access (`grantedBy`).
 */
function replaceClients(remote: RemoteDaemonConfig, replaced: readonly RemoteDaemonClientRecord[], record: RemoteDaemonClientRecord) {
  const { clients } = remote.host;
  const linked = linkedIds(remote);
  const own = record.mintedBy === undefined ? undefined : replaced.find((client) => madeThrough(clients, record, client.id));
  const added = { ...record };
  if (own?.mintedBy !== undefined) added.mintedBy = own.mintedBy;
  const doubted = new Set(replaced.filter((client) => client !== own
    && (client.mintedBy !== undefined || client.grantedBy !== undefined)
    && (client.mintedBy !== added.mintedBy || client.grantedBy !== added.grantedBy)
    && !(client.kind === 'computer' && client.computerId !== undefined && linked.has(client.computerId))).map((client) => client.id));
  const ids = new Set(replaced.map((client) => client.id));
  const phones = new Set(replaced.filter((client) => client.kind === undefined).map((client) => client.id));
  const stays = (client: RemoteDaemonClientRecord) => (client.computerId !== undefined && linked.has(client.computerId))
    || (client.kind === 'glasses' && client.mintedBy !== undefined && phones.has(client.mintedBy));
  const tied = clients.map((client) => (client.mintedBy !== undefined && ids.has(client.mintedBy)
    && (!doubted.has(client.mintedBy) || stays(client)) ? { ...client, mintedBy: added.id } : client));
  const gone = vouchedFor({ ...remote, host: { ...remote.host, clients: tied } }, { clients: (client) => doubted.has(client.id) }).clients;
  return {
    remote: { ...remote, host: { ...remote.host, clients: [...tied.filter((client) => !ids.has(client.id) && !gone.has(client.id)), added] } },
    revoked: [...new Set([...ids, ...gone])],
  };
}

function sameTailnetMachine(one: RemoteComputer, other: RemoteComputer): boolean {
  const name = computerTailnetName(one);
  const then = computerTailnetName(other);
  return name !== undefined && name.machine === then?.machine && name.domain === then.domain;
}

/** A device paired Read only, by the id it gave: how linked computers tell whose token is whose. */
type ReadDevice = { phoneId: string } | { computerId: string };

export const readDeviceSchema: BoundarySchema<ReadDevice> = boundary.union(
  boundary.object({ computerId: boundary.nonEmptyString }),
  boundary.object({ phoneId: boundary.nonEmptyString }),
);

function readDeviceOf(client: RemoteDaemonClientRecord): ReadDevice | null {
  if (client.kind === 'computer') return client.computerId === undefined ? null : { computerId: client.computerId };
  return client.phoneId === undefined ? null : { phoneId: client.phoneId };
}

function readDeviceKey(device: ReadDevice): string {
  return 'computerId' in device ? `computer:${device.computerId}` : `phone:${device.phoneId}`;
}

function sameReadDevice(one: ReadDevice | null, other: ReadDevice): boolean {
  return one !== null && readDeviceKey(one) === readDeviceKey(other);
}

/**
 * "Your computers": linked computers can call each other. A link is a client record of kind
 * "computer" here (the token the peer uses to call this computer) and a relay route on the peer's
 * record in `client.computers` (the token this computer uses to call it), so "Switch to", ports and
 * runpane workspace reach linked computers through today's client code. A paired phone or a linked
 * computer links computers: a phone after it pairs with one (D-16), a computer after it redeems
 * another's one-time link.
 */
export class RelayLinks {
  /** The last call to each linked computer that has to keep its order. */
  private readonly lastCalls = new Map<string, Promise<unknown>>();
  /** Computers being asked whether they still use a link, by relay id and token, until each call ends. */
  private readonly asking = new Map<string, Promise<'accepts' | 'refuses' | 'unknown'>>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryMs = RETRY_READ_DEVICES_MS;
  /** This computer's own token being asked for, by relay id, until each ask ends. */
  private readonly fetching = new Map<string, Promise<Fetched>>();
  /** Computers that answered as an older Pane, and when. */
  private readonly older = new Map<string, number>();
  /** Computers still to hear of an unlink; saved with `deps.waiting`. */
  private waiting: Waiting[] = [];
  /** Checks running in the background, one after another. */
  private background: Promise<void> = Promise.resolve();
  /** A check asked for while one runs: it runs once more after. */
  private checkAgain = false;
  private checking = false;
  private renewTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: RelayLinksDeps) {
    try {
      const text = deps.waiting?.read() ?? null;
      this.waiting = (text === null ? undefined : decodeOptionalBoundary(JSON.parse(text), waitingSchema)) ?? [];
    } catch (error) {
      deps.log?.(`[relay] could not read which computers are still to hear of an unlink: ${reasonOf(error)}`);
    }
  }

  private remote(): RemoteDaemonConfig {
    return normalizeRemoteDaemonConfig(this.deps.config.getConfig().remoteDaemon);
  }

  /** Every change here goes through this. `callerClientId`: the device that asked, which must still be paired when the change is written. */
  private async update(change: (remote: RemoteDaemonConfig) => RemoteDaemonConfig, callerClientId?: string): Promise<void> {
    await this.deps.config.updateConfigWith((current) => {
      const remote = normalizeRemoteDaemonConfig(current.remoteDaemon);
      if (callerClientId !== undefined) this.caller(callerClientId, remote);
      return savingClients(current, change(remote));
    });
  }

  /** Whether "Keep this computer separate" is on. Read at each call, so the switch takes effect at once. */
  isSeparate(): boolean {
    return isKeptSeparate(this.deps.config.getConfig());
  }

  /**
   * Refuses while this computer is kept separate. Every way a link is made runs through here before it
   * changes anything: the commands a phone or computer calls, and the two writes a link is made of
   * (`addComputerClient`, `saveComputer`), so a path added later cannot link it by leaving the check out.
   */
  private refuseIfSeparate(outcome: string): void {
    refuseWhileSeparate(this.deps.config.getConfig(), outcome);
  }

  private caller(clientId: string, remote = this.remote()): RemoteDaemonClientRecord {
    const record = remote.host.clients.find((client) => client.id === clientId);
    if (!record) throw new PaneError('ERR_RELAY_CALLER_UNKNOWN', 'This device is no longer paired with this computer.', 'Pair again by scanning the code in Pane on this computer.');
    return record;
  }

  /** A paired phone or a linked computer: the devices that link computers. */
  private callerLinker(clientId: string): RemoteDaemonClientRecord {
    const record = this.caller(clientId);
    if (record.kind === 'glasses' || record.access === 'read') {
      throw new PaneError('ERR_RELAY_PHONE_ONLY', 'Only a paired phone or a linked computer can link computers, so nothing was linked.', 'Link computers from the Pane app on your phone or from Pane on a computer.');
    }
    return record;
  }

  private callerPhone(clientId: string): RemoteDaemonClientRecord {
    const record = this.caller(clientId);
    if (record.kind !== undefined) {
      throw new PaneError('ERR_RELAY_PHONE_ONLY', 'Only a paired phone can ask for this.', 'Open Pane on your phone and refresh its computers there.');
    }
    return record;
  }

  private callerComputer(clientId: string): RemoteDaemonClientRecord & { computerId: string } {
    const record = this.caller(clientId);
    if (record.kind !== 'computer' || !record.computerId || record.access === 'read') {
      throw new PaneError('ERR_RELAY_COMPUTER_ONLY', 'Only a linked computer can ask for this.', 'Link the computers with a one-time link from Add a device › Computer.');
    }
    return { ...record, computerId: record.computerId };
  }

  /** Linked computers: they and this one call each other. */
  linked(): LinkedComputer[] {
    return this.reachable().filter((profile) => tokenAccess(profile.token) !== 'read');
  }

  /** Every computer this one calls with a link token, each on its relay route: the linked ones, and those shared with it read-only. */
  reachable(): LinkedComputer[] {
    return reachableIn(this.remote());
  }

  /** The relay id a saved computer's id or a relay id names. */
  private relayIdOf(id: string): string {
    const computer = this.remote().client.computers.find((candidate) => candidate.id === id);
    return (computer && computerRelayId(computer)) ?? id;
  }

  /** A peer this computer may link with: one at `https://<id>.<domain>` under this computer's own relay domain, and not itself. */
  checkPeer(peer: RelayComputer): void {
    const self = this.deps.self();
    if (!self) {
      throw new PaneError('ERR_RELAY_OFF', 'Phone access is off on this computer, so it was not linked.', 'Open Settings › Remote Access › Add a device on this computer, which turns phone access on, then try the link again.');
    }
    if (!relayKeyMatchesId(peer)) {
      throw new PaneError(
        'ERR_RELAY_LINK_KEY_MISMATCH',
        `${peer.name}'s key fingerprint is not the one its id ${peer.id} names, so it was not linked.`,
        'Copy a new link on that computer and open it again.',
      );
    }
    if (!isRelayComputerUnder(peer, self.domain)) {
      throw new PaneError(
        'ERR_RELAY_LINK_OUTSIDE_DOMAIN',
        `${peer.name} is at ${peer.address}, outside this computer's relay domain ${self.domain}, so it was not linked.`,
        `Link only computers that use the same relay: set the same Relay address in Settings › Remote Access › Phones and glasses on both, then link them again.`,
      );
    }
    if (peer.id === self.id) throw new PaneError('ERR_RELAY_LINK_SELF', 'A computer cannot link with itself.', 'Open the link on another computer.');
  }

  /**
   * Whether a computer still accepts a link token, by its own word: the route is pinned to its key, so
   * nothing else can answer. Only the refusal of a token it doesn't know is "refuses"; any other failure,
   * and no answer in time, is "unknown". Callers with the same question share one call.
   */
  private ask(profile: LinkedComputer, ms = ASK_DEADLINE_MS): Promise<'accepts' | 'refuses' | 'unknown'> {
    const key = `${profile.relay.computerId}\n${profile.token}`;
    let answer = this.asking.get(key);
    if (!answer) {
      answer = this.askNow(profile).finally(() => this.asking.delete(key));
      this.asking.set(key, answer);
    }
    return within(ms, answer, 'unknown');
  }

  private async askNow(profile: LinkedComputer): Promise<'accepts' | 'refuses' | 'unknown'> {
    try {
      const computer = decodeOptionalBoundary(await this.deps.call(profile, 'relay:client:computer', []), relayComputerSchema);
      return computer?.id === profile.relay.computerId ? 'accepts' : 'unknown';
    } catch (error) {
      return error instanceof RemoteRequestError && error.code === 'ERR_REMOTE_DAEMON_AUTH_INVALID' ? 'refuses' : 'unknown';
    }
  }

  /** What stands for a computer here now and, with a route saved to it, whether it still uses that link, by its own word. */
  private async standing(peer: RelayComputer): Promise<{ state: 'linked' | 'unanswered' | 'ended' | 'no-route'; clients: RemoteDaemonClientRecord[]; asked: Replaceable }> {
    const { clients, routes } = linkOf(this.remote(), peer.id);
    const asked = { clientIds: clients.map((client) => client.id), tokens: routes.map((route) => route.token) };
    if (!routes.length) return { state: 'no-route', clients, asked };
    const answers = await Promise.all(routes.map((route) => this.ask(route)));
    return { state: answers.includes('accepts') ? 'linked' : answers.includes('unknown') ? 'unanswered' : 'ended', clients, asked };
  }

  /** Whether a computer accepts a full-access token a caller offers for it. Callers can make tokens up, so each computer is asked about one at a time. */
  private async acceptsOffered(peer: RelayComputer, token: string, ms?: number): Promise<boolean> {
    const busy = [...this.asking.keys()].some((key) => key.startsWith(`${peer.id}\n`) && key !== `${peer.id}\n${token}`);
    if (busy || tokenAccess(token) === 'read') return false;
    return await this.ask({ id: peer.id, label: peer.name, baseUrl: peer.address, token, transport: 'http+sse', relay: { computerId: peer.id, fingerprint: peer.fingerprint } }, ms) === 'accepts';
  }

  /**
   * What a caller that only says it is `peer`, or speaks for it, may replace of its link here; refused
   * while that link is in use or the computer can't confirm it isn't. With only its client record here,
   * the caller must hold or have made that record (`callerId`), or offer a token the computer accepts.
   */
  async checkReplaceable(peer: RelayComputer, proof: { callerId?: string; offered?: string } = {}): Promise<Replaceable> {
    const { state, clients, asked } = await this.standing(peer);
    if (state === 'linked') throw alreadyLinked(peer.name);
    if (state === 'unanswered') throw this.unconfirmed(peer);
    const own = (client: RemoteDaemonClientRecord) => proof.callerId !== undefined && (client.id === proof.callerId || client.mintedBy === proof.callerId);
    if (state === 'no-route' && !clients.every(own) && !(proof.offered && await this.acceptsOffered(peer, proof.offered))) throw this.unconfirmed(peer);
    return asked;
  }

  /** Whether this computer can ask for its own tokens: its key is loaded and it can reach a computer's renewal route. */
  private canSign(): boolean {
    return this.deps.renew !== undefined && this.deps.sign?.('', '') !== undefined;
  }

  /** A challenge from a computer's renewal route, `old` for a Pane from before it, or `no-answer`. */
  private async challenge(peer: Peer): Promise<{ challenge: string } | 'old' | 'no-answer'> {
    if (!this.deps.renew) return 'old';
    try {
      const answer = readChallenge(await this.deps.renew(peer, {}));
      if (answer === 'old') this.older.set(peer.id, Date.now());
      else if ('challenge' in answer) this.older.delete(peer.id);
      return answer === 'old' || 'challenge' in answer ? answer : 'no-answer';
    } catch {
      return 'no-answer';
    }
  }

  /**
   * Whether a computer asks for its own tokens, by its own answer at its own address: undefined when it doesn't
   * answer in time. A computer that once signed for its record here always can.
   */
  private async signs(peer: Peer): Promise<boolean | undefined> {
    if (!this.canSign()) return false;
    if (this.remote().host.clients.some((client) => client.kind === 'computer' && client.computerId === peer.id && client.proof === 'key')) return true;
    const asked = await within(ASK_DEADLINE_MS, this.challenge(peer), 'no-answer' as const);
    return asked === 'no-answer' ? undefined : asked !== 'old';
  }

  /** Where a computer is, from its saved route here, or under this computer's relay domain by its id. */
  private peerById(computerId: string, name: string): Peer | undefined {
    const profile = this.reachable().find((candidate) => candidate.relay.computerId === computerId);
    if (profile) return { id: computerId, name: profile.label, address: profile.baseUrl, fingerprint: profile.relay.fingerprint };
    // With no route here, its key is checked against the id it is known by.
    const self = this.deps.self();
    return self ? { id: computerId, name, address: relayComputerAddress({ computerId, domain: self.domain }) } : undefined;
  }

  private peerOf(profile: LinkedComputer): Peer {
    return { id: profile.relay.computerId, name: profile.label, address: profile.baseUrl, fingerprint: profile.relay.fingerprint };
  }

  /**
   * A linked computer asked, signed with its key, for its own token here. Its record gets a new token that only it
   * holds, and any token it had before, and any copy of one, stops working. Null when it isn't linked here.
   */
  async issue(computerId: string): Promise<string | null> {
    // Refused, not null: null reads as "not linked", and the caller would drop the link.
    this.refuseIfSeparate('it was given no new token');
    const isLinked = (client: RemoteDaemonClientRecord) => client.kind === 'computer' && client.access !== 'read' && client.computerId === computerId;
    // Nothing to replace: no write, so a request from a computer that isn't linked costs no config save.
    if (!this.remote().host.clients.some(isLinked)) return null;
    const { token, tokenHash } = newToken();
    let ended: string[] = [];
    await this.update((remote) => {
      const records = remote.host.clients.filter(isLinked);
      ended = records.map((client) => client.id);
      if (!records.length) return remote;
      const [kept] = records;
      // A second record for the same computer keeps nothing that works: one token, held by the computer itself.
      return { ...remote, host: { ...remote.host, clients: remote.host.clients.map((client) => (
        client.id === kept.id ? { ...client, tokenHash, proof: 'key' as const } : ended.includes(client.id) ? { ...client, tokenHash: newToken().tokenHash } : client)) } };
    });
    if (!ended.length) return null;
    this.deps.disconnect(ended);
    // Back from sleep, it asks first: what it missed while away goes to it now.
    if (this.waiting.some((item) => item.to === computerId)) this.inBackground(() => this.sendWaiting());
    return token;
  }

  /**
   * Asks a computer for this computer's own token there, signed, and saves it on each route that carried the
   * one before. Callers asking at once share one ask.
   */
  fetchOwn(peer: Peer): Promise<Fetched> {
    let running = this.fetching.get(peer.id);
    if (!running) {
      running = this.fetchNow(peer).finally(() => this.fetching.delete(peer.id));
      this.fetching.set(peer.id, running);
    }
    return running;
  }

  /** `again`: once more when the challenge was gone by the time the signed request arrived. */
  private async fetchNow(peer: Peer, again = true): Promise<Fetched> {
    // Asks no one: 'no-answer' keeps the link as it is, without falling back to the older way.
    if (this.isSeparate()) return { state: 'no-answer' };
    if (!this.canSign() || !this.deps.renew) return { state: 'old' };
    const asked = await this.challenge(peer);
    if (asked === 'old' || asked === 'no-answer') return { state: asked };
    const request = this.deps.sign?.(peer.id, asked.challenge);
    if (!request) return { state: 'old' };
    let answer: ReturnType<typeof readToken>;
    try {
      answer = readToken(await this.deps.renew(peer, request));
    } catch {
      return { state: 'no-answer' };
    }
    if ('code' in answer) {
      if (answer.code === RENEWAL_CHALLENGE_GONE && again) return this.fetchNow(peer, false);
      if (answer.code !== 'ERR_RELAY_NOT_LINKED') this.deps.log?.(`[relay] ${peer.name} gave this computer no new token: ${answer.code}`);
      return { state: answer.code === 'ERR_RELAY_NOT_LINKED' ? 'not-linked' : 'no-answer' };
    }
    const { token } = answer;
    if (tokenAccess(token) === 'read') return { state: 'no-answer' };
    await this.update((remote) => withComputers(remote, remote.client.computers.map((computer) => {
      // The link's own routes, and any found route that came with the same token.
      const carried = new Set(computer.routes.filter((route) => route.relay?.computerId === peer.id && tokenAccess(route.token) !== 'read' && !isUnlinkedRoute(route) && route.token !== '').map((route) => route.token));
      return carried.size ? { ...computer, routes: computer.routes.map((route) => (carried.has(route.token) ? { ...route, token } : route)) } : computer;
    })));
    return { state: 'renewed', token };
  }

  /**
   * Calls a linked computer. A token it no longer takes is replaced once, by asking for this computer's own
   * with its key, and the call is made again with that.
   */
  async callPeer(profile: LinkedComputer, channel: string, args: unknown[]): Promise<JsonValue | undefined> {
    this.refuseIfSeparate(`nothing was asked of ${profile.label}`);
    const full = tokenAccess(profile.token) !== 'read';
    // Another call may have renewed it already.
    const saved = full ? this.linked().find((candidate) => candidate.relay.computerId === profile.relay.computerId) : undefined;
    const current = saved ? { ...profile, token: saved.token } : profile;
    try {
      return await this.deps.call(current, channel, args);
    } catch (error) {
      if (!full || !(error instanceof RemoteRequestError && error.code === 'ERR_REMOTE_DAEMON_AUTH_INVALID')) throw error;
      const fetched = await this.fetchOwn(this.peerOf(profile));
      if (fetched.state !== 'renewed') throw error;
      return this.deps.call({ ...profile, token: fetched.token }, channel, args);
    }
  }

  /** A new token for this computer's link with `computerId`, asked for with its key: null when there is none. For the window's own connection. */
  async renewedToken(computerId: string): Promise<string | null> {
    const profile = this.linked().find((candidate) => candidate.relay.computerId === computerId);
    if (!profile) return null;
    const fetched = await this.fetchOwn(this.peerOf(profile));
    if (fetched.state === 'not-linked') this.inBackground(() => this.forgetUnlinked([computerId]));
    return fetched.state === 'renewed' ? fetched.token : null;
  }

  /** Runs `check` after the checks already running. Errors are logged, never thrown. */
  private inBackground(check: () => Promise<void>): void {
    this.background = this.background.then(async () => {
      try {
        await check();
      } catch (error) {
        this.deps.log?.(`[relay] a link check did not finish: ${reasonOf(error)}`);
      }
    });
  }

  /**
   * Before a link is saved: lets a renewal already running finish, for at most `ms`, so the tokens the link
   * replaces are the ones saved when it is.
   */
  async quiet(ms = QUIET_MS): Promise<void> {
    await within(ms, this.settled(), undefined);
  }

  /** Resolves once the checks running in the background end. */
  async settled(): Promise<void> {
    let seen: Promise<void> | undefined;
    while (seen !== this.background) {
      seen = this.background;
      await seen;
    }
  }

  /** The hourly check, from when phone access is ready. */
  start(): void {
    if (this.renewTimer) return;
    this.renewTimer = setInterval(() => this.renewSoon(), RENEW_EVERY_MS);
    this.renewTimer.unref?.();
  }

  /** A full check soon, once, however many ask for one meanwhile. */
  renewSoon(): void {
    if (this.checking) {
      this.checkAgain = true;
      return;
    }
    this.checking = true;
    this.inBackground(async () => {
      try {
        do {
          this.checkAgain = false;
          await this.renewAll();
        } while (this.checkAgain);
      } finally {
        this.checking = false;
      }
    });
  }

  /**
   * On start, on coming back, after any unlink, and every hour: tells the computers still to hear of an unlink,
   * asks for this computer's own token where its token is refused, replaces the tokens of computers that sign but
   * didn't ask for theirs, and settles the phones each computer vouches for.
   */
  async renewAll(): Promise<void> {
    if (!this.canSign()) return;
    await this.sendWaiting();
    if (this.isSeparate()) return;
    const answers = await Promise.all(this.linked().map(async (profile) => {
      if (await this.ask(profile) !== 'refuses') return null;
      return (await this.fetchOwn(this.peerOf(profile))).state === 'not-linked' ? profile.relay.computerId : null;
    }));
    const gone = answers.filter((id): id is string => id !== null);
    if (gone.length) await this.forgetUnlinked(gone);
    await this.endCarried();
    await Promise.all(this.linked().map(async (profile) => {
      try {
        await this.settlePhones(profile.relay.computerId, decodeOptionalBoundary(await this.callPeer(profile, RELAY_COMPUTER_COMMANDS.phones, []), phonesSchema));
      } catch {
        // An older Pane has no list, and one that doesn't answer keeps what it vouched for until it does.
      }
    }));
  }

  /** Computers that said, with their key, that this one isn't linked there: not linked here either. */
  private async forgetUnlinked(computerIds: readonly string[]): Promise<void> {
    const keep = this.linked().map((profile) => profile.relay.computerId).filter((id) => !computerIds.includes(id)).concat(this.deps.self()?.id ?? []);
    this.deps.log?.(`[relay] ${computerIds.length} computer(s) no longer link with this one, so their links here were removed too`);
    await this.revokeLocally({ computers: computerIds, keep, named: [] });
  }

  /** Tokens of computers that sign, which they didn't ask for themselves, stop working; each linked one is told to ask. */
  private async endCarried(): Promise<void> {
    const carried = this.remote().host.clients.filter((client) => client.kind === 'computer' && client.access !== 'read' && client.proof !== 'key' && client.computerId !== undefined);
    const signers = (await Promise.all(carried.map(async (client) => {
      const computerId = client.computerId ?? '';
      const older = this.older.get(computerId);
      if (older !== undefined && Date.now() - older < OLDER_FOR_MS) return [];
      const peer = this.peerById(computerId, client.label);
      // A computer this one can't call can't be asked whether it signs: its token stays until it links here itself.
      return peer && await this.signs(peer) ? [client.id] : [];
    }))).flat();
    if (!signers.length) return;
    await this.cancel((client) => signers.includes(client.id));
    const told = new Set(carried.filter((client) => signers.includes(client.id)).map((client) => client.computerId));
    await this.tellToRenew(this.linked().filter((profile) => told.has(profile.relay.computerId)));
  }

  /** Each of those computers' tokens here stops working; the records stay, and each computer asks for a new token with its key. */
  private async cancel(which: (client: RemoteDaemonClientRecord) => boolean): Promise<string[]> {
    let ended: string[] = [];
    await this.update((remote) => {
      ended = remote.host.clients.filter((client) => client.kind === 'computer' && client.access !== 'read' && which(client)).map((client) => client.id);
      return { ...remote, host: { ...remote.host, clients: remote.host.clients.map((client) => (ended.includes(client.id) ? { ...client, tokenHash: newToken().tokenHash } : client)) } };
    });
    if (ended.length) this.deps.disconnect(ended);
    return ended;
  }

  private async tellToRenew(profiles: readonly LinkedComputer[]): Promise<void> {
    await Promise.all(profiles.map((profile) => this.callPeer(profile, RELAY_COMPUTER_COMMANDS.renewNow, [{}]).catch(() => undefined)));
  }

  /**
   * After an unlink: no token from before it works here, whoever copied it. Only computers that sign lose
   * theirs, since they ask for new ones; a computer on an older Pane keeps its link, and its gaps, until it updates.
   */
  private async cancelAll(): Promise<void> {
    if (!this.canSign()) return;
    const records = this.remote().host.clients.filter((client) => client.kind === 'computer' && client.access !== 'read' && client.computerId !== undefined);
    const signers = (await Promise.all(records.map(async (client) => {
      if (client.proof === 'key') return [client.id];
      const peer = this.peerById(client.computerId ?? '', client.label);
      return peer && await this.signs(peer) ? [client.id] : [];
    }))).flat();
    if (!signers.length) return;
    await this.cancel((client) => signers.includes(client.id));
    const told = new Set(records.filter((client) => signers.includes(client.id)).map((client) => client.computerId));
    await this.tellToRenew(this.linked().filter((profile) => told.has(profile.relay.computerId)));
  }

  /** A linked computer replaced the token this one calls it with: ask for a new one, then check the rest. */
  async renewNowFor(callerClientId: string): Promise<void> {
    const { computerId } = this.callerComputer(callerClientId);
    const profile = this.linked().find((candidate) => candidate.relay.computerId === computerId);
    // Not awaited: the caller's call returns at once, and this one's ask comes after it.
    if (profile) this.inBackground(async () => { await this.fetchOwn(this.peerOf(profile)); });
    this.renewSoon();
  }

  private saveWaiting(): void {
    try {
      this.deps.waiting?.write(JSON.stringify(this.waiting));
    } catch (error) {
      this.deps.log?.(`[relay] could not save which computers are still to hear of an unlink: ${reasonOf(error)}`);
    }
  }

  private wait(item: Waiting): void {
    this.waiting = [...this.waiting.filter((other) => !(other.to === item.to && other.computerId === item.computerId)), item];
    this.saveWaiting();
  }

  /** Tells each computer what it missed; one that still doesn't answer stays on the list. */
  private async sendWaiting(): Promise<void> {
    if (!this.waiting.length) return;
    const sent = await Promise.all(this.waiting.map(async (item) => {
      const profile = this.linked().find((candidate) => candidate.relay.computerId === item.to);
      return !profile || await this.tell(profile, [item.computerId], item.keep) ? item : null;
    }));
    const done = new Set(sent.filter((item): item is Waiting => item !== null));
    if (!done.size) return;
    this.waiting = this.waiting.filter((item) => !done.has(item));
    this.saveWaiting();
  }

  /** The full-access phones here, each with the computers its access came through, for the computers that handed them tokens on this one's word. */
  phones(): PhoneAccess[] {
    return this.remote().host.clients.flatMap((client) => (client.kind === undefined && client.access !== 'read' && client.phoneId ? [{ phoneId: client.phoneId, through: pathOf(client) }] : []));
  }

  phonesFor(callerClientId: string): PhoneAccess[] {
    this.callerComputer(callerClientId);
    return this.phones();
  }

  async phonesChanged(phones: readonly PhoneAccess[], callerClientId: string): Promise<void> {
    await this.settlePhones(this.callerComputer(callerClientId).computerId, phones, callerClientId);
  }

  /**
   * Phones here on `granter`'s word: one it no longer has, by the same path, goes, and the rest learn the path
   * they came by. Access that came back around through this computer vouches for nothing.
   */
  private async settlePhones(granter: string, listed: readonly PhoneAccess[] | undefined, callerClientId?: string): Promise<void> {
    if (!listed) return;
    const self = this.deps.self()?.id;
    const phones = listed.filter((phone) => self === undefined || !phone.through.includes(self));
    const mine = (client: RemoteDaemonClientRecord) => client.kind === undefined && client.access !== 'read' && client.grantedBy === granter;
    const pathHere = (phone: PhoneAccess) => [granter, ...phone.through];
    const same = (one: readonly string[], other: readonly string[]) => one.length === other.length && one.every((id) => other.includes(id));
    const vouches = (client: RemoteDaemonClientRecord) => phones.some((phone) => phone.phoneId === client.phoneId && (client.through === undefined || same(pathHere(phone), client.through)));
    let gone: string[] = [];
    await this.update((remote) => {
      gone = remote.host.clients.filter((client) => mine(client) && !vouches(client)).map((client) => client.id);
      const learned = remote.host.clients.map((client) => {
        if (!mine(client) || client.through !== undefined || gone.includes(client.id)) return client;
        const phone = phones.find((candidate) => candidate.phoneId === client.phoneId);
        return phone ? { ...client, through: pathHere(phone) } : client;
      });
      return { ...remote, host: { ...remote.host, clients: learned } };
    }, callerClientId);
    if (gone.length) await this.revokeLocally({ clients: (client) => gone.includes(client.id) }, callerClientId);
  }

  /** Tells each linked computer which phones are here now, so it drops the tokens it handed out for one that went. */
  private async tellPhones(): Promise<void> {
    await Promise.all(this.linked().map((profile) => this.callPeer(profile, RELAY_COMPUTER_COMMANDS.phonesChanged, [{ phones: this.phones() }]).catch(() => undefined)));
  }

  /**
   * Links with a computer of the group this one just joined through `maker`, when it signs: this computer asks it
   * for its own token, keeps a record for it that only it can get a token for, and `askBack` has it do the same.
   * `old`: it doesn't sign, so the older way applies.
   */
  async joinSigned(peer: RelayComputer, maker: { id: string; name: string }, askBack: (profile: LinkedComputer) => Promise<JsonValue | undefined>): Promise<'linked' | 'failed' | 'old'> {
    const fetched = await this.fetchOwn(peer);
    if (fetched.state === 'old') return 'old';
    if (fetched.state !== 'renewed') return 'failed';
    let added: string | undefined;
    await this.update((remote) => {
      if (remote.host.clients.some((client) => client.kind === 'computer' && client.access !== 'read' && client.computerId === peer.id)) return remote;
      const record: RemoteDaemonClientRecord = {
        id: randomUUID(),
        label: peer.name.slice(0, 60) || 'Computer',
        createdAt: new Date().toISOString(),
        tokenHash: newToken().tokenHash,
        kind: 'computer',
        computerId: peer.id,
        linkedBy: maker.name,
        proof: 'key',
        through: [maker.id],
      };
      added = record.id;
      return { ...remote, host: { ...remote.host, clients: [...remote.host.clients, record] } };
    });
    if (!linkOf(this.remote(), peer.id).routes.length) await this.saveComputer({ computer: peer, token: fetched.token, linkedBy: maker.name });
    const profile = this.linked().find((candidate) => candidate.relay.computerId === peer.id);
    try {
      if (!profile) throw new Error('its route was not saved');
      await askBack(profile);
      return 'linked';
    } catch (error) {
      this.deps.log?.(`[relay] ${peer.name} did not save its link with this computer: ${reasonOf(error)}`);
      if (added) await this.dropClient(added);
      return 'failed';
    }
  }

  /** The computers linked here that came in through `computerId`: what Unlink offers to unlink with it. */
  broughtBy(computerId: string): Array<{ id: string; name: string }> {
    const linked = linkedIds(this.remote());
    const names = new Map(this.linked().map((profile) => [profile.relay.computerId, profile.label]));
    const brought = this.remote().host.clients.flatMap((client) => (
      client.kind === 'computer' && client.access !== 'read' && client.computerId && client.computerId !== computerId && linked.has(client.computerId) && client.through?.includes(computerId) ? [client.computerId] : []));
    return [...new Set(brought)].map((id) => ({ id, name: names.get(id) ?? id }));
  }

  /** The linked computers that answered as an older Pane, which doesn't ask for its own tokens: Settings lists them. */
  notUpdated(): Array<{ id: string; name: string }> {
    const now = Date.now();
    return this.linked().flatMap((profile) => {
      const at = this.older.get(profile.relay.computerId);
      return at !== undefined && now - at < OLDER_FOR_MS * 2 ? [{ id: profile.relay.computerId, name: profile.label }] : [];
    });
  }

  /**
   * A phone or linked computer introduces a computer that signs: it is linked here, with a record whose token
   * nobody has, and gets its own token by asking with its key. The device that introduced it gets a token that opens nothing.
   */
  private async introduce(peer: RelayComputer, maker: RemoteDaemonClientRecord): Promise<{ token: string }> {
    this.refuseIfSeparate(`it was not linked with ${peer.name}`);
    await this.update((remote) => {
      if (remote.host.clients.some((client) => client.kind === 'computer' && client.access !== 'read' && client.computerId === peer.id)) return remote;
      const record: RemoteDaemonClientRecord = {
        id: randomUUID(),
        label: peer.name.slice(0, 60) || 'Computer',
        createdAt: new Date().toISOString(),
        tokenHash: newToken().tokenHash,
        kind: 'computer',
        computerId: peer.id,
        linkedBy: maker.label,
        mintedBy: maker.id,
        proof: 'key',
        through: makerPath(maker),
      };
      return { ...remote, host: { ...remote.host, clients: [...remote.host.clients, record] } };
    }, maker.id);
    return { token: newToken().token };
  }

  private unconfirmed(peer: RelayComputer): PaneError {
    // The code linked phones and computers know: they leave the pair as it is.
    return new PaneError('ERR_RELAY_ALREADY_LINKED', `${peer.name} is already linked with this computer and did not confirm it is linking again, so nothing changed.`, `Check that Pane is open on ${peer.name} with phone access on, then link the two directly with a one-time link.`);
  }

  /** A client record for a peer computer, replacing any earlier one for it, or only what `replaces` names; the new token is returned once. */
  private async addComputerClient(peer: Pick<RelayComputer, 'id' | 'name'>, maker?: RemoteDaemonClientRecord, replaces?: Replaceable): Promise<{ token: string; clientId: string }> {
    this.refuseIfSeparate(`${peer.name} was given no token to call it`);
    const { token, tokenHash } = newToken();
    const record: RemoteDaemonClientRecord = {
      id: randomUUID(),
      label: peer.name.slice(0, 60) || 'Computer',
      createdAt: new Date().toISOString(),
      tokenHash,
      kind: 'computer',
      computerId: peer.id,
    };
    if (maker) {
      record.linkedBy = maker.label;
      record.mintedBy = maker.id;
      record.through = makerPath(maker);
    }
    await this.addClient(record, replaces, maker?.id);
    return { token, clientId: record.id };
  }

  /**
   * Saves a new client record. A phone paired again, or a computer linked again, replaces its
   * earlier record here, and that record's open connections close. A read-only record replaces only
   * read-only ones: the ids are the device's own claim, so a read-only link can't remove a full-access device.
   * What an earlier record made follows `replaceClients`.
   * `asked`: refuse instead when a computer's link is no longer what it was asked about.
   * `callerClientId`: the device that asks for it, when one does.
   */
  async addClient(record: RemoteDaemonClientRecord, asked?: Replaceable, callerClientId?: string): Promise<void> {
    // A hand-out never replaces the device's own pairing here, nor another computer's hand-out, nor one that came another way.
    const samePath = (client: RemoteDaemonClientRecord) => record.through === undefined || client.through === undefined
      || (client.through.length === record.through.length && client.through.every((id) => record.through?.includes(id)));
    const sameGranter = (client: RemoteDaemonClientRecord) => client.grantedBy === record.grantedBy && (record.kind === 'computer' || samePath(client));
    const replaces = (client: RemoteDaemonClientRecord) => (record.access === 'read' ? client.access === 'read' && sameGranter(client) : record.grantedBy === undefined || sameGranter(client)) && (record.kind === 'computer'
      ? client.kind === 'computer' && client.computerId === record.computerId
      : client.kind === undefined && record.kind === undefined && record.phoneId !== undefined && client.phoneId === record.phoneId);
    let revoked: string[] = [];
    await this.update((remote) => {
      if (asked && record.computerId !== undefined) checkUnchanged(remote, { id: record.computerId, name: record.label }, asked);
      const next = replaceClients(remote, remote.host.clients.filter(replaces), record);
      revoked = next.revoked;
      const { computerId } = record;
      if (record.mintedBy === undefined || computerId === undefined || !asked?.tokens?.length) return next.remote;
      // The computer said it no longer knows the token saved for it: not linked, until a token it accepts is saved.
      return withComputers(next.remote, next.remote.client.computers.map((computer) => withoutLinks(computer, new Set([computerId]), () => true) ?? computer));
    }, callerClientId);
    if (revoked.length) this.deps.disconnect(revoked);
  }

  /** A token for a computer redeeming a link this computer opened; the caller is this computer itself. */
  mintFor(peer: Pick<RelayComputer, 'id' | 'name'>, replaces?: Replaceable): Promise<{ token: string; clientId: string }> {
    return this.addComputerClient(peer, undefined, replaces);
  }

  /** Removes a client record this computer minted for a link that did not go through. */
  async dropClient(clientId: string): Promise<void> {
    await this.revokeLocally({ clients: (client) => client.id === clientId });
  }

  /** A phone or linked computer asks this computer for a token its peer computer will use to call this one. */
  async mintLink(peer: RelayComputer, callerClientId: string): Promise<{ token: string }> {
    const linker = this.callerLinker(callerClientId);
    this.refuseIfSeparate(`it was not linked with ${peer.name}`);
    this.checkPeer(peer);
    const signs = await this.signs(peer);
    if (signs === undefined) throw this.unconfirmed(peer);
    if (signs) return this.introduce(peer, linker);
    // A phone that scans a computer again offers its links again. Replacing a working link would cut off the peer's open connection.
    const replaces = await this.checkReplaceable(peer, { callerId: linker.id });
    const { token } = await this.addComputerClient(peer, linker, replaces);
    return { token };
  }

  /**
   * Saves a computer this one can now call: its relay route with the token, plus the routes it
   * reported, on its record in `client.computers` (a computer saved already gains the routes).
   * Returns the record's id. `replaces`: refuse when the computer's link is no longer what it was asked about.
   */
  async saveComputer(peer: { computer: RelayComputer; token: string; routes?: ComputerRoutesReport; linkedBy?: string; sharedBy?: string; replaces?: Replaceable; callerClientId?: string }): Promise<string> {
    const { computer, token, linkedBy, sharedBy, replaces } = peer;
    this.refuseIfSeparate(`${computer.name} was not saved as one of its computers`);
    const watches = tokenAccess(token) === 'read';
    // A report about another relay id is not this computer's.
    const report = peer.routes && (!peer.routes.relay || peer.routes.relay.id === computer.id) ? peer.routes : undefined;
    const linkRoute: ComputerRoute = {
      id: `relay:${computer.address.replace(/\/+$/u, '')}`,
      kind: 'relay',
      source: 'link',
      baseUrl: computer.address.replace(/\/+$/u, ''),
      token,
      relay: sharedBy ? { computerId: computer.id, fingerprint: computer.fingerprint, sharedBy } : { computerId: computer.id, fingerprint: computer.fingerprint },
    };
    const confirmed = report && await this.confirmedHolder(computer, report.machineId);
    let id = '';
    await this.update((remote) => {
      if (replaces) checkUnchanged(remote, computer, replaces);
      // An install id is only stated. It joins a saved computer with this relay key, or one with no key that Tailscale confirmed holds it.
      const holder = report ? remote.client.computers.find((candidate) => candidate.machineId === report.machineId) : undefined;
      const holderRelay = holder && computerRelayId(holder);
      const joins = !holder || (holderRelay ? holderRelay === computer.id : holder.id === confirmed?.id && sameTailnetMachine(holder, confirmed));
      // The computer saved under this key stays the one, whatever install id it states now, so "off" stays with it.
      const keyed = holderRelay === computer.id ? holder : remote.client.computers.find((candidate) => computerRelayId(candidate) === computer.id);
      const elsewhere = keyed !== undefined && keyed !== holder && (holder !== undefined || keyed.machineId !== undefined);
      // Nor does a read-only one merge into a computer this one reaches any other way: full access stays as it is.
      const machineId = !joins || elsewhere || (watches && holder && !isWatchedComputer(holder)) ? undefined : report?.machineId;
      const saved = upsertComputer(remote.client.computers, {
        machineId,
        relayId: computer.id,
        label: computer.name,
        os: report?.os,
        linkedBy,
        routes: [...(report ? foundRoutes(report, token) : []), linkRoute],
      });
      id = saved.id;
      // Full access leaves none of an earlier read-only share's routes behind, nor the mark of a link that ended.
      const computers = watches ? saved.computers : saved.computers.map((candidate) => (
        candidate.id === id ? { ...candidate, routes: candidate.routes.filter((route) => tokenAccess(route.token) !== 'read' && !isUnlinkedRoute(route)) } : candidate));
      return { ...remote, client: { ...remote.client, computers } };
    }, peer.callerClientId);
    this.deps.log?.(`[relay] linked with ${computer.name} (${computer.id})${linkedBy ? `, linked by ${linkedBy}` : ''}`);
    return id;
  }

  /** The saved computer with this install id and no relay key, when the machine at its Tailscale name holds `computer`'s key. */
  private async confirmedHolder(computer: RelayComputer, machineId: string): Promise<RemoteComputer | undefined> {
    const holder = this.remote().client.computers.find((candidate) => candidate.machineId === machineId && !computerRelayId(candidate));
    const route = holder?.routes.find((candidate) => candidate.tailnetMachine && candidate.tailnetDomain);
    if (!route?.tailnetMachine || !route.tailnetDomain || !this.deps.tailnetRelayKey) return undefined;
    const key = await within(TAILNET_KEY_DEADLINE_MS, this.deps.tailnetRelayKey({ name: route.tailnetMachine, domain: route.tailnetDomain }, route.token), undefined);
    return key?.computerId === computer.id && key.fingerprint === computer.fingerprint ? holder : undefined;
  }

  /**
   * A phone or linked computer hands this computer the token to call a peer it just linked. A link that
   * works stays as it is, and any other is saved only once the peer itself accepts the token: a listed
   * computer keeps its record when the one that made it is unlinked.
   */
  async saveLink(peer: RelayComputer, token: string, callerClientId: string): Promise<void> {
    const linker = this.callerLinker(callerClientId);
    this.refuseIfSeparate(`it was not linked with ${peer.name}`);
    this.checkPeer(peer);
    const started = Date.now();
    const { state, clients, asked } = await this.standing(peer);
    // Not an error: a phone or computer from before this check would stop halfway through linking the pair.
    if (state === 'linked') return;
    if (state === 'unanswered') throw this.unconfirmed(peer);
    // A computer that signs gives this one its own token, if it links with it; the token offered goes unused.
    const fetched = await this.fetchOwn(peer);
    if (fetched.state === 'renewed') {
      if (!linkOf(this.remote(), peer.id).routes.length) await this.saveComputer({ computer: peer, token: fetched.token, linkedBy: linker.label, callerClientId });
      return;
    }
    if (fetched.state !== 'old') {
      throw new PaneError('ERR_RELAY_LINK_UNCONFIRMED', `${peer.name} did not confirm this link, so it was not saved.`, `Check that Pane is open on ${peer.name} with phone access on, then link the two directly with a one-time link.`);
    }
    // Listing a computer vouches for its record here, and another device made this one and may hold it: only a direct link replaces it.
    const another = state === 'no-route' && clients.some((client) => client.mintedBy !== undefined && client.mintedBy !== linker.id && client.id !== linker.id);
    if (another || !await this.acceptsOffered(peer, token, Math.min(ASK_DEADLINE_MS, ANSWER_DEADLINE_MS - (Date.now() - started)))) {
      // Not "already linked", which a phone takes for done: this pair is still to link.
      throw new PaneError('ERR_RELAY_LINK_UNCONFIRMED', `${peer.name} did not confirm this link, so it was not saved.`, `Check that Pane is open on ${peer.name} with phone access on, then link the two directly with a one-time link.`);
    }
    await this.saveComputer({ computer: peer, token, linkedBy: linker.label, replaces: asked, callerClientId });
  }

  /** A linked computer hands out a token for a phone that just paired with it. */
  async grantPhone(phone: { label: string; phoneId?: string; through?: string[] }, callerClientId: string): Promise<{ token: string }> {
    const granter = this.callerComputer(callerClientId);
    // A computer linked before the switch was turned on brings no new device here.
    this.refuseIfSeparate(`the phone paired with ${granter.label} was given no access to it`);
    const { token, tokenHash } = newToken();
    const record: RemoteDaemonClientRecord = {
      id: randomUUID(),
      label: phone.label.slice(0, 60) || 'Phone',
      createdAt: new Date().toISOString(),
      tokenHash,
      linkedBy: granter.label,
      grantedBy: granter.computerId,
    };
    // From a Pane too old to say the path, none: it is learned once that computer updates (`settlePhones`).
    if (phone.through) record.through = [...new Set([granter.computerId, ...phone.through])].slice(0, 16);
    if (phone.phoneId) record.phoneId = phone.phoneId;
    await this.addClient(record, undefined, callerClientId);
    return { token };
  }

  /** A linked computer hands out a token for a computer that just redeemed its link; unlinking the granter revokes it. */
  async grantComputer(peer: RelayComputer, callerClientId: string): Promise<{ token: string }> {
    const granter = this.callerComputer(callerClientId);
    this.refuseIfSeparate(`it was not linked with ${peer.name}`);
    this.checkPeer(peer);
    const signs = await this.signs(peer);
    if (signs === undefined) throw this.unconfirmed(peer);
    if (signs) return this.introduce(peer, granter);
    const replaces = await this.checkReplaceable(peer, { callerId: granter.id });
    const { token } = await this.addComputerClient(peer, granter, replaces);
    return { token };
  }

  /**
   * A linked computer hands out a read-only token for a phone or computer that paired Read only with
   * it. Unlinking the granter revokes it.
   */
  async grantRead(device: { label: string; phoneId: string } | { peer: RelayComputer }, callerClientId: string): Promise<{ token: string }> {
    const granter = this.callerComputer(callerClientId);
    this.refuseIfSeparate(`the device paired with ${granter.label} was given no access to it`);
    const { token, tokenHash } = newToken('read');
    const record: RemoteDaemonClientRecord = {
      id: randomUUID(),
      label: ('peer' in device ? device.peer.name : device.label).slice(0, 60) || 'Device',
      createdAt: new Date().toISOString(),
      tokenHash,
      access: 'read',
      linkedBy: granter.label,
      grantedBy: granter.computerId,
    };
    if ('peer' in device) {
      this.checkPeer(device.peer);
      record.kind = 'computer';
      record.computerId = device.peer.id;
    } else record.phoneId = device.phoneId;
    await this.addClient(record, undefined, callerClientId);
    return { token };
  }

  /** Tokens on every linked computer for a phone that just paired here, skipping those it has. Read-only for a read-only phone. */
  grantsFor({ access, ...phone }: { label: string; phoneId?: string; access?: ReadOnlyMark; through?: string[] }, known: readonly string[]): Promise<RelayComputerGrant[]> {
    // Without an id, other computers could neither replace nor remove a read-only device's token.
    if (access === 'read' && phone.phoneId === undefined) return Promise.resolve([]);
    return this.grants(access === 'read' ? RELAY_COMPUTER_COMMANDS.grantRead : RELAY_COMPUTER_COMMANDS.grantPhone, phone, known, access);
  }

  /** Tokens on every linked computer for a computer that just redeemed this computer's link, skipping those it has and any that takes longer than `ms`. */
  computerGrantsFor(peer: RelayComputer, known: readonly string[], access?: ReadOnlyMark, ms?: number): Promise<RelayComputerGrant[]> {
    return this.grants(access === 'read' ? RELAY_COMPUTER_COMMANDS.grantRead : RELAY_COMPUTER_COMMANDS.grantComputer, { peer }, [...known, peer.id], access, ms);
  }

  private async grants(channel: string, request: { label: string; phoneId?: string; through?: string[] } | { peer: RelayComputer }, known: readonly string[], access?: ReadOnlyMark, ms?: number): Promise<RelayComputerGrant[]> {
    // A separate computer asks no other computer for a token: a phone that pairs with it gets this computer alone.
    if (this.isSeparate()) return [];
    const asked = this.linked().filter((profile) => !known.includes(profile.relay.computerId)).map(async (profile) => {
      try {
        const grant = () => this.callPeer(profile, channel, [request]);
        const [result, computer] = await Promise.all([
          // In order with the lists this computer sends it, so an older list never drops the new token.
          access === 'read' ? this.inOrder(profile, grant) : grant(),
          this.callPeer(profile, 'relay:client:computer', []),
        ]);
        const token = decodeOptionalBoundary(result, grantedTokenSchema)?.token;
        const info = decodeOptionalBoundary(computer, relayComputerSchema);
        // A linked computer that hands out another level than it was asked for hands out nothing.
        if (token === undefined || tokenAccess(token) !== access || !info || info.id !== profile.relay.computerId) return null;
        return { computer: info, token };
      } catch (error) {
        this.deps.log?.(`[relay] ${profile.label} did not hand out a token: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    });
    const grants = await Promise.all(ms === undefined ? asked : asked.map((grant) => within(ms, grant, null)));
    if (access === 'read' && !this.sharesWith(request)) {
      // Removed while its tokens were on the way: the others drop them, and the device gets none.
      void this.tellReadDevices();
      return [];
    }
    return grants.filter((grant): grant is RelayComputerGrant => grant !== null);
  }

  private sharesWith(request: { label: string; phoneId?: string } | { peer: RelayComputer }): boolean {
    const key = 'peer' in request ? readDeviceKey({ computerId: request.peer.id }) : readDeviceKey({ phoneId: request.phoneId ?? '' });
    return this.readDevices().some((device) => readDeviceKey(device) === key);
  }

  /** Runs calls to one linked computer one at a time, in the order they were asked for. */
  private inOrder<T>(profile: LinkedComputer, run: () => Promise<T>): Promise<T> {
    const peer = profile.relay.computerId;
    const result = (this.lastCalls.get(peer) ?? Promise.resolve()).then(run);
    this.lastCalls.set(peer, result.catch(() => undefined));
    return result;
  }

  /** A paired phone's "Your computers" refresh. */
  async computersFor(callerClientId: string, known: readonly string[]): Promise<RelayComputerGrant[]> {
    // A phone only: a token handed to a linked computer would outlive that computer's removal.
    const phone = this.callerPhone(callerClientId);
    // Only the computer a device is paired Read only with asks others for its tokens. One that was
    // handed its token asking again would replace the pairing's own token, or undo its removal.
    if (phone.access === 'read' && phone.grantedBy !== undefined) return [];
    const { label, phoneId } = phone;
    const granted = await this.grantsFor(phone.access === 'read' ? { label, phoneId, access: phone.access } : { label, phoneId, through: pathOf(phone) }, known);
    if (phone.access === 'read' || this.remote().host.clients.some((client) => client.id === callerClientId)) return granted;
    // Removed while the others answered: they drop what they just handed out, and the phone gets none.
    await this.tellPhones();
    return [];
  }

  /** Revokes a phone here, by its install id, with its glasses: also copies another computer added, which name no maker. */
  async removePhone(phoneId: string, callerClientId: string): Promise<void> {
    this.callerComputer(callerClientId);
    await this.revokeLocally({ clients: (client) => isPhoneOrItsGlasses(client, phoneId) }, callerClientId);
  }

  /** The devices paired Read only with this computer itself: the one list linked computers follow. */
  readDevices(): ReadDevice[] {
    return this.remote().host.clients.flatMap((client) => (client.access === 'read' && client.grantedBy === undefined ? readDeviceOf(client) ?? [] : []));
  }

  readDevicesFor(callerClientId: string): ReadDevice[] {
    this.callerComputer(callerClientId);
    return this.readDevices();
  }

  async readDevicesChanged(devices: readonly ReadDevice[], callerClientId: string): Promise<void> {
    await this.keepGrantsFor(this.callerComputer(callerClientId).computerId, devices, Infinity, callerClientId);
  }

  /** Drops read-only tokens this computer handed out for `granter`, except for the devices still paired with it. */
  private async keepGrantsFor(granter: string, devices: readonly ReadDevice[], asked = Infinity, callerClientId?: string): Promise<void> {
    const kept = new Set(devices.map(readDeviceKey));
    const stale = (client: RemoteDaemonClientRecord) => {
      const device = readDeviceOf(client);
      return client.access === 'read' && client.grantedBy === granter && Date.parse(client.createdAt) < asked && (device === null || !kept.has(readDeviceKey(device)));
    };
    if (this.remote().host.clients.some(stale)) await this.revokeLocally({ clients: stale }, callerClientId);
    this.deps.sharerConfirmed(granter);
  }

  /** Tells each linked computer which devices are still paired Read only here; one that did not answer is told again until it does. */
  async tellReadDevices(): Promise<{ told: string[]; notReached: string[] }> {
    const told: string[] = [];
    const notReached: string[] = [];
    await Promise.all(this.linked().map(async (profile) => {
      try {
        // The list as it is when it is sent, not when the call was queued.
        await this.inOrder(profile, () => this.callPeer(profile, RELAY_COMPUTER_COMMANDS.readDevicesChanged, [{ devices: this.readDevices() }]));
        told.push(profile.label);
      } catch (error) {
        // A Pane from before access levels never handed out a read-only token.
        if (!(error instanceof RemoteRequestError && error.code === 'ERR_UNKNOWN_CHANNEL')) notReached.push(profile.label);
      }
    }));
    if (notReached.length) this.retryReadDevices();
    else this.retryMs = RETRY_READ_DEVICES_MS;
    return { told, notReached };
  }

  /** Asks each linked computer which devices are still paired Read only with it, and drops the tokens handed out for any other. */
  async followReadDevices(): Promise<void> {
    let missed = false;
    await Promise.all(this.linked().map(async (profile) => {
      try {
        // A token handed out after this was asked is newer than the answer.
        const asked = Date.now();
        const devices = decodeOptionalBoundary(await this.callPeer(profile, RELAY_COMPUTER_COMMANDS.readDevices, []), boundary.array(readDeviceSchema));
        if (devices) await this.keepGrantsFor(profile.relay.computerId, devices, asked);
      } catch (error) {
        if (error instanceof RemoteRequestError && error.code === 'ERR_UNKNOWN_CHANNEL') return;
        missed ||= this.remote().host.clients.some((client) => client.grantedBy === profile.relay.computerId);
        this.deps.log?.(`[relay] ${profile.label} did not say which devices it shares with: ${reasonOf(error)}`);
      }
    }));
    if (missed) this.retryReadDevices();
  }

  /** Both ways again in a while, as long as a linked computer has not answered. */
  private retryReadDevices(): void {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void Promise.all([this.tellReadDevices(), this.followReadDevices()]);
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_READ_DEVICES_MS);
    this.retryTimer.unref?.();
  }

  stop(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.renewTimer) clearInterval(this.renewTimer);
    this.renewTimer = null;
  }

  /** A linked computer asks this one to stop sharing with a device it paired Read only. */
  async removeReadDevice(device: ReadDevice, callerClientId: string): Promise<void> {
    this.callerComputer(callerClientId);
    await this.revokeLocally({ clients: (client) => client.access === 'read' && client.grantedBy === undefined && sameReadDevice(readDeviceOf(client), device) }, callerClientId);
    void this.tellReadDevices();
  }

  /**
   * Forgets a computer here: its link both ways, the phone tokens it handed out and the links it minted,
   * except those of computers linked here. `keep` narrows those to the ones it names; a Pane from before it
   * sends none. One the person turned off stays listed, off and not linked, until they remove it on this computer.
   */
  async forgetComputer(computerId: string, callerClientId: string, keep?: readonly string[]): Promise<void> {
    this.callerComputer(callerClientId);
    await this.revokeLocally({ computers: [computerId], keep }, callerClientId);
    // After the answer is out: the caller may still have more to tell with the token it has now.
    this.inBackground(async () => {
      await this.cancelAll();
      await this.renewAll();
    });
  }

  devices(): RelayDevice[] {
    const connected = this.deps.connectedClientIds();
    return this.remote().host.clients.filter((client) => client.kind !== 'glasses').map((client) => {
      const device: RelayDevice = {
        clientId: client.id,
        kind: client.kind === 'computer' ? 'computer' : 'phone',
        label: client.label,
        connected: connected.has(client.id),
        createdAt: client.createdAt,
      };
      if (client.linkedBy) device.linkedBy = client.linkedBy;
      if (client.computerId) device.computerId = client.computerId;
      if (client.access) device.access = client.access;
      return device;
    });
  }

  /** "Remove from all your computers" on a phone's row, or on a read-only computer's. */
  async removePhoneEverywhere(clientId: string): Promise<{ removed: string[]; notReached: string[] }> {
    const record = this.remote().host.clients.find((client) => client.id === clientId);
    if (!record) return { removed: [], notReached: [] };
    // Read first: revoking here forgets the computers this phone linked.
    const peers = this.linked();
    if (record.access === 'read') return this.removeReadEverywhere(record);
    const { phoneId } = record;
    await this.revokeLocally({ clients: (client) => client.id === clientId || (phoneId !== undefined && isPhoneOrItsGlasses(client, phoneId)) });
    const removed = [this.deps.self()?.name ?? 'This computer'];
    // Other computers know the phone only by its install id; without one, they still have it.
    if (phoneId === undefined) return { removed, notReached: peers.map((profile) => profile.label) };
    const notReached: string[] = [];
    await Promise.all(peers.map(async (profile) => {
      try {
        await this.callPeer(profile, RELAY_COMPUTER_COMMANDS.removePhone, [{ phoneId }]);
        removed.push(profile.label);
      } catch {
        notReached.push(profile.label);
      }
    }));
    return { removed, notReached };
  }

  /**
   * Removes a read-only device: here and, through the list, on each linked computer. One another
   * computer shares with is removed there, or it could have its token back by asking. Full-access
   * devices that gave the same id stay.
   */
  private async removeReadEverywhere(record: RemoteDaemonClientRecord): Promise<{ removed: string[]; notReached: string[] }> {
    const here = this.deps.self()?.name ?? 'This computer';
    const device = readDeviceOf(record);
    if (record.grantedBy !== undefined && device) {
      const sharer = this.linked().find((profile) => profile.relay.computerId === record.grantedBy);
      try {
        if (!sharer) throw new Error('it is not linked with this computer');
        await this.callPeer(sharer, RELAY_COMPUTER_COMMANDS.removeReadDevice, [device]);
      } catch (error) {
        this.deps.log?.(`[relay] ${sharer?.label ?? record.grantedBy} was not asked to stop sharing with ${record.label}: ${reasonOf(error)}`);
        const by = record.linkedBy ?? 'the computer that shares it';
        throw new PaneError('ERR_READ_ONLY_SHARER_UNREACHABLE', `${record.label} is shared by ${by}, which didn't answer, so nothing was removed.`, `Wake ${by} and try again, or remove it there.`);
      }
      await this.revokeLocally({ clients: (client) => client.id === record.id });
      return { removed: [sharer.label, here], notReached: [] };
    }
    await this.revokeLocally({ clients: (client) => client.id === record.id });
    const { told, notReached } = await this.tellReadDevices();
    return { removed: [here, ...told], notReached };
  }

  /**
   * "Unlink from all your computers" on a linked computer's row: that computer forgets every linked
   * computer and each forgets it. The links it carried between the others stay.
   * `id` is its relay id or its id in `client.computers`. `also`: computers that came in through it
   * (`broughtBy`) the owner unlinks with it. Every computer that signs then replaces its link tokens.
   */
  async unlinkComputerEverywhere(id: string, also: readonly string[] = []): Promise<{ removed: string[]; notReached: string[] }> {
    const computerId = this.relayIdOf(id);
    // Only what it brought: the list the person ticked is checked again here.
    const brought = new Set(this.broughtBy(computerId).map((computer) => computer.id));
    const first = await this.unlinkOne(computerId);
    for (const other of also) {
      if (!brought.has(other)) continue;
      const result = await this.unlinkOne(other);
      first.removed.push(...result.removed.filter((name) => !first.removed.includes(name)));
      first.notReached.push(...result.notReached.filter((name) => !first.notReached.includes(name)));
    }
    await this.cancelAll();
    this.renewSoon();
    return first;
  }

  private async unlinkOne(computerId: string): Promise<{ removed: string[]; notReached: string[] }> {
    const targets = this.linked();
    const self = this.deps.self()?.id;
    // The group without it: links it minted for these stay, and links it minted for anything else go.
    const group = targets.map((profile) => profile.relay.computerId).filter((other) => other !== computerId).concat(self ?? []);
    // The computers it is removed from: this one, and each other linked computer that answers.
    const removed = [this.deps.self()?.name ?? 'This computer'];
    const notReached: string[] = [];
    await Promise.all(targets.map(async (profile) => {
      const unlinked = profile.relay.computerId === computerId;
      // The unlinked computer forgets this one and the rest; the others forget it.
      const told = unlinked ? await this.tell(profile, group, []) : await this.tell(profile, [computerId], group);
      if (!told) {
        notReached.push(profile.label);
        // Told when it next answers, whenever that is, also after Pane restarts.
        if (!unlinked) this.wait({ to: profile.relay.computerId, computerId, keep: group });
      } else if (!unlinked) removed.push(profile.label);
    }));
    await this.revokeLocally({ computers: [computerId], keep: group, named: [computerId] });
    return { removed, notReached };
  }

  /**
   * "Not you? Unlink" on the computer that made the link: undoes the join `id` made. This computer
   * and the computers it was linked with before forget every computer the join brought, and those
   * forget them. Both groups stay as they were before. Returns the names of the computers unlinked.
   */
  async undoJoin(id: string): Promise<{ removed: string[]; notReached: string[] }> {
    const remote = this.remote();
    const before = this.linked();
    const joiner = this.relayIdOf(id);
    // The join's links here are the joining computer's and every link it minted, so they are what goes with it,
    // with every computer that came in through it, even after it removed itself.
    const after = new Set(reachableIn(revokeClients(remote, { computers: [joiner], keep: [] }).remote).map((profile) => profile.relay.computerId));
    const came = new Set(this.broughtBy(joiner).map((computer) => computer.id));
    const goes = (profile: LinkedComputer) => !after.has(profile.relay.computerId) || came.has(profile.relay.computerId);
    const brought = before.filter(goes);
    const stay = before.filter((profile) => !goes(profile));
    const ours = stay.map((profile) => profile.relay.computerId).concat(this.deps.self()?.id ?? []);
    const theirs = [...new Set([...brought.map((profile) => profile.relay.computerId), joiner])];
    const notReached: string[] = [];
    await Promise.all([
      ...brought.map(async (profile) => { if (!await this.tell(profile, ours, theirs)) notReached.push(profile.label); }),
      ...stay.map(async (profile) => {
        if (await this.tell(profile, theirs, ours)) return;
        notReached.push(profile.label);
        for (const computerId of theirs) this.wait({ to: profile.relay.computerId, computerId, keep: ours });
      }),
    ]);
    await this.revokeLocally({ computers: theirs, keep: ours, named: theirs });
    await this.cancelAll();
    this.renewSoon();
    return { removed: brought.map((profile) => profile.label), notReached };
  }

  /**
   * Asks a linked computer to forget each of `computerIds` and the links they minted there, except
   * links for the computers `keep` names; false when it does not answer.
   */
  private async tell(profile: LinkedComputer, computerIds: readonly string[], keep: readonly string[]): Promise<boolean> {
    try {
      for (const computerId of computerIds) await this.callPeer(profile, RELAY_COMPUTER_COMMANDS.forgetComputer, [{ computerId, keep: [...keep] }]);
      return true;
    } catch {
      return false;
    }
  }

  private async revokeLocally(seed: Parameters<typeof revokeClients>[1], callerClientId?: string): Promise<void> {
    let revoked: string[] = [];
    await this.update((remote) => {
      const result = revokeClients(remote, seed);
      revoked = result.revoked;
      return result.remote;
    }, callerClientId);
    if (revoked.length) this.deps.disconnect(revoked);
  }
}

/** A full-access phone with this install id, or glasses it paired: "Remove from all your computers" takes both. */
function isPhoneOrItsGlasses(client: RemoteDaemonClientRecord, phoneId: string): boolean {
  if (client.phoneId !== phoneId || client.access === 'read') return false;
  return client.kind === undefined || client.kind === 'glasses';
}

/** How main reaches a computer's address: Pane's relay by name, or a development relay and CA. */
interface ComputerDialOptions {
  dial?: { host: string; port: number };
  extraCa?: string;
}

/** `POST <url>` with a JSON body; resolves with the status and parsed JSON. With a fingerprint, any other key is refused. */
function postJson(
  options: ComputerDialOptions,
  target: { url: string; label: string; body: unknown; token?: string; fingerprint?: string; computerId?: string },
): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const url = new URL(target.url);
    const headers: OutgoingHttpHeaders = { 'content-type': 'application/json', host: url.host };
    if (target.token) headers.authorization = `Bearer ${target.token}`;
    const request = https.request({
      host: options.dial?.host ?? url.hostname,
      port: options.dial?.port ?? (url.port || 443),
      servername: url.hostname,
      path: url.pathname,
      method: 'POST',
      headers,
      ca: options.extraCa ? [...tls.rootCertificates, options.extraCa] : undefined,
      checkServerIdentity: target.fingerprint ? pinnedServerIdentity(target.fingerprint, target.label) : target.computerId ? pinnedComputerId(target.computerId, target.label) : tls.checkServerIdentity,
      timeout: 15_000,
    }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { text += chunk; });
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode ?? 0, json: JSON.parse(text) });
        } catch {
          reject(new Error(`${target.label} answered HTTP ${response.statusCode}.`));
        }
      });
      // A computer that sleeps or drops off mid-reply ends the response with no 'end' or 'error'.
      response.on('close', () => {
        if (!response.complete) reject(new Error(`${target.label} stopped answering partway through its reply.`));
      });
    });
    // The socket timeout restarts with every byte; this bounds the whole call.
    const deadline = setTimeout(() => request.destroy(new Error(`${target.label} did not finish answering within ${CALL_DEADLINE_MS / 1000} seconds.`)), CALL_DEADLINE_MS);
    request.on('close', () => clearTimeout(deadline));
    request.on('timeout', () => request.destroy(new Error(`${target.label} did not answer within 15 seconds.`)));
    request.on('error', reject);
    request.end(JSON.stringify(target.body));
  });
}

/**
 * `POST <address>/invoke` with a link token. The peer's certificate must carry the key its
 * fingerprint names, so a second certificate for the same name (D-16 trust model) is refused.
 */
export function createComputerCaller(options: ComputerDialOptions = {}): CallComputer {
  return async (profile, channel, args) => {
    const { status, json } = await postJson(options, {
      url: new URL('/invoke', profile.baseUrl).toString(),
      label: profile.label,
      body: { channel, args },
      token: profile.token,
      fingerprint: profile.relay?.fingerprint,
    });
    const body = decodeOptionalBoundary(json, invokeAnswerSchema);
    if (!body) throw new Error(`${profile.label} answered HTTP ${status}.`);
    if (body.ok) return body.result;
    const error = decodeOptionalBoundary(body.error, invokeErrorSchema);
    throw new RemoteRequestError(error?.message ?? `HTTP ${status}`, status, error?.code ?? null);
  };
}

/** A body for a computer's unauthenticated pairing routes: `/pair/preview` takes the secret, `/pair/exchange` the whole request. */
type PairingPostBody = { secret: string } | RelayExchangeRequest;

/** Posts to a computer's pairing routes (`/pair/preview`, `/pair/exchange`) before its key is known; the public certificate is checked. */
export type PostToComputer = (address: string, path: '/pair/preview' | '/pair/exchange', body: PairingPostBody, label: string) => Promise<{ status: number; json: unknown }>;

export function createComputerPoster(options: ComputerDialOptions = {}): PostToComputer {
  return (address, path, body, label) => postJson(options, { url: new URL(path, address).toString(), label, body });
}

/** Posts to a computer's renewal route, pinned to its saved key, or with none to the key its id names. */
export function createRenewalPoster(options: ComputerDialOptions = {}): PostRenewal {
  return async (peer, body) => {
    const { status, json } = await postJson(options, { url: new URL(RENEWAL_PATH, peer.address).toString(), label: peer.name, body, fingerprint: peer.fingerprint, computerId: peer.id });
    return { status, json: decodeOptionalBoundary(json, boundary.json) };
  };
}
