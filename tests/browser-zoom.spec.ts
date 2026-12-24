import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { evaluateInMain, isolatedPane, launchIsolated, runpane, type IsolatedPane } from './isolatedPane';

// A browser tab's zoom, end to end in a real, isolated Pane: a page whose own viewer fits a very tall
// mock-up to the window's height is zoomed until its text is readable, by the toolbar, the keys and a pinch.

const SHOTS = process.env.BROWSER_ZOOM_SHOTS_DIR;

const ROWS = Array.from({ length: 22 }, (_, index) => `<g transform="translate(0 ${330 + index * 250})">
  <rect x="80" width="1040" height="210" rx="14" fill="${['#eef3fb', '#fbf1e4', '#eaf6ee'][index % 3]}"/>
  <rect x="110" y="30" width="200" height="150" rx="10" fill="${['#5b7fc7', '#d08b3a', '#4d9a68'][index % 3]}"/>
  <text x="350" y="80" font-size="30" font-weight="700">Section ${index + 1}</text>
  <text x="350" y="125" font-size="18">Row ${index + 1} says something you can only read once you zoom in.</text></g>`).join('');
const MOCKUP = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="6000" viewBox="0 0 1200 6000" font-family="system-ui" fill="#1d2733"><rect width="1200" height="6000" fill="#fff"/><text x="80" y="150" font-size="64" font-weight="800">Garden planner</text><text x="80" y="220" font-size="24">TOP of the mock-up</text>${ROWS}<text x="80" y="5940" font-size="24">BOTTOM of the mock-up</text></svg>`;
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Mock-ups</title><style>
body{font:16px/1.5 system-ui;margin:0;padding:40px;min-height:2400px;color:#1d2733}.thumb{width:260px;height:300px;object-fit:cover;object-position:top;border:1px solid #ccd}
#viewer{position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:#14181fee}#viewer.open{display:flex}#viewer img{height:92vh}
#viewer button{position:absolute;width:44px;height:44px;border-radius:22px;border:0}#close{right:16px;top:16px}#next{right:16px;top:50%}</style></head><body>
<h1>Round 1: the garden planner</h1><p>One home page, very tall. Open it to look closer.</p><img class="thumb" src="/mockup.svg" onclick="viewer.classList.add('open')">
<div id="viewer"><img id="mockup" src="/mockup.svg"><button id="close" aria-label="Close viewer">×</button><button id="next" aria-label="Next mock-up" onclick="document.title='Next pressed'">›</button></div>
<script>document.getElementById('close').onclick = () => viewer.classList.remove('open');</script></body></html>`;

function serve(): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    // A proxied request (the streamed page's) names the whole address.
    const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
    response.setHeader('content-type', pathname === '/mockup.svg' ? 'image/svg+xml' : 'text/html');
    response.end(pathname === '/mockup.svg' ? MOCKUP : pathname === '/plain' ? '<title>Plain</title><h1>A plain page</h1><p>Some text.</p>' : PAGE);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    // SAFETY: a server listening on a TCP port reports an AddressInfo.
    const { port } = server.address() as AddressInfo;
    resolve({ server, origin: `http://127.0.0.1:${port}` });
  }));
}

/** Runs code in the browser tab's page whose address starts with `url`. */
function inPage<Value>(app: ElectronApplication, url: string, code: string): Promise<Value> {
  // SAFETY: each caller names the JSON value its code returns.
  return evaluateInMain(app, ({ webContents }, [address, source]) => webContents.getAllWebContents().find(contents => contents.getType() === 'webview' && contents.getURL().startsWith(address))?.executeJavaScript(source), [url, code] as const) as Promise<Value>;
}

interface Shown { scale: number; left: number; top: number; right: number; bottom: number; width: number; height: number }
/** Where the mock-up shows in the tab, in the tab's pixels. */
const shown = (app: ElectronApplication, url: string) => inPage<Shown>(app, url, `(() => { const v = visualViewport, r = document.getElementById('mockup').getBoundingClientRect(); const x = n => (n - v.offsetLeft) * v.scale, y = n => (n - v.offsetTop) * v.scale; return { scale: v.scale, left: x(r.left), right: x(r.right), top: y(r.top), bottom: y(r.bottom), width: v.width * v.scale, height: v.height * v.scale }; })()`);

/** Presses a key with Electron's own input, which main hears as it hears the person's. */
function press(app: ElectronApplication, where: 'window' | string, keyCode: string, modifiers: Array<'meta' | 'control' | 'shift'>): Promise<void> {
  return evaluateInMain(app, ({ webContents }, [target, key, held]) => {
    const contents = webContents.getAllWebContents().find(candidate => (target === 'window' ? candidate.getType() === 'window' && !candidate.getURL().includes('notify.html') : candidate.getType() === 'webview' && candidate.getURL().startsWith(target)));
    contents?.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: [...held] });
    contents?.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: [...held] });
  }, [where, keyCode, modifiers] as const);
}

/** Turns the wheel over the middle of the page, turn by turn as a wheel does: one huge turn can be cut short. */
function turnWheel(app: ElectronApplication, url: string, turn: { deltaX: number; deltaY: number; modifiers: Array<'control'> }, turns: number): Promise<void> {
  return evaluateInMain(app, async ({ webContents }, [address, input, count]) => {
    const contents = webContents.getAllWebContents().find(candidate => candidate.getType() === 'webview' && candidate.getURL().startsWith(address));
    if (!contents) throw new Error(`no page at ${address}`);
    const [width, height] = await contents.executeJavaScript('[innerWidth, innerHeight]');
    for (let sent = 0; sent < count; sent += 1) {
      contents.sendInputEvent({ type: 'mouseWheel', x: Math.round(width / 2), y: Math.round(height / 2), ...input, modifiers: [...input.modifiers], canScroll: true });
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  }, [url, turn, turns] as const);
}

const windowZoom = (app: ElectronApplication) => evaluateInMain(app, ({ webContents }) => webContents.getAllWebContents().find(contents => contents.getType() === 'window' && !contents.getURL().includes('notify.html'))?.getZoomLevel());

/** Not Playwright's screenshot: its clipped capture of the window puts a zoomed page in it back to 100%. */
async function shot(app: ElectronApplication, name: string): Promise<void> {
  if (!SHOTS) return;
  const png = await evaluateInMain(app, async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('notify.html'))?.webContents.capturePage())?.toPNG().toString('base64') ?? '');
  writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'));
}

/** The tab's zoom, which its bar shows only away from 100%. */
const zoomChip = (tab: Locator) => tab.getByTestId('browser-zoom-chip');
async function expectZoom(tab: Locator, percent: string, timeout?: number): Promise<void> {
  if (percent === '100%') await expect(zoomChip(tab)).toHaveCount(0, { timeout });
  else await expect(zoomChip(tab)).toHaveText(percent, { timeout });
}

/** Zooms in from the bar's … menu, a step at a time, and closes the menu. */
async function zoomInTo(page: Page, tab: Locator, steps: string[], timeout?: number): Promise<void> {
  await tab.getByRole('button', { name: 'More', exact: true }).click();
  for (const step of steps) {
    await page.getByTestId('browser-zoom-in').click();
    await expectZoom(tab, step, timeout);
  }
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('browser-zoom-in')).toHaveCount(0);
}

async function open(pane: IsolatedPane, from: { paneId: string; panelId: string }, url: string): Promise<void> {
  await runpane(pane, ['panels', 'open', '--url', url, '--source', 'agent', '--yes', '--json'], from);
}

/** An isolated Pane's folders, with a `claude` it accepts and a repository to open. */
async function preparePane(name: string): Promise<{ pane: IsolatedPane; repo: string }> {
  const pane = isolatedPane(name);
  const bin = path.join(pane.root, 'fake-bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.999 (Claude Code)"; exit 0; fi\nexit 1\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  pane.env.PATH = `${bin}${path.delimiter}${pane.env.PATH}`;
  const repo = path.join(pane.root, 'repo');
  mkdirSync(repo);
  await new Promise<void>((resolve, reject) => execFile('sh', ['-c', 'git init -q -b main && echo hi > README.md && git add . && git -c user.email=qa@example.com -c user.name=qa commit -qm init'], { cwd: repo }, error => (error ? reject(error) : resolve())));
  return { pane, repo };
}

/** Finishes the first-run dialogs of a Pane with no projects. Left for later they open over the Pane, and end on Home. */
async function finishFirstRun(page: Page): Promise<void> {
  const firstRun = (title: string) => page.getByRole('dialog', { name: title });
  await firstRun('Which agent do you use?').getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 60_000 });
  await firstRun('Open your project').getByRole('button', { name: 'Skip', exact: true }).click();
  await firstRun('Take your agents with you').getByRole('button', { name: 'Skip for now', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('a browser tab zooms its page until a tall mock-up is readable, by menu, keys and pinch', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const mod = process.platform === 'darwin' ? 'meta' as const : 'control' as const;
  const { pane, repo } = await preparePane('pane-browser-zoom');
  const { server, origin } = await serve();
  const { app, page } = await launchIsolated(pane, baseURL);
  try {
    await finishFirstRun(page);
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(pane, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(pane, ['panes', 'create', '--repo', 'repo', '--name', 'mockups', '--agent', 'claude', '--tool-command', 'bash', '--focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string }> };
    const from = created.items[0];
    const browser = async (verb: string, ...args: string[]) => JSON.parse(await runpane(pane, ['browser', verb, ...args, '--json'], from));
    const url = `${origin}/`;
    await open(pane, from, url);
    const tab = page.locator('[data-browser-page-visible="true"]');
    await expect.poll(() => inPage<string>(app, url, 'document.readyState'), { timeout: 30_000 }).toBe('complete');
    await inPage(app, url, 'document.querySelector(".thumb").click()');
    await shot(app, '01-fitted-split');
    await expectZoom(tab, '100%');
    // Beside another tab, the address keeps its room.
    const address = tab.getByPlaceholder('Enter a URL (e.g. localhost:3000)');
    expect((await address.boundingBox())?.width).toBeGreaterThan(100);
    await tab.getByRole('button', { name: 'More', exact: true }).click();
    await expect(page.getByTestId('browser-zoom-out')).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    const fitted = await shown(app, url);
    expect(fitted.bottom - fitted.top).toBeLessThan(fitted.height);

    // The … menu: the picture grows, though the page fits it to the window's height.
    await zoomInTo(page, tab, ['125%', '150%', '200%', '300%', '400%', '600%']);
    const zoomed = await shown(app, url);
    expect((zoomed.bottom - zoomed.top) / (fitted.bottom - fitted.top)).toBeCloseTo(6, 1);
    // It grew about the middle of what showed, from its top.
    // Chromium rounds the view to a page pixel, 6 on screen here, and the steps must not add that up.
    expect(Math.abs((zoomed.left + zoomed.right) / 2 - zoomed.width / 2)).toBeLessThan(10);
    await shot(app, '02-zoomed-split');

    // Scrolling reaches each edge of the picture.
    const wheel = (deltaX: number, deltaY: number) => turnWheel(app, url, { deltaX: -deltaX, deltaY: -deltaY, modifiers: [] }, 12);
    await wheel(0, -600);
    await expect.poll(async () => (await shown(app, url)).top).toBeGreaterThanOrEqual(0);
    await shot(app, '03-zoomed-top');
    await wheel(0, 900);
    await expect.poll(async () => { const now = await shown(app, url); return now.bottom - now.height; }).toBeLessThanOrEqual(0);
    await shot(app, '04-zoomed-bottom');
    await wheel(-900, 0);
    await expect.poll(async () => (await shown(app, url)).left).toBeGreaterThanOrEqual(0);
    await wheel(900, 0);
    await expect.poll(async () => { const now = await shown(app, url); return now.right - now.width; }).toBeLessThanOrEqual(0);

    // An agent's click lands on its ref, and its screenshots leave the zoom alone.
    expect((await shown(app, url)).scale).toBeCloseTo(6);
    const { snapshot } = await browser('snapshot');
    const ref = /button "Next mock-up"[^\n]*\[ref=(e\d+)\]/.exec(snapshot)?.[1] ?? '';
    await browser('click', '--ref', ref);
    await expect.poll(() => inPage<string>(app, url, 'document.title')).toBe('Next pressed');
    expect((await shown(app, url)).scale).toBeCloseTo(6);
    await browser('screenshot', '--full-page');
    await expect.poll(async () => (await shown(app, url)).scale).toBeCloseTo(6);
    await expectZoom(tab, '600%');

    // Expanded, the same controls and zoom.
    await tab.getByRole('button', { name: /Expand/ }).click();
    await expect(zoomChip(tab)).toBeVisible();
    await page.waitForTimeout(600);
    await shot(app, '05-zoomed-expanded');
    await zoomChip(tab).click();
    await expectZoom(tab, '100%');
    await shot(app, '06-reset-expanded');
    await tab.getByRole('button', { name: /Collapse/ }).click();

    // The keys, with focus in the page: its zoom changes and the window's doesn't.
    const before = await windowZoom(app);
    // The person clicks in it: after the agent's click above, focus put there any other way goes back to the window.
    await evaluateInMain(app, ({ webContents }, address) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview' && contents.getURL().startsWith(address));
      for (const type of ['mouseDown', 'mouseUp'] as const) guest?.sendInputEvent({ type, x: 3, y: 3, button: 'left', clickCount: 1 });
    }, url);
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('WEBVIEW');
    await press(app, url, '=', [mod]);
    await expectZoom(tab, '125%');
    await press(app, url, '=', [mod]);
    await expectZoom(tab, '150%');
    await press(app, url, '-', [mod]);
    await expectZoom(tab, '125%');
    // With focus in its bar.
    await address.click();
    await press(app, 'window', '=', [mod]);
    await expectZoom(tab, '150%');
    await press(app, 'window', '0', [mod, 'shift']);
    await expectZoom(tab, '100%');
    expect(await windowZoom(app)).toBe(before);
    // Anywhere else they zoom Pane's window (macOS's View menu), never the page.
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    await press(app, 'window', '=', [mod]);
    if (process.platform === 'darwin') {
      await expect.poll(() => windowZoom(app)).toBe((before ?? 0) + 0.5);
      await press(app, 'window', '-', [mod]);
      await expect.poll(() => windowZoom(app)).toBe(before);
    }
    await expectZoom(tab, '100%');

    // A trackpad's pinch reaches a page as a run of wheel turns with Ctrl held. (A synthetic pinch lands on
    // Pane's window here, not on the page.) The first turn only starts Pane listening.
    await turnWheel(app, url, { deltaX: 0, deltaY: 4, modifiers: ['control'] }, 25);
    await expect.poll(async () => (await shown(app, url)).scale).toBeGreaterThan(1.5);
    await expect(zoomChip(tab)).toBeVisible();

    // A reload keeps the zoom; another tab of the same site has its own, and a new page starts at 100%.
    const kept = await zoomChip(tab).textContent();
    await tab.getByTitle('Refresh').click();
    await page.waitForTimeout(1_000);
    await expectZoom(tab, kept ?? '');
    await address.fill(`${origin}/plain`);
    await address.press('Enter');
    await expectZoom(tab, '100%');
    await zoomInTo(page, tab, ['125%']);
    await shot(app, '07-plain-page');
    await open(pane, from, `${origin}/?second`);
    await expect.poll(() => inPage<string>(app, `${origin}/?second`, 'document.readyState'), { timeout: 30_000 }).toBe('complete');
    await expectZoom(tab, '100%');
    expect(await inPage<number>(app, `${origin}/?second`, 'visualViewport.scale')).toBe(1);
  } finally {
    await app.close();
    server.close();
  }
});

/** A's remote listener on loopback, and the code B connects with (its SSH tunnel dropped: both run here). */
function connectionCode(host: IsolatedPane): string {
  const setup = execFileSync(process.execPath, [path.resolve('scripts/pane-remote-setup.js'), '--pane-dir', host.paneDir, '--label', 'Machine A', '--listen-port', '42219', '--auto-listen-port', '--prefer-tunnel', 'ssh', '--no-install-service', '--no-tailscale-serve'], { env: host.env, encoding: 'utf8' });
  const raw = /pane-remote:\/\/(\S+)/.exec(setup)?.[1];
  if (!raw) throw new Error(`no connection code in:\n${setup}`);
  const decoded = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  delete decoded.tunnel;
  return `pane-remote://${Buffer.from(JSON.stringify(decoded)).toString('base64url')}`;
}

test('a browser tab streamed from another computer zooms there, and clicks land where the person sees them', async ({ baseURL }) => {
  test.setTimeout(6 * 60_000);
  const mod = process.platform === 'darwin' ? 'meta' as const : 'control' as const;
  const { pane: host, repo } = await preparePane('zoom-a');
  const viewer = isolatedPane('zoom-b');
  const code = connectionCode(host);
  const { server, origin } = await serve();
  // Only A can load this address, so what B shows of it comes from A.
  const url = 'http://mockups.test/';
  const A = await launchIsolated(host, baseURL);
  try {
    await finishFirstRun(A.page);
    await evaluateInMain(A.app, ({ session }, proxy) => session.fromPartition('persist:pane-browser').setProxy({ proxyRules: proxy }), `http=${new URL(origin).host}`);
    await expect.poll(() => runpane(host, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(host, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(host, ['panes', 'create', '--repo', 'repo', '--name', 'mockups', '--agent', 'claude', '--tool-command', 'bash', '--focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string }> };
    const from = created.items[0];
    const browser = async (verb: string, ...args: string[]) => JSON.parse(await runpane(host, ['browser', verb, ...args, '--json'], from));
    const { tab: tabId } = await browser('open', '--url', url);
    await expect.poll(() => inPage<string>(A.app, url, 'document.readyState'), { timeout: 30_000 }).toBe('complete');
    await inPage(A.app, url, "window.clicks = []; addEventListener('click', event => clicks.push([event.clientX, event.clientY]), true); document.querySelector('.thumb').click(); clicks.length = 0");

    const B = await launchIsolated(viewer, baseURL);
    try {
      await finishFirstRun(B.page);
      await B.page.evaluate(async connection => window.electronAPI.remoteDaemon.importConnectionCode(connection, { connect: true }), code);
      await B.page.getByRole('button', { name: 'mockups', exact: true }).first().click({ timeout: 60_000 });
      // The agent works on the page, so B shows it live, and keeps showing it while the person uses it.
      const { snapshot } = await browser('snapshot');
      await browser('click', '--ref', /button "Next mock-up"[^\n]*\[ref=(e\d+)\]/.exec(snapshot)?.[1] ?? '');
      const streamed = B.page.locator(`[data-browser-streamed="${tabId}"]`);
      await expect(streamed).toBeVisible({ timeout: 60_000 });
      const canvas = streamed.locator('canvas');
      await expect.poll(() => canvas.evaluate(element => (element instanceof HTMLCanvasElement ? element.width : 0)), { timeout: 30_000 }).toBeGreaterThan(0);
      await expectZoom(streamed, '100%');
      await shot(B.app, 's1-streamed-fitted');
      await zoomInTo(B.page, streamed, ['125%', '150%', '200%', '300%', '400%', '600%'], 10_000);
      await expect.poll(async () => (await shown(A.app, url)).scale).toBeCloseTo(6);
      await expectZoom(A.page.locator('[data-browser-page-visible="true"]'), '600%');
      await B.page.waitForTimeout(1_500);
      await shot(B.app, 's2-streamed-zoomed');

      // A click on B's picture reaches the same spot of the page on A.
      await inPage(A.app, url, 'clicks.length = 0');
      const picture = await canvas.boundingBox();
      if (!picture) throw new Error('the stream has no picture');
      const points = [[0.2, 0.3], [0.75, 0.6]] as const;
      const expected = await inPage<{ width: number; height: number; left: number; top: number }>(A.app, url, '(() => { const v = visualViewport; return { width: innerWidth / v.scale, height: innerHeight / v.scale, left: v.offsetLeft, top: v.offsetTop }; })()');
      for (const [index, [x, y]] of points.entries()) {
        await B.page.mouse.click(picture.x + picture.width * x, picture.y + picture.height * y);
        await expect.poll(() => inPage<number>(A.app, url, 'clicks.length'), { timeout: 10_000 }).toBe(index + 1);
      }
      const landed = await inPage<Array<[number, number]>>(A.app, url, 'clicks');
      // Pages hear whole pixels, each 6 on screen here.
      for (const [index, [x, y]] of points.entries()) {
        expect(Math.abs(landed[index][0] - (expected.left + expected.width * x))).toBeLessThan(1.5);
        expect(Math.abs(landed[index][1] - (expected.top + expected.height * y))).toBeLessThan(1.5);
      }

      // Scrolling there moves around it, the keys zoom the page and neither window, and so does a pinch.
      await B.page.mouse.move(picture.x + picture.width / 2, picture.y + picture.height / 2);
      const top = (await shown(A.app, url)).top;
      for (let turn = 0; turn < 5; turn += 1) await B.page.mouse.wheel(0, 200);
      await expect.poll(async () => (await shown(A.app, url)).top).toBeLessThan(top - 400);
      const windows = [await windowZoom(A.app), await windowZoom(B.app)];
      await press(B.app, 'window', '-', [mod]);
      await expectZoom(streamed, '400%');
      await press(B.app, 'window', '0', [mod, 'shift']);
      await expectZoom(streamed, '100%');
      expect([await windowZoom(A.app), await windowZoom(B.app)]).toEqual(windows);
      await B.page.keyboard.down('Control');
      for (let turn = 0; turn < 20; turn += 1) await B.page.mouse.wheel(0, -4);
      await B.page.keyboard.up('Control');
      await expect.poll(async () => (await shown(A.app, url)).scale).toBeGreaterThan(1.5);
      await expect(zoomChip(streamed)).toBeVisible();

      // B leaves the tab, so the page gets its own size back, and keeps its zoom: when B returns, the
      // bar is right and a click still lands where it shows.
      await zoomChip(streamed).click();
      await expectZoom(streamed, '100%');
      await zoomInTo(B.page, streamed, ['125%', '150%', '200%'], 10_000);
      const pageWidth = () => inPage<number>(A.app, url, 'innerWidth');
      // A narrower window on B, so the page's size says whose it is.
      const own = await pageWidth();
      await evaluateInMain(B.app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('notify.html'))?.setContentSize(1_000, 700));
      await expect.poll(pageWidth, { timeout: 15_000 }).toBeLessThan(own - 50);
      const narrow = await pageWidth();
      await B.page.getByRole('button', { name: 'Home', exact: true }).first().click();
      await expect(streamed).toBeHidden();
      await expect.poll(pageWidth, { timeout: 30_000 }).toBeGreaterThan(narrow + 50);
      await expect.poll(async () => (await shown(A.app, url)).scale).toBeCloseTo(2);
      await B.page.getByRole('button', { name: 'mockups', exact: true }).first().click();
      await expect(streamed).toBeVisible({ timeout: 30_000 });
      await expectZoom(streamed, '200%');
      await expect.poll(() => canvas.evaluate(element => (element instanceof HTMLCanvasElement ? element.width : 0)), { timeout: 30_000 }).toBeGreaterThan(0);
      await B.page.waitForTimeout(1_500);
      await shot(B.app, 's3-streamed-returned');
      await inPage(A.app, url, 'clicks.length = 0');
      const back = await canvas.boundingBox();
      if (!back) throw new Error('the stream has no picture');
      const aimed = await inPage<[number, number]>(A.app, url, '(() => { const v = visualViewport; return [v.offsetLeft + innerWidth / v.scale * 0.6, v.offsetTop + innerHeight / v.scale * 0.5]; })()');
      await B.page.mouse.click(back.x + back.width * 0.6, back.y + back.height * 0.5);
      await expect.poll(() => inPage<number>(A.app, url, 'clicks.length'), { timeout: 10_000 }).toBe(1);
      const [hit] = await inPage<Array<[number, number]>>(A.app, url, 'clicks');
      expect(Math.abs(hit[0] - aimed[0])).toBeLessThan(2);
      expect(Math.abs(hit[1] - aimed[1])).toBeLessThan(2);
    } finally {
      await B.app.close();
    }
  } finally {
    await A.app.close();
    server.close();
  }
});
