import { afterEach, describe, expect, it } from 'vitest';
import http from 'http';
import net, { type AddressInfo } from 'net';
import WebSocket, { WebSocketServer } from 'ws';
import { servePreviews, type PreviewFiles } from '../previewProxy';
import { RelayPreviews } from './relayPreviews';

const ID = 'abcdefghijklmnop';
const DOMAIN = 'relay.test';
const noFiles: PreviewFiles = {
  readBundleFile: async () => { throw new Error('none'); },
  resolveMediaPath: async () => { throw new Error('none'); },
};

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (closers.length) await closers.pop()?.(); });

function get(port: number, host: string, path: string, cookie?: string) {
  return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const headers: http.OutgoingHttpHeaders = { host };
    if (cookie) headers.cookie = cookie;
    http.get({ host: '127.0.0.1', port, path, headers }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body, headers: response.headers }));
    }).on('error', reject);
  });
}

async function setup() {
  const dev = http.createServer((request, response) => response.end(`vite ${request.url}`));
  await new Promise<void>((resolve) => dev.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => dev.close(() => resolve())));
  // SAFETY: the server listens on a host and port, so it reports an AddressInfo.
  const devPort = (dev.address() as AddressInfo).port;
  const active = new Set(['phone-1']);
  const previews = new RelayPreviews({
    id: () => ID,
    domain: () => DOMAIN,
    isForwardedPort: (port) => port === devPort,
    clientActive: (clientId) => active.has(clientId),
  });
  const proxy = await servePreviews(previews.route, noFiles, { revalidateIntervalMs: 50 });
  closers.push(() => proxy.close());
  return { previews, proxy, proxyPort: proxy.port, devPort, active };
}

describe('previews under the computer’s names', () => {
  it('trades a one-time ticket for a cookie on that name, then forwards to the dev server', async () => {
    const { previews, proxyPort, devPort } = await setup();
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    expect(address.hostname).toBe(`p${devPort}.${ID}.${DOMAIN}`);

    const first = await get(proxyPort, address.hostname, `${address.pathname}${address.search}`);
    expect(first.status).toBe(302);
    expect(first.headers.location).toBe('/');
    const cookie = String(first.headers['set-cookie']).split(';')[0];

    const page = await get(proxyPort, address.hostname, '/src/main.ts', cookie);
    expect(page).toMatchObject({ status: 200, body: 'vite /src/main.ts' });

    // The ticket worked once.
    expect((await get(proxyPort, address.hostname, `${address.pathname}${address.search}`)).status).toBe(403);
    // The cookie belongs to that one name.
    expect((await get(proxyPort, `files.${ID}.${DOMAIN}`, '/file/x/index.html', cookie)).status).toBe(403);
  });

  it('finds its own cookie behind a same-named cookie another page set on the parent domain', async () => {
    const { previews, proxyPort, devPort } = await setup();
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    const cookie = String((await get(proxyPort, address.hostname, `${address.pathname}${address.search}`)).headers['set-cookie']).split(';')[0];

    const page = await get(proxyPort, address.hostname, '/', `pane_preview=planted-by-a-sibling; ${cookie}`);

    expect(page).toMatchObject({ status: 200, body: 'vite /' });
  });

  it('refuses the preview address without a ticket or cookie', async () => {
    const { proxyPort, devPort } = await setup();
    expect((await get(proxyPort, `p${devPort}.${ID}.${DOMAIN}`, '/')).status).toBe(403);
  });

  it('cuts a removed phone’s previews', async () => {
    const { previews, proxyPort, devPort, active } = await setup();
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    const cookie = String((await get(proxyPort, address.hostname, `${address.pathname}${address.search}`)).headers['set-cookie']).split(';')[0];
    active.delete('phone-1');
    expect((await get(proxyPort, address.hostname, '/', cookie)).status).toBe(403);
  });

  it('returns 400 without crashing on malformed request URLs for both HTTP and Upgrade (F-12)', async () => {
    const { proxyPort, devPort } = await setup();
    const uncaught: Error[] = [];
    const onUncaught = (error: Error) => { uncaught.push(error); };
    process.on('uncaughtException', onUncaught);
    closers.push(() => process.off('uncaughtException', onUncaught));

    const sendRaw = (payload: string) => new Promise<string>((resolve, reject) => {
      const socket = net.connect({ host: '127.0.0.1', port: proxyPort }, () => socket.write(payload));
      let response = '';
      socket.on('data', (chunk) => { response += chunk.toString('utf8'); });
      socket.on('end', () => resolve(response));
      socket.on('close', () => resolve(response));
      socket.on('error', reject);
    });

    const httpResp = await sendRaw(`GET //:80/ HTTP/1.1\r\nHost: files.${ID}.${DOMAIN}\r\nConnection: close\r\n\r\n`);
    expect(httpResp).toMatch(/^HTTP\/1\.1 400 /u);

    const wsResp = await sendRaw(
      `GET //:80/ HTTP/1.1\r\nHost: p${devPort}.${ID}.${DOMAIN}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    expect(wsResp).toMatch(/^HTTP\/1\.1 400 /u);
    expect(uncaught).toEqual([]);
  });

  it('closes active proxied WebSockets immediately when the client is revoked (F-14)', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    const upstreamSockets = new Set<WebSocket>();
    wss.on('connection', (socket) => {
      upstreamSockets.add(socket);
      socket.on('message', (data) => socket.send(data));
      socket.on('close', () => upstreamSockets.delete(socket));
    });
    closers.push(() => new Promise<void>((resolve) => {
      for (const s of wss.clients) s.terminate();
      wss.close(() => resolve());
    }));
    // SAFETY: a listening WebSocketServer reports an AddressInfo.
    const wsPort = (wss.address() as AddressInfo).port;
    const active = new Set(['phone-1']);
    const previews = new RelayPreviews({
      id: () => ID,
      domain: () => DOMAIN,
      isForwardedPort: (port) => port === wsPort,
      clientActive: (clientId) => active.has(clientId),
    });
    const proxy = await servePreviews(previews.route, noFiles, { revalidateIntervalMs: 50 });
    closers.push(() => proxy.close());

    const address = new URL(previews.address({ port: wsPort }, 'phone-1'));
    const first = await get(proxy.port, address.hostname, `${address.pathname}${address.search}`);
    const cookie = String(first.headers['set-cookie']).split(';')[0];

    const clientWs = new WebSocket(`ws://127.0.0.1:${proxy.port}/`, {
      headers: { host: address.hostname, cookie },
    });
    closers.push(() => clientWs.terminate());
    const echoed = await new Promise<string>((resolve, reject) => {
      clientWs.once('open', () => clientWs.send('ping'));
      clientWs.once('message', (data) => resolve(data.toString('utf8')));
      clientWs.once('error', reject);
    });
    expect(echoed).toBe('ping');
    expect(upstreamSockets.size).toBe(1);

    const clientClosed = new Promise<void>((resolve) => clientWs.once('close', () => resolve()));
    const upstreamClosed = new Promise<void>((resolve) => [...upstreamSockets][0].once('close', () => resolve()));

    active.delete('phone-1');
    previews.revokeClient('phone-1');
    proxy.disconnectClient('phone-1');

    await Promise.all([clientClosed, upstreamClosed]);
    expect(upstreamSockets.size).toBe(0);
  });
});
