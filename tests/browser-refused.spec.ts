import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingHttpHeaders, type RequestListener, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { SHARED_BROWSER_PARTITION } from '../shared/constants/browserPartitions';
import { evaluateInMain, isolatedPane, launchIsolated, runpane } from './isolatedPane';

// What a site hears from Pane's browser (its headers, user agent and userAgentData say the same
// thing), and what the person and the agent hear when a bot check still refuses it.

declare global {
  /** In the app's main process: the address it was asked to open in the default browser. */
  var __opened: string | undefined;
}

const run = promisify(execFile);
const HINTS = ['sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform'];
/** Akamai's block page as it is served, with a made-up site and reference. */
const BLOCK_PAGE = `<HTML><HEAD>
<TITLE>Access Denied</TITLE>
</HEAD><BODY>
<H1>Access Denied</H1>
 
You don't have permission to access "http&#58;&#47;&#47;shop&#46;example&#47;" on this server.<P>
Reference&#32;&#35;18&#46;1a2b3c4d&#46;1700000000&#46;abcdef0
<P>https&#58;&#47;&#47;errors&#46;edgesuite&#46;net&#47;18&#46;1a2b3c4d&#46;1700000000&#46;abcdef0</P>
</BODY>
</HTML>`;
const PAGE = `<!doctype html><title>Page</title><iframe src="/frame"></iframe>
<button id="popup" onclick="open('/popup', 'sign-in', 'width=500,height=400')">Popup</button>`;

/** What the page's own scripts read. */
interface Said { ua: string; data?: { brands: Array<{ brand: string; version: string }>; mobile: boolean; platform: string } }

test('a tab tells a site one consistent story, and says so when a bot check refuses it', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const pane = isolatedPane('pane-browser-refused');
  const repo = path.join(pane.root, 'repo');
  mkdirSync(repo);
  const [key, cert] = ['key.pem', 'cert.pem'].map(name => path.join(pane.root, name));
  await Promise.all([
    run('sh', ['-c', 'git init -q -b main && echo hi > README.md && git add . && git -c user.email=qa@example.com -c user.name=qa commit -qm init'], { cwd: repo }),
    run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost']),
  ]);
  const seen = new Map<string, IncomingHttpHeaders>();
  const answer: RequestListener = (request, response) => {
    // Requests for plain.example come through this server as a proxy, so their address is whole.
    const { pathname } = new URL(request.url ?? '/', 'http://fixture');
    seen.set(pathname, request.headers);
    response.setHeader('content-type', 'text/html');
    response.setHeader('accept-ch', 'sec-ch-ua-arch, sec-ch-ua-full-version-list');
    if (pathname === '/to-plain') { response.writeHead(302, { location: 'http://plain.example/redirected' }).end(); return; }
    if (pathname === '/refused' || pathname === '/own-403') response.statusCode = 403;
    response.end(pathname === '/refused' ? BLOCK_PAGE : pathname === '/own-403' ? '<title>Access Denied</title><p>Ask the owner.' : pathname.startsWith('/page') ? PAGE : 'ok');
  };
  const listen = async (server: Server | ReturnType<typeof createHttpsServer>) => {
    await new Promise<void>(resolve => server.listen(0, 'localhost', resolve));
    // SAFETY: a server listening on a TCP port reports an AddressInfo.
    return (server.address() as AddressInfo).port;
  };
  const secure = createHttpsServer({ key: readFileSync(key), cert: readFileSync(cert) }, answer);
  const plain = createHttpServer(answer);
  const site = `https://localhost:${await listen(secure)}`;
  const plainPort = await listen(plain);
  const { app, page } = await launchIsolated(pane, baseURL);
  /** Runs `code` in the page (a tab's, a popup's or a hidden one) at this address, as a click would. */
  const inPage = <T>(at: string, code: string): Promise<T> => evaluateInMain(app, ({ webContents }, [at, code]) => {
    return webContents.getAllWebContents().find(contents => contents.getURL() === at)?.executeJavaScript(code, true);
  }, [at, code] as const);
  const say = (at: string) => inPage<Said>(at, `fetch('/api').then(() => ({ ua: navigator.userAgent, data: navigator.userAgentData?.toJSON() }))`);
  /** The page loads at `paths` and the page's own request carried what the page's scripts read. */
  const agrees = (said: Said, paths: string[]) => {
    expect(said.ua).toMatch(/ Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/);
    expect(said.data?.brands.map(({ brand }) => brand)).toContain('Chromium');
    expect(said.data?.brands.map(({ brand }) => brand)).not.toContain('Google Chrome');
    const own = seen.get('/api');
    expect(own?.['sec-ch-ua']).toBe(said.data?.brands.map(({ brand, version }) => `"${brand}";v="${version}"`).join(', '));
    expect(own?.['sec-ch-ua-platform']).toBe(`"${said.data?.platform}"`);
    for (const at of [...paths, '/api']) {
      const headers = seen.get(at);
      expect.soft(headers?.['user-agent'], at).toBe(said.ua);
      for (const name of HINTS) expect.soft(headers?.[name], `${name} on ${at}`).toBe(own?.[name]);
    }
    // The site asked for more with Accept-CH, and a page load gives none of it.
    for (const at of paths) expect.soft(Object.keys(seen.get(at) ?? {}).filter(name => name.startsWith('sec-ch-')).sort(), at).toEqual(HINTS);
    seen.clear();
  };
  try {
    // The fixture's own certificate, and plain.example served from here.
    await evaluateInMain(app, async ({ session, ipcMain }, [partition, port]) => {
      const tabs = session.fromPartition(partition);
      tabs.setCertificateVerifyProc((_request, verified) => verified(0));
      await tabs.setProxy({ proxyRules: `http=localhost:${port}` });
      ipcMain.removeHandler('openExternal');
      ipcMain.handle('openExternal', (_event, url: string) => { globalThis.__opened = url; return { success: true }; });
    }, [SHARED_BROWSER_PARTITION, plainPort] as const);
    const firstRun = (title: string) => page.getByRole('dialog', { name: title });
    await firstRun('Which agent do you use?').getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 90_000 });
    await firstRun('Open your project').getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 30_000 });
    await firstRun('Take your agents with you').getByRole('button', { name: 'Skip for now', exact: true }).click({ timeout: 30_000 });
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(pane, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(pane, ['panes', 'create', '--repo', 'repo', '--name', 'refused', '--agent', 'claude', '--tool-command', 'bash', '--focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string }> };
    // SAFETY: every `runpane browser … --json` reply is one object; these are the fields read here.
    const browser = async (...args: string[]) => JSON.parse(await runpane(pane, ['browser', ...args, '--json'], created.items[0])) as { tab: string; note?: string; next?: string };

    // A tab, a frame in it, a second load (after Accept-CH) and a sign-in popup.
    const { tab } = await browser('open', '--url', `${site}/page`);
    agrees(await say(`${site}/page`), ['/page', '/frame']);
    await browser('navigate', '--tab', tab, '--url', `${site}/page-again`);
    await inPage(`${site}/page-again`, `document.getElementById('popup').click()`);
    await expect.poll(() => inPage(`${site}/popup`, 'document.readyState')).toBe('complete');
    agrees(await say(`${site}/popup`), ['/page-again', '/popup']);

    // Chromium sends a plain http site none, also when an https page redirects there.
    await browser('navigate', '--tab', tab, '--url', 'http://plain.example/page');
    await browser('navigate', '--tab', tab, '--url', `${site}/to-plain`);
    expect(seen.get('/to-plain')?.['sec-ch-ua']).toBeTruthy();
    for (const at of ['/page', '/frame', '/redirected']) {
      expect.soft(seen.has(at), at).toBe(true);
      expect.soft(Object.keys(seen.get(at) ?? {}).filter(name => name.startsWith('sec-ch-')), at).toEqual([]);
    }

    // A bot check's block page: the tab offers the person's own browser and the agent is told to stop.
    const line = page.getByRole('status').filter({ hasText: `${new URL(site).host} won't open here.` });
    expect((await browser('navigate', '--tab', tab, '--url', `${site}/own-403`)).note).toBeUndefined();
    await expect(line).toHaveCount(0);
    const told = /^This site refused Pane's browser\..*don't retry\./;
    expect((await browser('navigate', '--tab', tab, '--url', `${site}/refused`)).note).toMatch(told);
    expect((await browser('snapshot', '--tab', tab)).note).toMatch(told);
    expect((await browser('open', '--url', `${site}/refused`)).next).toMatch(told);
    await expect(line).toHaveCount(1);
    await line.getByRole('button', { name: 'Open this page in your browser' }).click();
    await expect.poll(() => evaluateInMain(app, () => globalThis.__opened)).toBe(`${site}/refused`);
    await expect(line).toHaveCount(0);

    // A page main hosts, in a window nobody sees, because Pane's window mounts nothing.
    seen.clear();
    await page.goto('about:blank');
    const hosted = `http://localhost:${plainPort}`;
    const hidden = await browser('open', '--url', `${hosted}/page`);
    agrees(await say(`${hosted}/page`), ['/page', '/frame']);
    expect((await browser('navigate', '--tab', hidden.tab, '--url', `${hosted}/refused`)).note).toMatch(told);
  } finally {
    await app.close();
    secure.close();
    plain.close();
  }
});
