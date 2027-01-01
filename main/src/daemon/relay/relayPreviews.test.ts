import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'events';
import http from 'http';
import type { AddressInfo } from 'net';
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

const HOUR = 60 * 60_000;

/** The cookie a redeemed address sets, as a request's Cookie header. */
async function redeem(proxyPort: number, address: URL): Promise<string> {
  const response = await get(proxyPort, address.hostname, `${address.pathname}${address.search}`);
  expect(response.status).toBe(302);
  return String(response.headers['set-cookie']).split(';')[0];
}

async function setup() {
  const dev = http.createServer((request, response) => response.end(`vite ${request.url}`));
  const clock = { now: 1_000_000 };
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
    now: () => clock.now,
  });
  const proxy = await servePreviews(previews.route, noFiles);
  closers.push(() => proxy.close());
  return { previews, proxyPort: proxy.port, devPort, active, clock, dev };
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

  it('refuses the preview address without a ticket or cookie with a page saying how to get in', async () => {
    const { proxyPort, devPort } = await setup();
    const refused = await get(proxyPort, `p${devPort}.${ID}.${DOMAIN}`, '/');
    expect(refused.status).toBe(403);
    expect(refused.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(refused.headers['cache-control']).toBe('no-store');
    expect(refused.body).toContain('<h1>Open this page from Pane</h1>');
    expect(refused.body).toContain('choose Open in Safari or Copy URL');
    expect(refused.body).not.toContain('vite');
  });

  it('redeems a ticket for an hour and admits its cookie for three days', async () => {
    const { previews, proxyPort, devPort, clock } = await setup();
    const early = new URL(previews.address({ port: devPort }, 'phone-1'));
    const late = new URL(previews.address({ port: devPort }, 'phone-1'));

    const issued = clock.now;
    clock.now = issued + 59 * 60_000;
    const cookie = await redeem(proxyPort, early);
    expect(cookie).toMatch(/^pane_preview=/u);
    const redeemed = clock.now;
    clock.now = issued + 61 * 60_000;
    expect((await get(proxyPort, late.hostname, `${late.pathname}${late.search}`)).status).toBe(403);

    clock.now = redeemed + 71 * HOUR;
    expect((await get(proxyPort, early.hostname, '/', cookie)).status).toBe(200);
    clock.now = redeemed + 73 * HOUR;
    expect((await get(proxyPort, early.hostname, '/', cookie)).status).toBe(403);
  });

  it('lets a browser holding the cookie in on a spent ticket, and drops the ticket from the address', async () => {
    const { previews, proxyPort, devPort } = await setup();
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    address.pathname = '/app';
    address.searchParams.set('tab', 'two');
    const cookie = await redeem(proxyPort, address);

    const again = await get(proxyPort, address.hostname, `${address.pathname}${address.search}`, cookie);
    expect(again.status).toBe(302);
    expect(again.headers.location).toBe('/app?tab=two');
    expect(again.headers['set-cookie']).toBeUndefined();
    expect((await get(proxyPort, address.hostname, '/app?tab=two', cookie)).body).toBe('vite /app?tab=two');
  });

  it('keeps both redirects on the preview name, whatever the path', async () => {
    const { previews, proxyPort, devPort } = await setup();
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    const ticket = address.searchParams.get('pane-ticket');
    // `//a//evil.example/p` parses as host `a`, path `//evil.example/p`: a protocol-relative URL if sent back as is.
    const first = await get(proxyPort, address.hostname, `//a//evil.example/p?pane-ticket=${ticket}`);
    expect(first.headers.location).toBe('/evil.example/p');
    const cookie = String(first.headers['set-cookie']).split(';')[0];

    const spent = await get(proxyPort, address.hostname, `//a//evil.example/p?pane-ticket=${ticket}`, cookie);
    expect(spent.status).toBe(302);
    expect(spent.headers.location).toBe('/evil.example/p');
  });

  it('extends the session a browser already holds when it redeems another ticket, rather than adding one', async () => {
    const { previews, proxyPort, devPort, clock } = await setup();
    const first = new URL(previews.address({ port: devPort }, 'phone-1'));
    const cookie = await redeem(proxyPort, first);

    clock.now += 70 * HOUR;
    const second = new URL(previews.address({ port: devPort }, 'phone-1'));
    const again = await get(proxyPort, second.hostname, `${second.pathname}${second.search}`, cookie);
    expect(String(again.headers['set-cookie']).split(';')[0]).toBe(cookie);

    clock.now += 70 * HOUR;
    expect((await get(proxyPort, first.hostname, '/', cookie)).status).toBe(200);
  });

  it('refuses a removed phone’s cookie on a spent ticket without redirecting, and redirects a spent files address', async () => {
    const { previews, proxyPort, devPort, active } = await setup();
    const files = new URL(previews.address({ files: '/file/x/index.html' }, 'phone-1'));
    const filesCookie = await redeem(proxyPort, files);
    const spentFiles = await get(proxyPort, files.hostname, `${files.pathname}${files.search}`, filesCookie);
    expect(spentFiles).toMatchObject({ status: 302, headers: { location: '/file/x/index.html' } });

    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    const cookie = await redeem(proxyPort, address);
    active.delete('phone-1');
    const refused = await get(proxyPort, address.hostname, `${address.pathname}${address.search}`, cookie);
    expect(refused.status).toBe(403);
    expect(refused.headers.location).toBeUndefined();
  });

  it('refuses a spent ticket without a cookie for that name', async () => {
    const { previews, proxyPort, devPort } = await setup();
    const files = new URL(previews.address({ files: '/file/x/index.html' }, 'phone-1'));
    const filesCookie = await redeem(proxyPort, files);
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    await redeem(proxyPort, address);
    const spent = `${address.pathname}${address.search}`;

    for (const cookie of [undefined, filesCookie, 'pane_preview=made-up']) {
      const refused = await get(proxyPort, address.hostname, spent, cookie);
      expect(refused.status).toBe(403);
      expect(refused.body).toContain('Open this page from Pane');
    }
  });

  it('passes the dev server its query exactly as the page wrote it', async () => {
    const { previews, proxyPort, devPort } = await setup();
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    const cookie = await redeem(proxyPort, address);
    expect((await get(proxyPort, address.hostname, '/src/App.vue?vue&type=style&lang.css', cookie)).body).toBe('vite /src/App.vue?vue&type=style&lang.css');
  });

  it('carries a hot-reload WebSocket for a browser with the cookie, and refuses one without', async () => {
    const { previews, proxyPort, devPort, dev } = await setup();
    const wss = new WebSocketServer({ server: dev });
    wss.on('connection', (socket) => socket.on('message', (data) => socket.send(`echo:${String(data)}`)));
    closers.push(() => new Promise<void>((resolve) => wss.close(() => resolve())));
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    const cookie = await redeem(proxyPort, address);
    const connect = (headers: Record<string, string>) => {
      const client = new WebSocket(`ws://127.0.0.1:${proxyPort}/?token=abc`, 'vite-hmr', { headers: { host: address.hostname, ...headers } });
      closers.push(() => client.close());
      return client;
    };

    const reply = await new Promise<string>((resolve, reject) => {
      const client = connect({ cookie });
      client.once('open', () => client.send('ping'));
      client.once('message', (data) => resolve(String(data)));
      client.once('error', reject);
    });
    expect(reply).toBe('echo:ping');

    const status = await new Promise<number>((resolve) => {
      const client = connect({});
      client.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
      client.once('error', () => resolve(-1));
    });
    expect(status).toBe(403);
  });

  it('answers an address it cannot read with 400, for a page and a WebSocket, and keeps serving', async () => {
    const { previews, proxyPort, devPort } = await setup();
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    const cookie = await redeem(proxyPort, address);
    const upgrade = { connection: 'Upgrade', upgrade: 'websocket' };
    for (const headers of [{}, upgrade]) {
      const status = await new Promise<number>((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: proxyPort, path: '//', headers: { host: address.hostname, cookie, ...headers } }, (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        }).on('error', reject);
      });
      expect(status).toBe(400);
    }
    expect(await get(proxyPort, address.hostname, '/', cookie)).toMatchObject({ status: 200, body: 'vite /' });
  });

  it('cuts a removed phone’s previews', async () => {
    const { previews, proxyPort, devPort, active } = await setup();
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    const cookie = String((await get(proxyPort, address.hostname, `${address.pathname}${address.search}`)).headers['set-cookie']).split(';')[0];
    active.delete('phone-1');
    expect((await get(proxyPort, address.hostname, '/', cookie)).status).toBe(403);
  });

  it('closes a removed phone’s open WebSocket, and leaves it open while access lasts', async () => {
    const { previews, proxyPort, devPort, active, dev } = await setup();
    const wss = new WebSocketServer({ server: dev });
    wss.on('connection', (socket) => socket.on('message', (data) => socket.send(`echo:${String(data)}`)));
    closers.push(() => new Promise<void>((resolve) => wss.close(() => resolve())));
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    const cookie = await redeem(proxyPort, address);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    closers.push(() => { vi.useRealTimers(); });
    const client = new WebSocket(`ws://127.0.0.1:${proxyPort}/`, { headers: { host: address.hostname, cookie } });
    closers.push(() => client.terminate());
    await once(client, 'open');
    const closed = vi.fn();
    client.once('close', closed);

    vi.advanceTimersByTime(60_000);
    // Access lost for one check only, as when the computer's network drops for a moment.
    active.delete('phone-1');
    vi.advanceTimersByTime(3_000);
    active.add('phone-1');
    vi.advanceTimersByTime(60_000);
    client.send('ping');
    expect(String((await once(client, 'message'))[0])).toBe('echo:ping');
    expect(closed).not.toHaveBeenCalled();

    active.delete('phone-1');
    vi.advanceTimersByTime(6_000);
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  });

  it('ends a removed phone’s open event stream, and leaves it and a download alone while access lasts', async () => {
    const { previews, proxyPort, devPort, active, dev } = await setup();
    const answers = new Map<string, http.ServerResponse>();
    dev.removeAllListeners('request').on('request', (request: http.IncomingMessage, response: http.ServerResponse) => {
      response.writeHead(200, { 'content-type': request.url === '/events' ? 'text/event-stream' : 'application/zip' });
      response.write('first ');
      answers.set(request.url ?? '', response);
    });
    closers.push(() => dev.closeAllConnections());
    const address = new URL(previews.address({ port: devPort }, 'phone-1'));
    const cookie = await redeem(proxyPort, address);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    closers.push(() => { vi.useRealTimers(); });
    const open = async (path: string) => {
      const request = http.get({ host: '127.0.0.1', port: proxyPort, path, headers: { host: address.hostname, cookie } });
      // SAFETY: an http.ClientRequest emits `response` with the one IncomingMessage.
      const [response] = await once(request, 'response') as [http.IncomingMessage];
      const seen = { text: '', ended: false, closed: false };
      response.on('data', (chunk) => { seen.text += String(chunk); });
      response.on('end', () => { seen.ended = true; });
      response.on('error', () => undefined);
      response.on('close', () => { seen.closed = true; });
      return seen;
    };
    const events = await open('/events');
    const download = await open('/app.zip');

    vi.advanceTimersByTime(60_000);
    // Access lost for one check only.
    active.delete('phone-1');
    vi.advanceTimersByTime(3_000);
    active.add('phone-1');
    vi.advanceTimersByTime(60_000);
    answers.get('/app.zip')?.end('last');
    answers.get('/events')?.write('second ');
    await vi.waitFor(() => expect(download).toEqual({ text: 'first last', ended: true, closed: true }));
    await vi.waitFor(() => expect(events).toEqual({ text: 'first second ', ended: false, closed: false }));

    active.delete('phone-1');
    vi.advanceTimersByTime(6_000);
    await vi.waitFor(() => expect(events.closed).toBe(true));
    expect(events).toEqual({ text: 'first second ', ended: false, closed: true });
  });
});
