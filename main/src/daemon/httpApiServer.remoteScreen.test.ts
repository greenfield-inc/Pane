import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig, type RemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { REMOTE_SCREEN_COMMANDS } from '../../../shared/types/remoteScreen';
import { RemoteScreenHost, setRemoteScreenHost, type ScreenPlatform } from '../services/remoteScreen/remoteScreenHost';
import { hashDeviceToken, hashRemoteDaemonToken } from './auth';
import { PaneCommandRegistry } from './commandRegistry';
import { PaneRemoteHttpApiServer } from './httpApiServer';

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

async function start(withHost = true) {
  if (withHost) setRemoteScreenHost(new RemoteScreenHost(platform, { setup: vi.fn(), viewing: vi.fn(), hide: vi.fn() }));
  let config: RemoteDaemonConfig = createDefaultRemoteDaemonConfig();
  config.host.config = { ...config.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
  config.host.clients = [
    { id: 'phone', label: 'iPhone Duo', createdAt: '2026-12-01T00:00:00.000Z', tokenHash: hashRemoteDaemonToken('phone-token') },
    { id: 'watcher', label: 'Pocket phone', createdAt: '2026-12-01T00:00:00.000Z', tokenHash: hashDeviceToken('pane_read_phone', 'read'), access: 'read' },
    { id: 'laptop', label: 'travel-laptop', createdAt: '2026-12-01T00:00:00.000Z', tokenHash: hashRemoteDaemonToken('link-token'), kind: 'computer', computerId: 'abcdefghijklmnop' },
  ];
  const server = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), { getConfig: () => ({ remoteDaemon: config }) }, { heartbeatIntervalMs: 50 });
  servers.push(server);
  await server.start();
  const port = server.getAddress()?.port;
  const open = async (token: string) => {
    const response = await fetch(`http://127.0.0.1:${port}/invoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: REMOTE_SCREEN_COMMANDS.open, args: [] }),
    });
    // SAFETY: the invoke route always answers with this envelope.
    return { statusCode: response.status, body: await response.json() as { ok: boolean; result?: { ok: boolean; ticket?: string }; error?: { code: string } } };
  };
  const connect = (ticket: string) => new Promise<{ socket: WebSocket } | { refused: number }>((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/screen?ticket=${ticket}`);
    sockets.push(socket);
    socket.once('open', () => resolve({ socket }));
    socket.once('unexpected-response', (_request, response) => resolve({ refused: response.statusCode ?? 0 }));
  });
  const removePhone = () => { config = { ...config, host: { ...config.host, clients: config.host.clients.filter(client => client.id !== 'phone') } }; };
  return { open, connect, removePhone };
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
    ['a linked computer', 'link-token', 409, 'ERR_REMOTE_SCREEN_PHONES_ONLY'],
    ['a token this computer never gave out', 'made-up', 403, 'ERR_REMOTE_DAEMON_AUTH_INVALID'],
  ])('refuses %s', async (_who, token, statusCode, code) => {
    const { open } = await start();
    expect(await open(token)).toMatchObject({ statusCode, body: { ok: false, error: { code } } });
  });

  it('closes the screen within a heartbeat once the phone is removed', async () => {
    const { open, connect, removePhone } = await start();
    const ticket = (await open('phone-token')).body.result?.ticket ?? '';
    const opened = await connect(ticket);
    if (!('socket' in opened)) throw new Error('expected the stream to open');
    const closed = new Promise(resolve => opened.socket.once('close', resolve));
    removePhone();
    await expect(Promise.race([closed.then(() => 'closed'), new Promise(resolve => setTimeout(() => resolve('still open'), 1_000))])).resolves.toBe('closed');
  });

  it('says so on a computer that can’t show its screen', async () => {
    const { open } = await start(false);
    expect(await open('phone-token')).toMatchObject({ statusCode: 200, body: { ok: true, result: { ok: false, reason: 'unsupported' } } });
  });
});
