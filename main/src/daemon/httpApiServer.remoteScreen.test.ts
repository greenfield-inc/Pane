import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig, type RemoteDaemonConfig, type RemoteInvokeRequest } from '../../../shared/types/remoteDaemon';
import type { ComputerScreenEvent } from '../../../shared/types/computerScreen';
import type { RemoteComputer } from '../../../shared/types/remoteComputers';
import { FROM_COMPUTER, REMOTE_SCREEN_COMMANDS } from '../../../shared/types/remoteScreen';
import { ComputerScreens } from '../services/computerScreens';
import { RemoteScreenHost, setRemoteScreenHost, type ScreenHelperEvents, type ScreenPlatform } from '../services/remoteScreen/remoteScreenHost';
import type { HelperCommand } from '../services/remoteScreen/screenInput';
import { hashDeviceToken, hashRemoteDaemonToken } from './auth';
import { RemotePaneClient } from './client/remotePaneClient';
import { PaneCommandRegistry } from './commandRegistry';
import { PaneRemoteHttpApiServer, type WorkspaceAccessPolicy } from './httpApiServer';

const servers: PaneRemoteHttpApiServer[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  setRemoteScreenHost(null);
  for (const socket of sockets.splice(0)) if (socket.readyState === WebSocket.OPEN) socket.terminate();
  for (const server of servers.splice(0)) await server.stop();
});

const platform: ScreenPlatform = {
  supported: () => true,
  permissions: async () => ({ screenRecording: true, accessibility: true }),
  turnOn: () => undefined,
  away: () => false,
  startHelper: () => ({ send: () => undefined, stop: () => undefined }),
};

const BOTH = { phone: true, computer: true };
const LAPTOP = 'abcdefghijklmnop';
/** travel-laptop as this computer saved it, with whatever says whose it is. */
const saved = (ownership: Pick<RemoteComputer, 'mine' | 'mineOverride' | 'mineRelay' | 'mineLink'>): RemoteComputer => ({
  id: 'laptop', label: 'travel-laptop', ...ownership,
  routes: [{ id: 'relay', kind: 'relay', source: 'link', baseUrl: 'https://laptop.example', token: 'outbound', relay: { computerId: LAPTOP, fingerprint: 'f'.repeat(43) } }],
});
const MARKED = saved({ mineOverride: true, mineRelay: LAPTOP, mineLink: { clientId: 'laptop', computerId: LAPTOP } });

async function start(withHost = true, screenPlatform: ScreenPlatform = platform, computers: RemoteComputer[] = []) {
  const host = withHost ? new RemoteScreenHost(screenPlatform, { setup: vi.fn(), viewing: vi.fn(), hide: vi.fn() }, Date.now, BOTH) : null;
  setRemoteScreenHost(host);
  let config: RemoteDaemonConfig = createDefaultRemoteDaemonConfig();
  config.host.config = { ...config.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
  config.host.clients = [
    { id: 'phone', label: 'iPhone Duo', createdAt: '2026-12-01T00:00:00.000Z', tokenHash: hashRemoteDaemonToken('phone-token') },
    { id: 'watcher', label: 'Pocket phone', createdAt: '2026-12-01T00:00:00.000Z', tokenHash: hashDeviceToken('pane_read_phone', 'read'), access: 'read' },
    { id: 'laptop', label: 'travel-laptop', createdAt: '2026-12-01T00:00:00.000Z', tokenHash: hashRemoteDaemonToken('link-token'), kind: 'computer', computerId: LAPTOP },
    { id: 'laptop-viewer', label: 'travel-laptop', createdAt: '2026-12-01T00:00:00.000Z', tokenHash: hashDeviceToken('pane_read_laptop', 'read'), access: 'read', kind: 'computer', computerId: LAPTOP },
    // A link made with a connection code: its entry names no kind of device.
    { id: 'coded', label: 'garage-mini', createdAt: '2026-12-01T00:00:00.000Z', tokenHash: hashRemoteDaemonToken('coded-token') },
    { id: 'glasses', label: 'Glasses', createdAt: '2026-12-01T00:00:00.000Z', tokenHash: hashRemoteDaemonToken('glasses-token'), kind: 'glasses' },
  ];
  config.client.computers = computers;
  const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), { getConfig: () => ({ remoteDaemon: config }) }, { heartbeatIntervalMs: 50 });
  servers.push(server);
  await server.start();
  const port = server.getAddress()?.port;
  const open = async (token: string, request: Partial<RemoteInvokeRequest> = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/invoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: REMOTE_SCREEN_COMMANDS.open, args: [], ...request }),
    });
    // SAFETY: the invoke route always answers with this envelope.
    return { statusCode: response.status, body: await response.json() as { ok: boolean; result?: { ok: boolean; ticket?: string; usedBy?: string }; error?: { code: string } } };
  };
  const connect = (ticket: string) => new Promise<{ socket: WebSocket } | { refused: number }>((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/screen?ticket=${ticket}`);
    sockets.push(socket);
    socket.once('open', () => resolve({ socket }));
    socket.once('unexpected-response', (_request, response) => resolve({ refused: response.statusCode ?? 0 }));
  });
  const remove = (id: string) => { config = { ...config, host: { ...config.host, clients: config.host.clients.filter(client => client.id !== id) } }; };
  /** The person changes which computers are theirs, in Settings. */
  const mark = (computers: RemoteComputer[]) => {
    config = { ...config, client: { ...config.client, computers } };
    host?.settingsChanged(BOTH);
  };
  return { open, connect, remove, mark, host, baseUrl: `http://127.0.0.1:${port}` };
}

describe('a phone opening this computer’s screen', () => {
  it('gives a phone with full access a ticket that opens one stream, once', async () => {
    const { open, connect } = await start();
    const answer = await open('phone-token');
    expect(answer).toMatchObject({ statusCode: 200, body: { ok: true, result: { ok: true, permissions: { screenRecording: true, accessibility: true } } } });
    const ticket = answer.body.result?.ticket ?? '';
    expect(ticket).toMatch(/^[0-9a-f]{32}$/);
    expect(await connect(ticket)).toHaveProperty('socket');
    expect(await connect(ticket)).toEqual({ refused: 403 });
    expect(await connect('0'.repeat(32))).toEqual({ refused: 403 });
  });

  it.each([
    ['a phone paired Read only', 'pane_read_phone', 409, 'ERR_READ_ONLY_ACCESS'],
    ['a linked computer nobody marked as theirs', 'link-token', 409, 'ERR_REMOTE_SCREEN_NOT_YOURS'],
    ['glasses', 'glasses-token', 403, 'ERR_REMOTE_DAEMON_AUTH_INVALID'],
    ['a token this computer never gave out', 'made-up', 403, 'ERR_REMOTE_DAEMON_AUTH_INVALID'],
  ])('refuses %s', async (_who, token, statusCode, code) => {
    const { open } = await start();
    expect(await open(token)).toMatchObject({ statusCode, body: { ok: false, error: { code } } });
  });

  it('closes the screen within a heartbeat once the phone is removed', async () => {
    const { open, connect, remove } = await start();
    const ticket = (await open('phone-token')).body.result?.ticket ?? '';
    const opened = await connect(ticket);
    if (!('socket' in opened)) throw new Error('expected the stream to open');
    const closed = new Promise(resolve => opened.socket.once('close', resolve));
    remove('phone');
    await expect(Promise.race([closed.then(() => 'closed'), new Promise(resolve => setTimeout(() => resolve('still open'), 1_000))])).resolves.toBe('closed');
  });

  it('refuses while the setting is off, without asking the Mac anything or starting the helper', async () => {
    const permissions = vi.fn(platform.permissions);
    const startHelper = vi.fn(platform.startHelper);
    const { open, host } = await start(true, { ...platform, permissions, startHelper });
    host?.settingsChanged({ phone: false, computer: false });
    expect(await open('phone-token')).toMatchObject({ statusCode: 409, body: { ok: false, error: { code: 'ERR_REMOTE_SCREEN_OFF' } } });
    expect(permissions).not.toHaveBeenCalled();
    expect(startHelper).not.toHaveBeenCalled();
  });

  it('refuses a ticket given before the setting was turned off', async () => {
    const { open, connect, host } = await start();
    const ticket = (await open('phone-token')).body.result?.ticket ?? '';
    host?.settingsChanged({ phone: false, computer: false });
    expect(await connect(ticket)).toEqual({ refused: 403 });
  });

  it('says so on a computer that can’t show its screen', async () => {
    const { open } = await start(false);
    expect(await open('phone-token')).toMatchObject({ statusCode: 200, body: { ok: true, result: { ok: false, reason: 'unsupported' } } });
  });
});

describe('a linked computer opening this computer’s screen', () => {
  it('gives the person’s own computer with full access a ticket that opens one stream', async () => {
    const { open, connect, remove } = await start(true, platform, [MARKED]);
    const answer = await open('link-token');
    expect(answer).toMatchObject({ statusCode: 200, body: { ok: true, result: { ok: true } } });
    const opened = await connect(answer.body.result?.ticket ?? '');
    if (!('socket' in opened)) throw new Error('expected the stream to open');
    // Unlinked, it loses the screen within a heartbeat, as a phone does.
    const closed = new Promise(resolve => opened.socket.once('close', resolve));
    remove('laptop');
    await expect(Promise.race([closed.then(() => 'closed'), new Promise(resolve => setTimeout(() => resolve('still open'), 1_000))])).resolves.toBe('closed');
  });

  it.each([
    ['view-only, even when it is the person’s', 'pane_read_laptop', [MARKED], 'ERR_READ_ONLY_ACCESS'],
    ['not saved here', 'link-token', [], 'ERR_REMOTE_SCREEN_NOT_YOURS'],
    ['saved but not marked as the person’s', 'link-token', [saved({})], 'ERR_REMOTE_SCREEN_NOT_YOURS'],
    ['the person’s by its Tailscale login only, which its token doesn’t prove', 'link-token', [saved({ mine: true })], 'ERR_REMOTE_SCREEN_NOT_YOURS'],
    ['marked, but on another link', 'link-token', [saved({ mineOverride: true, mineRelay: LAPTOP, mineLink: { clientId: 'older', computerId: LAPTOP } })], 'ERR_REMOTE_SCREEN_NOT_YOURS'],
    ['turned off as the person’s', 'link-token', [saved({ mineOverride: false })], 'ERR_REMOTE_SCREEN_NOT_YOURS'],
  ])('refuses one that is %s', async (_who, token, computers, code) => {
    const { open } = await start(true, platform, computers);
    expect(await open(token)).toMatchObject({ statusCode: 409, body: { ok: false, error: { code } } });
    expect(await open(token, { channel: REMOTE_SCREEN_COMMANDS.check })).toMatchObject({ statusCode: 409, body: { ok: false, error: { code } } });
  });

  it('opens only for marked computers, over any kind of link', async () => {
    const { open } = await start(true, platform, [MARKED]);
    for (const channel of [REMOTE_SCREEN_COMMANDS.open, REMOTE_SCREEN_COMMANDS.check]) {
      expect(await open('coded-token', { channel, args: [FROM_COMPUTER] })).toMatchObject({ statusCode: 409, body: { ok: false, error: { code: 'ERR_REMOTE_SCREEN_NOT_YOURS' } } });
      expect(await open('link-token', { channel, args: [FROM_COMPUTER] })).toMatchObject({ statusCode: 200, body: { ok: true, result: { ok: true } } });
    }
  });

  it('follows the mark: a screen in use ends at once and an unused ticket opens nothing', async () => {
    const { open, connect, mark } = await start(true, platform, [MARKED]);
    const unused = (await open('link-token')).body.result?.ticket ?? '';
    const opened = await connect((await open('link-token')).body.result?.ticket ?? '');
    if (!('socket' in opened)) throw new Error('expected the stream to open');
    const lines: string[] = [];
    opened.socket.on('message', data => lines.push(String(data)));
    const closed = new Promise(resolve => opened.socket.once('close', resolve));
    mark([saved({ mineOverride: false })]);
    await closed;
    expect(lines.at(-1)).toContain('"reason":"stopped"');
    expect(await connect(unused)).toEqual({ refused: 403 });
    expect(await open('link-token')).toMatchObject({ statusCode: 409, body: { error: { code: 'ERR_REMOTE_SCREEN_NOT_YOURS' } } });
  });

  it.each([
    { on: { phone: true, computer: false }, phone: 200, computer: 409 },
    { on: { phone: false, computer: true }, phone: 409, computer: 200 },
  ])('has its own switch beside the phone’s ($on)', async ({ on, phone, computer }) => {
    const { open, host } = await start(true, platform, [MARKED]);
    host?.settingsChanged(on);
    expect((await open('phone-token')).statusCode).toBe(phone);
    expect((await open('link-token')).statusCode).toBe(computer);
  });

  it('counts a linked computer on the person’s own Tailscale login as theirs, and no other login’s', async () => {
    setRemoteScreenHost(new RemoteScreenHost(platform, { setup: vi.fn(), viewing: vi.fn(), hide: vi.fn() }, Date.now, BOTH));
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'laptop', label: 'travel-laptop', createdAt: '2026-12-01T00:00:00.000Z', tokenHash: hashRemoteDaemonToken('link-token'), kind: 'computer', computerId: LAPTOP }];
    config.client.computers = [saved({})];
    const tailnet: WorkspaceAccessPolicy = { ownerLogin: 'owner@example.com', visibility: 'tailnet', tailnetLogins: new Set(['owner@example.com', 'teammate@example.com']), verifySecret: null };
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), { getConfig: () => ({ remoteDaemon: config }) }, { workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => tailnet } });
    servers.push(server);
    await server.start();
    const ask = async (login: string) => (await fetch(`http://127.0.0.1:${server.getAddress()?.port}/serve-secret/invoke`, {
      method: 'POST',
      headers: { 'Tailscale-User-Login': login, Authorization: 'Bearer link-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: REMOTE_SCREEN_COMMANDS.open, args: [FROM_COMPUTER] }),
    })).status;
    expect(await ask('owner@example.com')).toBe(200);
    expect(await ask('teammate@example.com')).toBe(409);
    config.client.computers = [saved({ mineOverride: false })];
    expect(await ask('owner@example.com')).toBe(409);
  });

  it('refuses an agent’s call through the person’s own computer', async () => {
    const { open } = await start(true, platform, [MARKED]);
    expect(await open('link-token', { caller: { paneId: 'pane', panelId: 'panel' } })).toMatchObject({ statusCode: 409, body: { ok: false, error: { code: 'ERR_REMOTE_SCREEN_AGENT' } } });
  });

  it('refuses the person’s own computer while the setting is off', async () => {
    const { open, host } = await start(true, platform, [MARKED]);
    host?.settingsChanged({ phone: false, computer: false });
    expect(await open('link-token')).toMatchObject({ statusCode: 409, body: { ok: false, error: { code: 'ERR_REMOTE_SCREEN_OFF' } } });
  });

  it('says whether it is set up without giving a ticket, and who has the screen now', async () => {
    const { open, connect } = await start(true, platform, [MARKED]);
    const checked = await open('link-token', { channel: REMOTE_SCREEN_COMMANDS.check });
    expect(checked.body.result).toEqual({ ok: true, permissions: { screenRecording: true, accessibility: true } });
    await connect((await open('phone-token')).body.result?.ticket ?? '');
    expect((await open('link-token')).body.result?.usedBy).toBe('iPhone Duo');
    // A device isn't in its own way when it opens again after a dropped connection.
    expect((await open('phone-token')).body.result?.usedBy).toBeUndefined();
  });
});

describe('callers without a phone token', () => {
  const ask = (url: string, headers: Record<string, string>) => fetch(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: REMOTE_SCREEN_COMMANDS.open, args: [] }),
  }).then(async response => ({ statusCode: response.status, body: await response.json() }));

  it.each(['owner@example.com', 'teammate@example.com'])('refuses %s on the Tailscale workspace listener', async (login) => {
    setRemoteScreenHost(new RemoteScreenHost(platform, { setup: vi.fn(), viewing: vi.fn(), hide: vi.fn() }, Date.now, BOTH));
    const tailnet: WorkspaceAccessPolicy = { ownerLogin: 'owner@example.com', visibility: 'tailnet', tailnetLogins: new Set(['owner@example.com', 'teammate@example.com']), verifySecret: null };
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), { getConfig: () => ({}) }, {
      workspace: { listenPort: 0, pathSecret: 'serve-secret', access: () => tailnet },
    });
    servers.push(server);
    await server.start();
    const answer = await ask(`http://127.0.0.1:${server.getAddress()?.port}/serve-secret/invoke`, { 'Tailscale-User-Login': login });
    expect(answer).toMatchObject({ statusCode: 409, body: { ok: false, error: { code: 'ERR_REMOTE_SCREEN_PHONES_ONLY' } } });
  });

  it('refuses a local caller when pairing is off', async () => {
    setRemoteScreenHost(new RemoteScreenHost(platform, { setup: vi.fn(), viewing: vi.fn(), hide: vi.fn() }, Date.now, BOTH));
    const config = createDefaultRemoteDaemonConfig();
    config.host.config = { ...config.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0, pairingRequired: false };
    const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), { getConfig: () => ({ remoteDaemon: config }) });
    servers.push(server);
    await server.start();
    const answer = await ask(`http://127.0.0.1:${server.getAddress()?.port}/invoke`, {});
    expect(answer).toMatchObject({ statusCode: 409, body: { ok: false, error: { code: 'ERR_REMOTE_SCREEN_PHONES_ONLY' } } });
  });
});

describe('Pane on the person’s own linked computer, against a real host', () => {
  it('opens, shows a picture, sends the keyboard and copies text, and hears why it was refused', async () => {
    const commands: HelperCommand[] = [];
    let helper: ScreenHelperEvents | undefined;
    const { baseUrl, host } = await start(true, {
      ...platform,
      startHelper: (events) => { helper = events; return { send: command => commands.push(command), stop: () => undefined }; },
    }, [MARKED]);
    const client = new RemotePaneClient({ id: 'studio', label: 'studio-mac', baseUrl, token: 'link-token', transport: 'http+sse' });
    const heard: ComputerScreenEvent[] = [];
    const copied: string[] = [];
    const screens = new ComputerScreens({
      machines: { invokeOn: (_id, channel, args) => client.invoke(channel, args), openScreenStream: (_id, ticket) => client.openScreenStream(ticket) },
      clipboard: { readText: () => 'from the laptop', writeText: text => copied.push(text) },
      emit: event => heard.push(event),
      keysChanged: () => undefined,
    });
    expect(await screens.open('studio', false)).toEqual({ state: 'open', permissions: { screenRecording: true, accessibility: true } });
    await vi.waitFor(() => expect(helper).toBeDefined());
    helper?.onLine({ t: 'hello', width: 1600, height: 1000, bounds: { x: 0, y: 0, w: 1600, h: 1000 } });
    helper?.onPicture(Buffer.from([1, 2, 3]));
    await vi.waitFor(() => expect(heard.find(event => event.t === 'picture')).toBeDefined());

    screens.keys('studio', true);
    screens.paste('studio');
    screens.send('studio', { t: 'key', code: 'KeyV', down: true });
    await vi.waitFor(() => expect(commands.slice(-3).map(command => command.t)).toEqual(['keys', 'clipboard', 'key']));
    helper?.onLine({ t: 'clipboard', text: 'from the studio' });
    await vi.waitFor(() => expect(copied).toEqual(['from the studio']));

    // The setting turned off there ends it and is the reason given next.
    host?.settingsChanged({ phone: false, computer: false });
    await vi.waitFor(() => expect(heard.at(-1)).toMatchObject({ t: 'closed' }));
    expect(await screens.open('studio', false)).toMatchObject({ state: 'refused', code: 'ERR_REMOTE_SCREEN_OFF' });
    screens.closeAll();
    await client.disconnect();
  });
});
