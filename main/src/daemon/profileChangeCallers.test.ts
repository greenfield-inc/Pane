import http from 'http';
import type { IpcMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig, type RemoteDaemonClientRecord } from '../../../shared/types/remoteDaemon';
import type { RemoteComputer } from '../../../shared/types/remoteComputers';
import { boundary, decodeBoundary, type JsonObject, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import { registerAgentAccountHandlers } from '../ipc/agentAccounts';
import * as agentAccounts from '../services/agentAccounts';
import { registerOrchestrationSessionHandlers } from '../ipc/orchestrationSessions';
import type { AppServices } from '../ipc/types';
import { PaneCommandRegistry } from './commandRegistry';
import { GLASSES_TOKEN_PREFIX } from '../../../shared/types/glasses';
import type { AppConfig } from '../types/config';
import { registerComputerCommands } from './computerCommands';
import { GlassesAccess } from './glassesAccess';
import { PairingExchange } from './relay/pairingExchange';
import { ComputerLinking } from './relay/computerLinking';
import { registerRelayCommands } from './relay/relayCommands';
import { RelayLinks, type RelayLinksDeps } from './relay/relayLinks';
import { RelayPreviews } from './relay/relayPreviews';
import { hashDeviceToken, hashRemoteDaemonToken, newDeviceToken } from './auth';
import { PaneRemoteHttpApiServer } from './httpApiServer';

// T-220: which callers on another computer may switch and reload a Session's profile, through the real
// HTTP transport and handlers. Every caller but the owner's own computer is refused and changes nothing.

const OWNER = 'owner@example.com';
const TEAMMATE = 'teammate@example.com';
const MAC = 'macmacmacmacmac0';
const FINGERPRINT = 'f'.repeat(43);
const READ_TOKEN = newDeviceToken('read');
const GLASSES_TOKEN = `${GLASSES_TOKEN_PREFIX}test`;
const EVEN = 'https://even-app.example';

// No test here asks this computer's own tools, or makes a folder for them.
beforeEach(() => {
  vi.spyOn(agentAccounts, 'readAccountStatus').mockResolvedValue({ state: 'signed-in', plan: 'Max', login: { email: 'alex@kite.example' } });
  vi.spyOn(agentAccounts, 'prepareAccountFolder').mockImplementation(() => undefined);
});

const servers: PaneRemoteHttpApiServer[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await server.stop(); });

/** The other computer as this one saved it: linked over the relay, with whatever says whose it is. */
function saved(ownership: Pick<RemoteComputer, 'mine' | 'mineOverride' | 'mineRelay' | 'mineLink'>): RemoteComputer {
  const relay = { computerId: MAC, fingerprint: FINGERPRINT };
  return { id: 'other-mac', label: 'Other Mac', routes: [{ id: 'relay', kind: 'relay', source: 'link', baseUrl: 'https://mac.example', token: 'outbound', relay }], ...ownership };
}

const client = (id: string, token: string, extra: Partial<RemoteDaemonClientRecord> = {}): RemoteDaemonClientRecord =>
  ({ id, label: id, createdAt: '2026-12-12T00:00:00Z', tokenHash: hashRemoteDaemonToken(token), ...extra });

async function host(listener: 'workspace' | 'paired', computers: RemoteComputer[] = [], pairingRequired = true, links?: RemoteDaemonClientRecord[], tailnetRelayKey?: RelayLinksDeps['tailnetRelayKey']) {
  const switchProfile = vi.fn(async () => ({ switched: true }));
  const reloadProfile = vi.fn(async () => ({ reloaded: true }));
  const registry = new PaneCommandRegistry();
  registerOrchestrationSessionHandlers(
    // SAFETY: The handlers only call ipcMain.handle, and these tests go through the HTTP server.
    { handle: () => undefined } as IpcMain,
    // SAFETY: These channels read only orchestrationSessionManager.switchProfile and reloadProfile.
    { orchestrationSessionManager: { switchProfile, reloadProfile } } as AppServices,
    registry,
  );
  const remoteDaemon = createDefaultRemoteDaemonConfig();
  remoteDaemon.host.config = { ...remoteDaemon.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0, pairingRequired };
  remoteDaemon.host.clients = [
    ...(links ?? [client('linked', 'linked-token', { kind: 'computer', computerId: MAC })]),
    // Glasses tokens are hashed under their own label (`GlassesAccess`).
    client('glasses', `pane-glasses-v1\0${GLASSES_TOKEN}`, { kind: 'glasses' }),
    client('phone', 'phone-token', { phoneId: 'phone-1' }),
    client('code', 'code-token'),
    { ...client('viewer', ''), tokenHash: hashDeviceToken(READ_TOKEN, 'read'), access: 'read', kind: 'computer', computerId: MAC },
  ];
  remoteDaemon.client.computers = computers;
  let config: Pick<AppConfig, 'remoteDaemon' | 'agentAccounts' | 'agentAccountDefaults'> = { remoteDaemon, agentAccounts: { 'claude/work': { name: 'work', changedAt: 1 } } };
  const store = {
    getConfig: () => config,
    updateConfigWith: async (update: (current: AppConfig) => Partial<AppConfig>) => {
      // SAFETY: these commands and stores read and write only remoteDaemon.
      config = { ...config, ...update(config as AppConfig) };
      return config;
    },
    assertConfigRead: () => undefined,
  };
  registerAgentAccountHandlers(
    // SAFETY: The handlers only call ipcMain.handle, and these tests go through the HTTP server.
    { handle: () => undefined } as IpcMain,
    // SAFETY: The account commands tested here read only this much of the services.
    { configManager: { ...store, on: () => undefined } } as AppServices,
    registry,
  );
  registerComputerCommands(registry, store, { relay: () => undefined, tailnet: () => null });
  const glasses = new GlassesAccess(store, { env: { PANE_GLASSES_ORIGINS: EVEN }, log: () => undefined });
  const relayLinks = new RelayLinks({ config: store, self: () => undefined, call: async () => undefined, disconnect: () => undefined, connectedClientIds: () => new Set(), sharerConfirmed: () => undefined, tailnetRelayKey });
  const unused = () => { throw new Error('not used'); };
  registerRelayCommands(
    registry,
    { getStatus: unused, createPairingCode: unused, computerInfo: () => undefined, retryNow: unused },
    new RelayPreviews({ id: () => null, domain: () => null, isForwardedPort: () => false, clientActive: () => false }),
    relayLinks,
    new ComputerLinking({ links: relayLinks, self: () => undefined, routesReport: () => undefined, post: unused, call: unused }),
    store,
  );
  const server = new PaneRemoteHttpApiServer(registry, store, listener === 'workspace' ? {
    workspace: { listenPort: 0, pathSecret: 's', access: () => ({ ownerLogin: OWNER, visibility: 'tailnet', tailnetLogins: new Set([OWNER, TEAMMATE]), verifySecret: null }), glasses },
  } : { glasses });
  servers.push(server);
  await server.start();
  return { server, config: () => config, prefix: listener === 'workspace' ? '/s' : '', switchProfile, reloadProfile, relayLinks, registry };
}
type Host = Awaited<ReturnType<typeof host>>;

interface Caller { token?: string; login?: string; tab?: string; origin?: string }
const headersOf = ({ token, login, origin }: Caller) => ({
  ...(token && { Authorization: `Bearer ${token}` }),
  ...(login && { 'Tailscale-User-Login': login }),
  ...(origin && { Origin: origin }),
});

function post({ server, prefix }: Host, caller: Caller, channel: string, args: JsonValue[]): Promise<JsonValue> {
  const address = server.getAddress();
  if (!address) throw new Error('The server is not listening');
  return new Promise((resolve, reject) => {
    const request = http.request({ host: address.host, port: address.port, path: `${prefix}/invoke`, method: 'POST', headers: { 'Content-Type': 'application/json', ...headersOf(caller) } }, response => {
      let text = '';
      response.on('data', chunk => { text += String(chunk); });
      response.on('end', () => resolve(decodeBoundary(JSON.parse(text), boundary.json)));
    });
    request.once('error', reject);
    request.end(JSON.stringify({ channel, args, ...(caller.tab && { caller: { paneId: 'pane-1', panelId: caller.tab } }) }));
  });
}

/** The host's `ready` event for this caller. */
function readyFor({ server, prefix }: Host, caller: Caller): Promise<JsonObject> {
  const address = server.getAddress();
  if (!address) throw new Error('The server is not listening');
  return new Promise((resolve, reject) => {
    const request = http.request({ host: address.host, port: address.port, path: `${prefix}/events`, headers: headersOf(caller) }, response => {
      let text = '';
      response.on('data', chunk => {
        text += String(chunk);
        const ready = /event: ready\ndata: (.*)\n/.exec(text)?.[1];
        if (!ready) return;
        request.destroy();
        resolve(decodeBoundary(JSON.parse(ready), boundary.jsonObject));
      });
    });
    request.on('error', error => reject(error));
    request.end();
  });
}

/** What it says about profile changes. */
const told = async (on: Host, caller: Caller) => (await readyFor(on, caller)).profileChanges;

const selector = { sessionId: 's' };
const switchRequest = { ref: 'greenfield/reviewer', agent: 'codex', expect: { agent: 'claude', ref: 'pane/claude', effect: 'new-conversation' } };
const reloadRequest = { expect: { agent: 'claude', ref: 'pane/claude' } };
const change = async (on: Host, caller: Caller) => [
  await post(on, caller, 'orchestration-sessions:switch-profile', [selector, switchRequest]),
  await post(on, caller, 'orchestration-sessions:reload-profile', [selector, reloadRequest]),
];

const PROVED = saved({ mine: 'tailscale', mineRelay: { computerId: MAC, fingerprint: FINGERPRINT } });
const SWITCH_ON = saved({ mineOverride: true, mineLink: { clientId: 'linked', computerId: MAC } });
const SWITCH_OFF = saved({ mine: 'tailscale', mineRelay: { computerId: MAC, fingerprint: FINGERPRINT }, mineOverride: false });
const tailnetOnly = (ownership: Pick<RemoteComputer, 'mineOverride' | 'mineLink'>): RemoteComputer =>
  ({ id: 'tailnet-mac', label: 'Tailnet Mac', routes: [{ id: 'tailscale', kind: 'tailscale', source: 'found', baseUrl: 'https://mac.tail.example', token: '', tailnetMachine: 'mac', tailnetDomain: 'tail.example' }], ...ownership });
const computerLink = (id: string, extra: Partial<RemoteDaemonClientRecord> = {}) => client(id, 'linked-token', { kind: 'computer', computerId: MAC, ...extra });

describe('profile changes from another computer (T-220)', () => {
  const allowed: Array<[string, 'workspace' | 'paired', RemoteComputer[], Caller]> = [
    ['the owner\'s Tailscale login', 'workspace', [], { login: OWNER }],
    ['a linked computer the owner marked as theirs', 'paired', [SWITCH_ON], { token: 'linked-token' }],
    ['a linked computer signed in to Tailscale as the owner', 'workspace', [saved({})], { token: 'linked-token', login: OWNER }],
    ['a marked computer on the owner\'s login while another is turned off', 'workspace', [SWITCH_ON, { ...tailnetOnly({ mineOverride: false }) }], { token: 'linked-token', login: OWNER }],
  ];
  it.each(allowed)('runs them for %s, with what the person saw', async (_who, listener, computers, caller) => {
    const on = await host(listener, computers);
    expect(await change(on, caller)).toEqual([
      { ok: true, result: { success: true, data: { switched: true } } },
      { ok: true, result: { success: true, data: { reloaded: true } } },
    ]);
    expect(on.switchProfile).toHaveBeenCalledWith(selector, switchRequest);
    expect(on.reloadProfile).toHaveBeenCalledWith(selector, 'user', reloadRequest.expect);
    expect(await told(on, caller)).toBe(true);
  });

  const refused: Array<[string, 'workspace' | 'paired', RemoteComputer[], Caller]> = [
    ['a teammate on the tailnet', 'workspace', [SWITCH_ON], { login: TEAMMATE }],
    ['a paired phone', 'paired', [SWITCH_ON], { token: 'phone-token' }],
    ['a paired phone signed in to Tailscale as the owner', 'workspace', [SWITCH_ON], { token: 'phone-token', login: OWNER }],
    ['a connection code', 'paired', [SWITCH_ON], { token: 'code-token' }],
    ['a linked computer nothing says is the owner\'s', 'paired', [saved({})], { token: 'linked-token' }],
    ['a linked computer a teammate is signed in on', 'workspace', [saved({})], { token: 'linked-token', login: TEAMMATE }],
    ['a linked computer the owner turned off', 'paired', [SWITCH_OFF], { token: 'linked-token' }],
    ['a turned-off computer with its token and the owner\'s login', 'workspace', [SWITCH_OFF], { token: 'linked-token', login: OWNER }],
    ['a turned-off computer with only the owner\'s login', 'workspace', [SWITCH_OFF], { login: OWNER }],
    ['the owner\'s login while a computer with no link is turned off', 'workspace', [tailnetOnly({ mineOverride: false })], { login: OWNER }],
    ['an unmarked linked computer on the owner\'s login while another is turned off', 'workspace', [saved({}), tailnetOnly({ mineOverride: false })], { token: 'linked-token', login: OWNER }],
    ['a linked computer with the owner\'s login and no saved route', 'workspace', [tailnetOnly({})], { token: 'linked-token', login: OWNER }],
    ['a linked computer with only a Tailscale mark', 'paired', [PROVED], { token: 'linked-token' }],
    ['a linked computer marked before marks named a link', 'paired', [saved({ mineOverride: true })], { token: 'linked-token' }],
    ['a linked computer whose mark names another relay id', 'paired', [saved({ mineOverride: true, mineLink: { clientId: 'linked', computerId: 'anotheranother00' } })], { token: 'linked-token' }],
    ['a marked computer this one only watches', 'paired', [{ ...SWITCH_ON, routes: [...SWITCH_ON.routes, { id: 'read', kind: 'public', source: 'manual', baseUrl: 'https://read.example', token: newDeviceToken('read') }] }], { token: 'linked-token' }],
    ['a linked computer not saved here', 'paired', [], { token: 'linked-token' }],
    ['a linked computer that writes the owner\'s Tailscale login itself', 'paired', [saved({})], { token: 'linked-token', login: OWNER }],
    ['a page on this computer let in without pairing', 'paired', [SWITCH_ON], {}],
  ];
  it.each(refused)('refuses %s, and changes nothing', async (who, listener, computers, caller) => {
    const on = await host(listener, computers, !who.includes('without pairing'));
    const answers = await change(on, caller);
    expect(answers).toEqual([
      { ok: true, result: { success: false, error: expect.stringContaining('The Session was not switched.') } },
      { ok: true, result: { success: false, error: expect.stringContaining('Nothing was reloaded.') } },
    ]);
    expect(on.switchProfile).not.toHaveBeenCalled();
    expect(on.reloadProfile).not.toHaveBeenCalled();
    expect(await told(on, caller)).toBe(false);
  });

  const OWN_REFUSED = { ok: false, error: { code: 'ERR_ACCOUNTS_OWN_COMPUTER_REQUIRED' } };
  /** Every `accounts:own:` command, each with a request it would run. */
  const OWN_COMMANDS: Array<[string, JsonValue[]]> = [
    ['list', []], ['status', [{ id: 'claude/work' }]], ['add', [{ vendor: 'claude', name: 'side' }]], ['rename', [{ id: 'claude/work', name: 'job' }]],
    ['remove', [{ id: 'claude/work' }]], ['set-default', [{ id: 'claude/work' }]], ['left-behind', [{ id: 'claude/work' }]],
    ['sign-in-start', [{ id: 'claude/work', elsewhere: true }]], ['sign-in-read', [{ run: 'r', from: 0 }]], ['sign-in-type', ['r', 'made-up-code']], ['sign-in-stop', [{ run: 'r' }]],
  ];

  it.each(allowed)('shows and changes accounts for %s, with who each is signed in as', async (_who, listener, computers, caller) => {
    const on = await host(listener, computers);
    expect(await post(on, caller, 'accounts:own:status', [{ id: 'claude/work' }])).toMatchObject({ result: { success: true, data: { login: { email: 'alex@kite.example' } } } });
    expect(await post(on, caller, 'accounts:own:set-default', [{ id: 'claude/work' }])).toMatchObject({ result: { success: true } });
    expect(on.config().agentAccountDefaults).toEqual({ claude: 'claude/work' });
    // An account just added on another of the owner's computers arrives under its own id.
    expect(await post(on, caller, 'accounts:own:add', [{ vendor: 'codex', name: 'team', id: 'codex/team-2' }])).toMatchObject({ result: { success: true, data: { id: 'codex/team-2' } } });
    expect(on.config().agentAccounts?.['codex/team-2']?.name).toBe('team');
  });

  it.each(refused)('refuses every account command of Settings › Accounts to %s, and tells it no email', async (who, listener, computers, caller) => {
    const on = await host(listener, computers, !who.includes('without pairing'));
    const accounts = () => ({ names: on.config().agentAccounts, defaults: on.config().agentAccountDefaults });
    const before = accounts();
    for (const [command, args] of OWN_COMMANDS) expect(await post(on, caller, `accounts:own:${command}`, args), command).toMatchObject(OWN_REFUSED);
    // What it could already ask answers as before, without the email.
    expect(JSON.stringify(await post(on, caller, 'accounts:status', [{ id: 'claude/work' }]))).not.toContain('kite.example');
    expect(accounts()).toEqual(before);
    // Nor can it choose the id of an account it adds.
    await post(on, caller, 'accounts:add', [{ vendor: 'codex', name: 'team', id: 'codex/chosen' }]);
    expect(on.config().agentAccounts).not.toHaveProperty('codex/chosen');
  });

  it('refuses every account command to a Read only device, even a computer marked as the owner\'s', async () => {
    const on = await host('paired', [SWITCH_ON]);
    for (const [command, args] of OWN_COMMANDS) expect(await post(on, { token: READ_TOKEN }, `accounts:own:${command}`, args), command).toMatchObject({ ok: false });
  });

  // The refusal says which rule it was, and never names the computer that is turned off.
  const loginOff: Array<[string, boolean, 'workspace' | 'paired', RemoteComputer[], Caller]> = [
    ['the owner\'s login alone', true, 'workspace', [tailnetOnly({ mineOverride: false })], { login: OWNER }],
    ['an unmarked linked computer on the owner\'s login', true, 'workspace', [saved({}), tailnetOnly({ mineOverride: false })], { token: 'linked-token', login: OWNER }],
    ['a linked computer with no login', false, 'paired', [saved({}), tailnetOnly({ mineOverride: false })], { token: 'linked-token' }],
    ['a teammate', false, 'workspace', [tailnetOnly({ mineOverride: false })], { login: TEAMMATE }],
    ['a paired phone on the owner\'s login', false, 'workspace', [tailnetOnly({ mineOverride: false })], { token: 'phone-token', login: OWNER }],
  ];
  it.each(loginOff)('tells %s whether a computer that is turned off is why (%s)', async (_who, isWhy, listener, computers, caller) => {
    const on = await host(listener, computers);
    for (const answer of await change(on, caller)) {
      const text = JSON.stringify(answer);
      expect(text.includes('a Tailscale login alone can\'t change its profile')).toBe(isWhy);
      expect(text).toContain('choose This is my computer');
      expect(text).not.toContain('Tailnet Mac');
    }
    const ready = await readyFor(on, caller);
    expect(ready.profileChanges).toBe(false);
    expect(ready.profileChangesLoginOff).toBe(isWhy ? true : undefined);
    expect(JSON.stringify(ready)).not.toContain('Tailnet Mac');
  });

  it.each([
    ['the owner\'s login', 'workspace', { login: OWNER }],
    ['a marked computer\'s token', 'paired', { token: 'linked-token' }],
    ['a marked computer\'s token with the owner\'s login', 'workspace', { token: 'linked-token', login: OWNER }],
  ] satisfies Array<[string, 'workspace' | 'paired', Caller]>)('lets no remote caller set or clear "This is my computer": %s', async (_who, listener, caller) => {
    const on = await host(listener, [SWITCH_ON]);
    const before = await on.registry.invoke('computers:list');
    for (const mine of [true, false, null]) {
      expect(await post(on, caller, 'computers:set-mine', [{ computerId: 'other-mac', mine }])).toMatchObject({ ok: false, error: { code: 'ERR_COMPUTERS_LOCAL_ONLY' } });
    }
    expect(await on.registry.invoke('computers:list')).toEqual(before);
  });

  const refusedAnswer = { ok: true, result: { success: false } };

  it.each([['the owner\'s mark', SWITCH_ON], ['a Tailscale mark', PROVED]])('refuses a link another device made for a computer with %s', async (_mark, computer) => {
    // Another record than the marked one, and one the mark can't be set on either.
    const on = await host('paired', [computer], true, [computerLink('made-for-it', { mintedBy: 'phone' })]);
    for (const answer of await change(on, { token: 'linked-token' })) expect(answer).toMatchObject(refusedAnswer);
    await on.registry.invoke('computers:set-mine', [{ computerId: 'other-mac', mine: true }]);
    for (const answer of await change(on, { token: 'linked-token' })) expect(answer).toMatchObject(refusedAnswer);
    expect(on.switchProfile).not.toHaveBeenCalled();
    expect(on.reloadProfile).not.toHaveBeenCalled();
  });

  it.each([['the owner\'s mark', SWITCH_ON], ['a Tailscale mark', PROVED]])('refuses a redeemed code that replaced the link of a computer with %s, until the owner marks it again', async (_mark, computer) => {
    const on = await host('paired', [computer]);
    const exchange = new PairingExchange({ addClient: record => on.relayLinks.addClient(record) });
    const redeemed = await exchange.exchange({ secret: exchange.createSecret().secret, label: 'Other Mac', computerId: MAC, source: 'test' });
    if (!redeemed.ok) throw new Error(redeemed.message);
    for (const answer of await change(on, { token: redeemed.token })) expect(answer).toMatchObject(refusedAnswer);
    expect(on.switchProfile).not.toHaveBeenCalled();
    expect(on.reloadProfile).not.toHaveBeenCalled();
    expect(await told(on, { token: redeemed.token })).toBe(false);

    await on.registry.invoke('computers:set-mine', [{ computerId: 'other-mac', mine: true }]);
    for (const answer of await change(on, { token: redeemed.token })) expect(answer).toMatchObject({ result: { success: true } });
  });

  it.each([['holds its key', true], ['does not answer', false]])('refuses a link from a computer marked before it had one, when the machine at its Tailscale name %s', async (_answer, confirms) => {
    const on = await host('paired', [{ ...tailnetOnly({}), machineId: 'install-1' }], true, undefined, async () => (confirms ? { computerId: MAC, fingerprint: FINGERPRINT } : undefined));
    await on.registry.invoke('computers:set-mine', [{ computerId: 'tailnet-mac', mine: true }]);
    await on.relayLinks.saveComputer({ computer: { id: MAC, name: 'Other Mac', domain: 'relay.example', address: `https://${MAC}.relay.example`, local: [], fingerprint: FINGERPRINT }, token: 'outbound', routes: { machineId: 'install-1', name: 'Other Mac' } });
    // The install id is only stated: the link joins the marked entry when Tailscale confirms it, and gets its own when not.
    expect(await on.registry.invoke('computers:list')).toMatchObject(confirms
      ? [{ id: 'tailnet-mac', mineOverride: true, routes: [{ kind: 'tailscale' }, { relay: { computerId: MAC } }] }]
      : [{ id: 'tailnet-mac', mineOverride: true, routes: [{ kind: 'tailscale' }] }, { label: 'Other Mac', routes: [{ relay: { computerId: MAC } }] }]);
    for (const answer of await change(on, { token: 'linked-token' })) expect(answer).toMatchObject(refusedAnswer);
    expect(on.switchProfile).not.toHaveBeenCalled();
  });

  it('stops answering a computer at once when the owner turns it off, with its token or the login', async () => {
    const on = await host('workspace', [SWITCH_ON]);
    expect((await change(on, { token: 'linked-token' }))[0]).toMatchObject({ result: { success: true } });
    await on.registry.invoke('computers:set-mine', [{ computerId: 'other-mac', mine: false }]);
    on.switchProfile.mockClear(); on.reloadProfile.mockClear();
    for (const caller of [{ token: 'linked-token' }, { token: 'linked-token', login: OWNER }, { login: OWNER }]) {
      for (const answer of await change(on, caller)) expect(answer).toMatchObject(refusedAnswer);
    }
    expect(on.switchProfile).not.toHaveBeenCalled();
    expect(on.reloadProfile).not.toHaveBeenCalled();
  });

  const removals: Array<[string, string, string, JsonObject, Partial<RemoteDaemonClientRecord>]> = [
    ['itself', 'linked-token', 'relay:client:forget-computer', { computerId: MAC }, {}],
    ['the phone that linked it', 'linked-token', 'relay:client:remove-phone', { phoneId: 'phone-1' }, { mintedBy: 'phone' }],
    ['it, asked by another computer', 'third-token', 'relay:client:forget-computer', { computerId: MAC }, {}],
  ];
  it.each(removals)('keeps refusing the login after a computer turned off removes %s', async (_what, token, channel, request, record) => {
    const on = await host('workspace', [saved({ mineOverride: false })], true, [
      client('linked', 'linked-token', { kind: 'computer', computerId: MAC, ...record }),
      client('third', 'third-token', { kind: 'computer', computerId: 'thirdthirdthird0' }),
    ]);
    expect(await told(on, { login: OWNER })).toBe(false);
    expect(await post(on, { token }, channel, [request])).toMatchObject({ ok: true });
    expect(await told(on, { login: OWNER })).toBe(false);
    expect(await on.registry.invoke('computers:list')).toMatchObject([{ id: 'other-mac', mineOverride: false, routes: [] }]);
    for (const caller of [{ login: OWNER }, { token: 'linked-token' }, { token: 'linked-token', login: OWNER }]) {
      for (const answer of await change(on, caller)) expect(answer).not.toMatchObject({ result: { success: true } });
    }
    expect(on.switchProfile).not.toHaveBeenCalled();
    expect(on.reloadProfile).not.toHaveBeenCalled();
  });

  const pages: Array<[string, 'workspace' | 'paired', Caller, string]> = [
    ['paired glasses', 'paired', { token: GLASSES_TOKEN, origin: EVEN }, 'ERR_GLASSES_CHANNEL_REFUSED'],
    ['glasses on the workspace listener', 'workspace', { token: GLASSES_TOKEN, origin: EVEN, login: OWNER }, 'ERR_GLASSES_CHANNEL_REFUSED'],
    ['a browser on the workspace listener, on the owner\'s login', 'workspace', { login: OWNER, origin: 'https://page.example' }, 'ERR_WORKSPACE_BROWSER_REFUSED'],
  ];
  it.each(pages)('refuses %s before the command runs', async (_who, listener, caller, code) => {
    const on = await host(listener, [SWITCH_ON]);
    for (const answer of await change(on, caller)) expect(answer).toMatchObject({ ok: false, error: { code } });
    expect(on.switchProfile).not.toHaveBeenCalled();
    expect(on.reloadProfile).not.toHaveBeenCalled();
  });

  it('refuses a Read only device before the command runs, even a computer marked as the owner\'s', async () => {
    const on = await host('paired', [SWITCH_ON]);
    for (const answer of await change(on, { token: READ_TOKEN })) expect(answer).toMatchObject({ ok: false, error: { code: 'ERR_READ_ONLY_ACCESS' } });
    expect(on.switchProfile).not.toHaveBeenCalled();
    expect(on.reloadProfile).not.toHaveBeenCalled();
    expect(await told(on, { token: READ_TOKEN })).toBe(false);
  });

  it('refuses an agent\'s tab on the owner\'s own computer', async () => {
    const on = await host('workspace');
    for (const answer of await change(on, { login: OWNER, tab: 'panel-1' })) expect(answer).toMatchObject({ result: { success: false } });
    expect(on.switchProfile).not.toHaveBeenCalled();
    expect(on.reloadProfile).not.toHaveBeenCalled();
  });

  it('refuses a request that doesn\'t say what the person saw, from the owner too', async () => {
    const on = await host('workspace');
    const ask = (channel: string, args: JsonValue[]) => post(on, { login: OWNER }, channel, args);
    expect(await ask('orchestration-sessions:switch-profile', [selector, { ref: 'greenfield/reviewer' }])).toMatchObject({ result: { success: false } });
    expect(await ask('orchestration-sessions:reload-profile', [selector])).toMatchObject({ result: { success: false, error: expect.stringContaining('Nothing was reloaded.') } });
    expect(on.switchProfile).not.toHaveBeenCalled();
    expect(on.reloadProfile).not.toHaveBeenCalled();
  });
});
