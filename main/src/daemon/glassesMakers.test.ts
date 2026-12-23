import { createHash } from 'crypto';
import http from 'http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../types/config';
import { registerWorkspaceCommands } from '../ipc/workspace';
import { createDefaultRemoteDaemonConfig, type RemoteDaemonClientRecord } from '../../../shared/types/remoteDaemon';
import { decodeGlassesPairingCode, GLASSES_COMMANDS } from '../../../shared/types/glasses';
import { boundary, decodeBoundary, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import { hashDeviceToken } from './auth';
import { PaneCommandRegistry } from './commandRegistry';
import { PaneRemoteHttpApiServer, type WorkspaceAccessPolicy } from './httpApiServer';
import { RelayLinks } from './relay/relayLinks';
import { PaneWorkspaceHostController } from './workspaceHost';

const OWNER = 'me@example.com';
const PHONE = 'pane-native-phone-a';
const ORIGIN = 'http://127.0.0.1:54456';
const Y = 'yyyyyyyyyyyyyyyy';
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const owner = { 'Tailscale-User-Login': OWNER };
const record = (id: string, more: Partial<RemoteDaemonClientRecord> = {}): RemoteDaemonClientRecord => ({
  id, label: id, createdAt: '2026-11-15T09:00:00.000Z', tokenHash: hashDeviceToken(`${id}-token`), ...more,
});
/** A phone paired with this computer itself, a linked computer, and a phone that computer handed a token. */
const phone = record('phone', { phoneId: PHONE });
const linked = record('y', { kind: 'computer', computerId: Y });
const passedOn = record('passed-on', { phoneId: PHONE, grantedBy: Y });

/** A computer with its real glasses store, glasses commands, links, and both listeners: the relay's and Tailscale's. */
async function computer(name: string, clients: RemoteDaemonClientRecord[] = [], others: Computer[] = []) {
  const remoteDaemon = createDefaultRemoteDaemonConfig();
  remoteDaemon.host.config = { ...remoteDaemon.host.config, enabled: true, listenPort: 0 };
  remoteDaemon.host.clients = clients;
  let config: Partial<AppConfig> = { remoteDaemon, workspaces: {} };
  let held: Promise<void> | undefined;
  const store = {
    getConfig: () => config,
    on: () => ({}),
    off: () => ({}),
    updateConfigWith: async (update: (value: AppConfig) => Partial<AppConfig>) => {
      if (held) await held;
      // SAFETY: the code under test reads and writes only remoteDaemon and workspaces.
      config = { ...config, ...update(config as AppConfig) };
      return config;
    },
  };
  const registry = new PaneCommandRegistry();
  registry.register('runpane:panels:screen', () => ({ ran: true }));
  // Tailscale is absent, so this host touches nothing on this machine.
  const host = new PaneWorkspaceHostController(registry, store, { kind: 'allowed', onByDefault: true }, async () => ({ ok: false, stdout: '', stderr: '' }));
  stops.push(() => host.shutdown());
  registerWorkspaceCommands(registry, host, store, '2.4.300', {
    readStatus: async () => JSON.stringify({
      BackendState: 'Running', MagicDNSSuffix: 'tail1.ts.net', Self: { DNSName: `${name}.tail1.ts.net.`, UserID: 1, OS: 'macOS' },
      Peer: Object.fromEntries(others.map((other, at) => [`p${at}`, { DNSName: `${other.name}.tail1.ts.net.`, UserID: 1, OS: 'linux', Online: true, TailscaleIPs: [`100.64.0.${at + 2}`] }])),
      User: { 1: { LoginName: OWNER } },
    }),
    probe: async (machine) => ({ kind: 'described', description: { machineName: machine.name, visibility: 'owner', passwordProtected: false, paneVersion: '2.4.300' } }),
    // As the owner, over Tailscale.
    call: async (machine, channel, args) => {
      const answer = await others.find((other) => other.name === machine.name)?.invoke(channel, args, owner, 'tailscale');
      if (!answer) return { kind: 'unreachable', detail: 'no Pane' };
      return answer.status === 200 ? { kind: 'answered', statusCode: 200, ok: true, result: answer.result } : { kind: 'answered', statusCode: answer.status, ok: false, code: answer.code };
    },
  });
  const links = new RelayLinks({
    config: store, self: () => undefined, call: async () => ({}), disconnect: () => undefined, connectedClientIds: () => new Set(), sharerConfirmed: () => undefined,
  });
  registry.register('relay:client:grant-phone', (request, caller) => links.grantPhone(
    decodeBoundary(request, boundary.object({ label: boundary.string, phoneId: boundary.string })), decodeBoundary(caller, boundary.object({ clientId: boundary.string })).clientId));
  const policy: WorkspaceAccessPolicy = { visibility: 'owner', ownerLogin: OWNER, tailnetLogins: new Set([OWNER]), verifySecret: null };
  const listen = async (workspace?: ConstructorParameters<typeof PaneRemoteHttpApiServer>[2]) => {
    const server = new PaneRemoteHttpApiServer(registry, { getConfig: () => ({ remoteDaemon: config.remoteDaemon }) }, { heartbeatIntervalMs: 20, glasses: host.glasses, ...workspace });
    stops.push(() => server.stop());
    await server.start();
    return server.getAddress()?.port ?? 0;
  };
  const ports = { relay: await listen(), tailscale: await listen({ workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => policy, glasses: host.glasses } }) };
  const invoke = (channel: string, args: JsonValue[], headers: Record<string, string>, via: 'relay' | 'tailscale' = 'relay') => new Promise<{ status: number; result: JsonValue; code?: string; message?: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: ports[via], method: 'POST', path: via === 'tailscale' ? '/serve-secret/invoke' : '/invoke', headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const body = decodeBoundary(JSON.parse(Buffer.concat(chunks).toString('utf8')), boundary.object({
          result: boundary.optional(boundary.json), error: boundary.optional(boundary.object({ code: boundary.optional(boundary.string), message: boundary.optional(boundary.string) })),
        }));
        resolve({ status: res.statusCode ?? 0, result: body.result ?? null, code: body.error?.code, message: body.error?.message });
      });
    });
    req.once('error', reject);
    req.end(JSON.stringify({ channel, args }));
  });
  const code = async (from: Record<string, string>, via: 'relay' | 'tailscale' = 'relay', phoneId = PHONE, more: Record<string, JsonValue> = {}) => {
    const made = await invoke(GLASSES_COMMANDS.createPairingSecret, [{ deviceName: 'G', phoneId, ...more }, { clientId: 'phone' }], from, via);
    expect(made.status).toBe(200);
    return decodeBoundary(made.result, boundary.object({ secret: boundary.string })).secret;
  };
  const trade = (secret: string) => invoke(GLASSES_COMMANDS.pair, [{ secret }], { Origin: ORIGIN });
  const tokenOf = (answer: { status: number; result: JsonValue }) => {
    expect(answer.status).toBe(200);
    return decodeBoundary(answer.result, boundary.object({ token: boundary.string })).token;
  };
  return {
    name, store, host, links, registry, invoke, code, trade, ports,
    /** Config writes wait in order until the returned function runs. */
    hold: () => { let release = () => {}; held = new Promise((resolve) => { release = resolve; }); return () => { held = undefined; release(); }; },
    pair: async (from: Record<string, string>, via: 'relay' | 'tailscale' = 'relay', phoneId = PHONE) => tokenOf(await trade(await code(from, via, phoneId))),
    works: async (token: string) => (await invoke('runpane:panels:screen', [{}], { Origin: ORIGIN, ...bearer(token) })).status === 200,
    /** The glasses ask for the person's other computers, and join each that made them a code. Their names. */
    async spread(token: string) {
      const asked = await invoke(GLASSES_COMMANDS.vouch, [], { Origin: ORIGIN, ...bearer(token) });
      if (asked.status !== 200) return { joined: [], code: asked.code };
      const made = decodeBoundary(asked.result, boundary.object({ code: boundary.nullable(boundary.string) })).code;
      const joined = [];
      for (const entry of made ? decodeGlassesPairingCode(made).computers : []) {
        const there = others.find((other) => other.name === entry.name);
        if (there) joined.push({ name: entry.name, token: tokenOf(await there.trade(entry.secret)) });
      }
      return { joined };
    },
    clients: () => config.remoteDaemon?.host.clients ?? [],
    revoked: () => config.workspaces?.glassesRevokedPhoneIds ?? [],
  };
}
type Computer = Awaited<ReturnType<typeof computer>>;

describe('glasses go with the device that paired them', () => {
  it.each<[string, RemoteDaemonClientRecord[], string, (host: Computer) => Promise<object | void>]>([
    ['a phone', [phone], 'phone-token', (host) => host.links.dropClient('phone')],
    ['a phone, everywhere', [phone], 'phone-token', (host) => host.links.removePhoneEverywhere('phone')],
    ['a linked computer', [linked], 'y-token', (host) => host.links.unlinkComputerEverywhere(Y)],
    ['the linked computer that gave the phone its access', [linked, passedOn], 'passed-on-token', (host) => host.links.unlinkComputerEverywhere(Y)],
  ])('%s', async (_maker, clients, token, remove) => {
    const host = await computer('host', clients);
    const glasses = await host.pair(bearer(token));
    const unused = await host.code(bearer(token));
    expect(await host.works(glasses)).toBe(true);
    await remove(host);
    expect(await host.works(glasses)).toBe(false);
    expect(host.host.glasses.list()).toEqual([]);
    // As Revoke does: no code still works, and no other computer can add them back.
    expect((await host.trade(unused)).code).toBe('ERR_GLASSES_PAIRING_SECRET_INVALID');
    expect((await host.invoke(GLASSES_COMMANDS.createPairingSecret, [{ deviceName: 'G', phoneId: PHONE, unlessRevoked: true }], owner, 'tailscale')).code).toBe('ERR_GLASSES_REVOKED_HERE');
  });

  it('a code another computer got for them before', async () => {
    const host = await computer('host', [phone]);
    await host.pair(bearer('phone-token'));
    const vouched = await host.code(owner, 'tailscale', PHONE, { unlessRevoked: true });
    await host.links.dropClient('phone');
    expect((await host.trade(vouched)).code).toBe('ERR_GLASSES_PAIRING_SECRET_INVALID');
  });

  it.each(['relay', 'tailscale'] as const)('and their open connection closes: %s', async (via) => {
    const host = await computer('host', [linked]);
    const token = await host.pair(bearer('y-token'));
    let closed = false;
    await new Promise<void>((resolve, reject) => {
      const headers = via === 'tailscale' ? { Origin: ORIGIN, ...bearer(token), ...owner } : { Origin: ORIGIN, ...bearer(token) };
      const req = http.request({ host: '127.0.0.1', port: host.ports[via], path: via === 'tailscale' ? '/serve-secret/events' : '/events', headers }, (res) => {
        expect(res.statusCode).toBe(200);
        res.resume();
        res.on('close', () => { closed = true; });
        resolve();
      });
      req.once('error', reject);
      req.end();
    });
    expect(closed).toBe(false);
    await host.links.unlinkComputerEverywhere(Y);
    await vi.waitFor(() => expect(closed).toBe(true), { timeout: 1000 });
  });

  it('when the code is used while the write that removes its maker waits before it', async () => {
    const host = await computer('host', [linked]);
    const secret = await host.code(bearer('y-token'));
    const release = host.hold();
    const unlinking = host.links.unlinkComputerEverywhere(Y);
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    const trading = host.trade(secret);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    release();
    await unlinking;
    expect((await trading).code).toBe('ERR_GLASSES_PAIRING_SECRET_INVALID');
    expect(host.clients()).toEqual([]);
  });

  it('also after the phone paired or was handed its access again', async () => {
    const direct = await computer('direct', [phone]);
    const glasses = await direct.pair(bearer('phone-token'));
    await direct.links.addClient(record('again', { phoneId: PHONE }));
    expect(await direct.works(glasses)).toBe(true);
    await direct.links.dropClient('again');
    expect(await direct.works(glasses)).toBe(false);

    const through = await computer('through', [linked, passedOn]);
    const others = await through.pair(bearer('passed-on-token'));
    await through.invoke('relay:client:grant-phone', [{ label: 'P', phoneId: PHONE }], bearer('y-token'));
    expect(await through.works(others)).toBe(true);
    await through.links.unlinkComputerEverywhere(Y);
    expect(await through.works(others)).toBe(false);
  });

  it.each(['the phone', 'the computer'])('when the phone\'s access came through a computer and it then pairs here itself, they stay until either is removed: %s', async (which) => {
    const other = await computer('other');
    const host = await computer('host', [linked, passedOn], [other]);
    const glasses = await host.pair(bearer('passed-on-token'));
    await host.links.addClient(record('itself', { phoneId: PHONE }));
    expect(await host.works(glasses)).toBe(true);
    expect((await host.spread(glasses)).joined).toEqual([]);
    await (which === 'the phone' ? host.links.dropClient('itself') : host.links.unlinkComputerEverywhere(Y));
    expect(await host.works(glasses)).toBe(false);
  });

  it('also when the phone paired them over Tailscale, though not ones only the owner\'s login paired', async () => {
    const host = await computer('host', [linked, passedOn, phone]);
    const [byPhone, byLogin] = [await host.pair(owner, 'tailscale'), await host.pair(owner, 'tailscale', 'another-phone')];
    const unused = await host.code(owner, 'tailscale');
    await host.links.dropClient('phone');
    expect([await host.works(byPhone), await host.works(byLogin)]).toEqual([false, true]);
    expect((await host.trade(unused)).status).toBe(403);
    expect(host.revoked()).toEqual([PHONE]);
  });

  it('not when the owner pairs them for a phone known here only through a linked computer: they are the owner\'s, and stay when it is unlinked', async () => {
    const other = await computer('other');
    const host = await computer('host', [linked, passedOn], [other]);
    const glasses = await host.pair(owner, 'tailscale');
    expect((await host.spread(glasses)).joined).toHaveLength(1);
    await host.links.unlinkComputerEverywhere(Y);
    expect(await host.works(glasses)).toBe(true);
    expect(host.host.glasses.list()).toHaveLength(1);
  });

  it('when the owner pairs them, only with a phone paired here itself', async () => {
    const host = await computer('host', [linked, passedOn, phone]);
    const glasses = await host.pair(owner, 'tailscale');
    await host.links.unlinkComputerEverywhere(Y);
    expect(await host.works(glasses)).toBe(true);
    await host.links.dropClient('phone');
    expect(await host.works(glasses)).toBe(false);
  });

  it('at once when a computer links here itself and replaces a token another computer made in its name', async () => {
    const x = 'xxxxxxxxxxxxxxxx';
    const host = await computer('host', [linked, record('as-x', { kind: 'computer', computerId: x, mintedBy: 'y' })]);
    const glasses = await host.pair(bearer('as-x-token'));
    await host.links.addClient(record('x', { kind: 'computer', computerId: x }));
    expect(await host.works(glasses)).toBe(false);
  });

  it('but glasses from before makers were saved stay, listed, until revoked', async () => {
    const host = await computer('host', [phone, linked, record('old', { kind: 'glasses', phoneId: PHONE })]);
    await host.links.dropClient('phone');
    await host.links.unlinkComputerEverywhere(Y);
    expect(host.host.glasses.list().map((device) => device.id)).toEqual(['old']);
    expect(await host.host.glasses.revoke('old')).toBe(true);
    expect(host.clients()).toEqual([]);
  });
});

describe('removing a phone from all your computers', () => {
  const H = 'hhhhhhhhhhhhhhhh';
  /** The phone pairs glasses on host, which adds a copy to other: there it has no maker. */
  const copied = async () => {
    const other = await computer('other', [phone, record('h', { kind: 'computer', computerId: H })]);
    const host = await computer('host', [phone], [other]);
    const [copy] = (await host.spread(await host.pair(bearer('phone-token')))).joined;
    expect(await other.works(copy.token)).toBe(true);
    return { other, copy };
  };

  it.each<[string, (other: Computer) => Promise<object | void>]>([
    ['on the computer where it is pressed', (other) => other.links.removePhoneEverywhere('phone')],
    ['on a computer another one asks to remove it by its id', (other) => other.links.removePhone(PHONE, 'h')],
  ])('removes its glasses everywhere, copies another computer added included: %s', async (_where, remove) => {
    const { other, copy } = await copied();
    await remove(other);
    expect(await other.works(copy.token)).toBe(false);
    expect(other.host.glasses.list()).toEqual([]);
    expect(other.revoked()).toEqual([PHONE]);
    expect(other.clients().map((client) => client.id)).toEqual(['h']);
  });

  it('leaves other phones\' glasses', async () => {
    const { other, copy } = await copied();
    const second = 'pane-native-phone-b';
    await other.links.addClient(record('second', { phoneId: second }));
    const mine = await other.pair(bearer('second-token'), 'relay', second);
    await other.links.removePhone(second, 'h');
    expect([await other.works(copy.token), await other.works(mine)]).toEqual([true, false]);
  });
});

describe('glasses added to your other computers', () => {
  it.each<[string, Record<string, string>, 'relay' | 'tailscale', string[]]>([
    ['a phone paired here itself', bearer('phone-token'), 'relay', ['other']],
    ['the owner\'s own Tailscale login', owner, 'tailscale', ['other']],
    ['a linked computer', bearer('y-token'), 'relay', []],
    ['a phone a linked computer handed its access', bearer('passed-on-token'), 'relay', []],
  ])('when paired by %s', async (_maker, from, via, names) => {
    const other = await computer('other');
    const host = await computer('host', [phone, linked, record('passed-on', { phoneId: 'p', grantedBy: Y })], [other]);
    const result = await host.spread(await host.pair(from, via, 'g'));
    expect(result.joined.map((each) => each.name)).toEqual(names);
    if (!names.length) {
      expect(result.code).toBe('ERR_GLASSES_VOUCH_NOT_PAIRED');
      expect(other.host.glasses.list()).toEqual([]);
    }
  });

  it('refused by the computer itself, and by its listener before the 5-minute wait starts', async () => {
    const other = await computer('other');
    const host = await computer('host', [linked], [other]);
    const glasses = await host.pair(bearer('y-token'));
    const [device] = host.host.glasses.list();
    await expect(host.registry.invokeRemote(GLASSES_COMMANDS.vouch, [{ deviceId: device.id }], { glasses: true })).rejects.toMatchObject({ code: 'ERR_GLASSES_VOUCH_NOT_PAIRED' });
    expect((await host.spread(glasses)).code).toBe('ERR_GLASSES_VOUCH_NOT_PAIRED');
    expect((await host.spread(glasses)).code).toBe('ERR_GLASSES_VOUCH_NOT_PAIRED');
    // A code nobody is named for: the store never takes it for the owner's.
    const nameless = await host.host.glasses.pair(host.host.glasses.createPairingSecret('G', 'q').secret);
    expect(host.host.glasses.mayJoinOthers(nameless?.device.id ?? '')).toBe(false);
  });

  it('stop there: a copy works, but asks no further computer, and outlives its maker here', async () => {
    const last = await computer('last');
    const other = await computer('other', [], [last]);
    const host = await computer('host', [phone], [other]);
    const [copy] = (await host.spread(await host.pair(bearer('phone-token')))).joined;
    expect(await other.works(copy.token)).toBe(true);
    expect((await other.spread(copy.token)).code).toBe('ERR_GLASSES_VOUCH_NOT_PAIRED');
    await host.links.dropClient('phone');
    expect(await other.works(copy.token)).toBe(true);
    expect(await other.host.glasses.revoke(other.host.glasses.list()[0].id)).toBe(true);
    expect(await other.works(copy.token)).toBe(false);
  });

  it('not for ones from before makers were saved, until they are paired again', async () => {
    const other = await computer('other');
    const host = await computer('host', [phone, record('old', { kind: 'glasses', phoneId: PHONE })], [other]);
    const old = `pgt_${'A'.repeat(43)}`;
    await host.store.updateConfigWith((current) => {
      const remote = current.remoteDaemon ?? createDefaultRemoteDaemonConfig();
      return { remoteDaemon: { ...remote, host: { ...remote.host, clients: remote.host.clients.map((client) => (client.id === 'old' ? { ...client, tokenHash: createHash('sha256').update(`pane-glasses-v1\0${old}`).digest('hex') } : client)) } } };
    });
    expect(await host.works(old)).toBe(true);
    expect((await host.spread(old)).joined).toEqual([]);
    expect((await host.spread(await host.pair(bearer('phone-token')))).joined.map((each) => each.name)).toEqual(['other']);
    expect(host.host.glasses.list()).toHaveLength(1);
  });
});
