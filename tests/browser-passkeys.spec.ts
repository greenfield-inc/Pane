import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { evaluateInMain, isolatedPane, launchIsolated, runpane } from './isolatedPane';

// A site's passkey prompt fails within about a second in a browser tab, its frames and its sign-in
// popups, and the tab says so. Before, the prompt never answered: Electron has no passkey picker.

declare global {
  /** In the app's main process: the address it was asked to open in the default browser. */
  var __opened: string | undefined;
}

const SHOTS = process.env.BROWSER_PASSKEY_SHOTS;

/** Each kind of request a site makes; `ask(kind)` shows how it ended and after how long. */
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Passkey test</title></head><body style="font:16px system-ui;margin:24px">
<h1>Sign in</h1><button id="popup" onclick="open('/popup', 'sign-in', 'width=500,height=400')">Sign in in a popup</button>
<ul id="results"></ul>
<script>
const challenge = new Uint8Array(32);
const key = transports => ({ publicKey: { challenge, allowCredentials: [{ type: 'public-key', id: new Uint8Array(16), transports }] } });
const requests = {
  get: () => navigator.credentials.get({ publicKey: { challenge } }),
  create: () => navigator.credentials.create({ publicKey: { challenge, rp: { name: 'Test' }, user: { id: new Uint8Array(8), name: 'a', displayName: 'A' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }] } }),
  phone: () => navigator.credentials.get(key(['hybrid', 'internal'])),
  usb: () => navigator.credentials.get(key(['usb'])),
  conditional: () => navigator.credentials.get({ publicKey: { challenge }, mediation: 'conditional' }),
};
window.results = {};
function ask(kind) {
  const line = document.getElementById('results').appendChild(document.createElement('li'));
  const started = performance.now();
  const show = text => { window.results[kind] = text; line.textContent = kind + ': ' + text; };
  show('waiting');
  requests[kind]().then(() => show('answered'), error => show(error.name + ' after ' + ((performance.now() - started) / 1000).toFixed(1) + ' s'));
}
</script></body></html>`;
const FAILED = /^NotAllowedError after (0\.9|1\.\d) s$/;

test('a passkey prompt fails fast in a tab, a frame and a popup, and the tab says why', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const pane = isolatedPane('pane-browser-passkeys');
  const repo = path.join(pane.root, 'repo');
  mkdirSync(repo);
  await new Promise<void>((resolve, reject) => execFile('sh', ['-c', 'git init -q -b main && echo hi > README.md && git add . && git -c user.email=qa@example.com -c user.name=qa commit -qm init'], { cwd: repo }, error => (error ? reject(error) : resolve())));
  // WebAuthn takes localhost, not an IP address.
  let frameOrigin = '';
  const serve = async (): Promise<{ origin: string; close: () => void }> => {
    const server = createServer((request, response) => {
      response.setHeader('content-type', 'text/html');
      // A policy that lets no injected script tag run, as many sign-in pages send.
      if (request.url === '/strict') response.setHeader('content-security-policy', "default-src 'none'; script-src 'nonce-page'");
      const body = request.url === '/strict' ? PAGE.replace('<script>', '<script nonce="page">') : PAGE;
      response.end(request.url === '/framed' ? `<!doctype html><title>Framed</title><iframe src="${frameOrigin}/inner" allow="publickey-credentials-get *" width="600" height="300"></iframe>` : body);
    });
    await new Promise<void>(resolve => server.listen(0, 'localhost', resolve));
    // SAFETY: a server listening on a TCP port reports an AddressInfo.
    return { origin: `http://localhost:${(server.address() as AddressInfo).port}`, close: () => server.close() };
  };
  const [site, frames] = [await serve(), await serve()];
  frameOrigin = frames.origin;
  const { app, page } = await launchIsolated(pane, baseURL);
  /** Runs `code` in the page (a tab's, a frame's or a popup's) whose address ends with `at`, as a click would. */
  const inPage = (at: string, code: string) => evaluateInMain(app, ({ webContents }, [at, code]) => {
    for (const contents of webContents.getAllWebContents()) {
      const frame = contents.mainFrame.framesInSubtree.find(candidate => candidate.url === at);
      if (frame) return frame.executeJavaScript(code, true);
    }
    return undefined;
  }, [at, code] as const);
  const ask = (at: string, kind: string) => inPage(at, `ask('${kind}')`);
  const result = (at: string, kind: string) => inPage(at, `window.results?.['${kind}']`);
  const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  try {
    const firstRun = (title: string) => page.getByRole('dialog', { name: title });
    await firstRun('Which agent do you use?').getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 90_000 });
    await firstRun('Open your project').getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 30_000 });
    await firstRun('Take your agents with you').getByRole('button', { name: 'Skip for now', exact: true }).click({ timeout: 30_000 });
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(pane, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(pane, ['panes', 'create', '--repo', 'repo', '--name', 'passkeys', '--agent', 'claude', '--tool-command', 'bash', '--focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string }> };
    const home = `${site.origin}/`;
    // SAFETY: `browser open --json` names the tab it opened.
    const { tab } = JSON.parse(await runpane(pane, ['browser', 'open', '--url', home, '--json'], created.items[0])) as { tab: string };
    const goTo = (url: string) => runpane(pane, ['browser', 'navigate', '--tab', tab, '--url', url, '--json'], created.items[0]);
    const line = page.getByRole('status').filter({ hasText: 'This site asked for a passkey.' });
    await expect(page.locator(`[data-browser-page="${tab}"] webview`)).toBeVisible();

    // Requests Pane leaves alone wait, and bring no line.
    // Each on a fresh page: Chromium runs one native request at a time.
    for (const kind of ['usb', 'conditional']) {
      await goTo(home);
      await ask(home, kind);
      await page.waitForTimeout(2_500);
      expect.soft(await result(home, kind), kind).toBe('waiting');
      await expect.soft(line).toHaveCount(0);
    }

    for (const kind of ['get', 'create', 'phone']) await ask(home, kind);
    await page.waitForTimeout(3_000);
    await shot('tab');
    for (const kind of ['get', 'create', 'phone']) expect.soft(await result(home, kind), kind).toMatch(FAILED);
    await expect.soft(line).toHaveCount(1);
    await expect.soft(line).toContainText("Pane's browser can't reach 1Password or iCloud Keychain passkeys. Sign in with a password, or open this page in Chrome.");
    expect.soft(await inPage(home, 'PublicKeyCredential.getClientCapabilities().then(({ hybridTransport, passkeyPlatformAuthenticator, conditionalGet }) => ({ hybridTransport, passkeyPlatformAuthenticator, conditionalGet }))'))
      .toEqual({ hybridTransport: false, passkeyPlatformAuthenticator: false, conditionalGet: true });

    // The button opens the page in the default browser, which this run only writes down.
    await evaluateInMain(app, ({ ipcMain }) => {
      ipcMain.removeHandler('openExternal');
      ipcMain.handle('openExternal', (_event, url: string) => { globalThis.__opened = url; return { success: true }; });
    });
    if (await line.count()) await line.getByRole('button', { name: 'Open this page in your browser' }).click();
    await expect.soft.poll(() => evaluateInMain(app, () => globalThis.__opened)).toBe(home);
    await expect.soft(line).toHaveCount(0);

    // A page whose policy blocks injected scripts.
    await goTo(`${site.origin}/strict`);
    await ask(`${site.origin}/strict`, 'get');
    await page.waitForTimeout(2_000);
    expect.soft(await result(`${site.origin}/strict`, 'get'), 'strict policy').toMatch(FAILED);

    // A sign-in kept in another site's frame.
    await goTo(`${site.origin}/framed`);
    await expect.poll(() => inPage(`${frames.origin}/inner`, 'typeof ask')).toBe('function');
    await ask(`${frames.origin}/inner`, 'get');
    await page.waitForTimeout(2_000);
    expect.soft(await result(`${frames.origin}/inner`, 'get'), 'frame').toMatch(FAILED);
    await expect.soft(line).toHaveCount(1);
    await shot('frame');

    // A sign-in popup's window: the tab that opened it says so.
    await goTo(home);
    await expect.soft(line).toHaveCount(0);
    await inPage(home, `document.getElementById('popup').click()`);
    await expect.poll(() => inPage(`${site.origin}/popup`, 'typeof ask')).toBe('function');
    await ask(`${site.origin}/popup`, 'get');
    await page.waitForTimeout(2_000);
    expect.soft(await result(`${site.origin}/popup`, 'get'), 'popup').toMatch(FAILED);
    await expect.soft(line).toHaveCount(1);
  } finally {
    await app.close();
    site.close();
    frames.close();
  }
});
