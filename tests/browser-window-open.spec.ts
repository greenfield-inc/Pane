import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { tinyPdf } from './fixtures/tinyPdf';
import { dismissDialogs, evaluateInMain, isolatedPane, launchIsolated, runpane } from './isolatedPane';

// A site that opens its print view with window.open holds a real window, as in Chrome, and the person
// or the agent prints and closes the tab it became. In a real, isolated Pane.

const run = promisify(execFile);

declare global {
  /** In the app's main process: the address of each page asked to print, in order. */
  var __prints: string[] | undefined;
}

test('a page keeps the window it opens, and its tab prints and closes', async ({ baseURL }, testInfo) => {
  test.setTimeout(300_000);
  const pane = isolatedPane('pane-browser-window-open');
  const repo = path.join(pane.root, 'repo');
  mkdirSync(repo);
  await run('sh', ['-c', 'git init -q -b main && echo hi > README.md && git add . && git -c user.email=qa@example.com -c user.name=qa commit -qm init'], { cwd: repo });
  const referrers = new Map<string, string | undefined>();
  let other = '';
  const server = createServer((request, response) => {
    const at = request.url ?? '/';
    referrers.set(at, request.headers.referer);
    if (at === '/receipt.pdf') { response.writeHead(200, { 'content-type': 'application/pdf' }).end(tinyPdf(['Receipt'])); return; }
    response.setHeader('content-type', 'text/html');
    if (at === '/shop' || at === '/frame') {
      response.end(`<!doctype html><title>Shop</title><style>button { position: absolute; left: 0; top: 0; width: 200px; height: 80px }</style>
        <button onclick="globalThis.receipt = window.open('${other}/receipt', 'receipt')">Print confirmation</button>
        <a id="link" href="${other}/linked" target="_blank">Terms</a><script>addEventListener('message', event => { globalThis.heard = event.data; });</script>
        ${at === '/shop' ? `<iframe src="${other}/frame" style="position:absolute;top:200px"></iframe>` : ''}`);
      return;
    }
    response.end(`<!doctype html><title>${at}</title><p>${at}<script>globalThis.linked = opener !== null; opener?.postMessage('${at} ready', '*');</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '0.0.0.0', resolve));
  // SAFETY: a server listening on a TCP port reports an AddressInfo.
  const { port } = server.address() as AddressInfo;
  const site = `http://localhost:${port}`;
  other = `http://127.0.0.1:${port}`;
  const { app, page } = await launchIsolated(pane, baseURL);
  /** Runs `code` in the page at `url`, or in the frame inside it, with a click's permission to open windows. */
  const inPage = <T>(url: string, code: string, frame = false): Promise<T> => evaluateInMain(app, ({ webContents }, [url, code, frame]) => {
    const main = webContents.getAllWebContents().find(contents => contents.getURL() === url)?.mainFrame;
    if (!main) throw new Error(`no page at ${url}`);
    return (frame ? main.frames[0] : main).executeJavaScript(code, true);
  }, [url, code, frame] as const);
  const inShop = <T>(code: string, frame = false) => inPage<T>(`${site}/shop`, code, frame);
  /** Presses the shop's button, or a key in the page at `url`, as the person's mouse and keyboard do. */
  const clickShop = () => evaluateInMain(app, ({ webContents }, url) => {
    const shop = webContents.getAllWebContents().find(contents => contents.getURL() === url);
    for (const type of ['mouseDown', 'mouseUp'] as const) shop?.sendInputEvent({ type, x: 20, y: 20, button: 'left', clickCount: 1 });
  }, `${site}/shop`);
  const pressPrint = async (url: string) => {
    await evaluateInMain(app, ({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find(candidate => candidate.getURL() === url);
      for (const type of ['mouseDown', 'mouseUp'] as const) contents?.sendInputEvent({ type, x: 200, y: 500, button: 'left', clickCount: 1 });
    }, url);
    await expect.poll(() => evaluateInMain(app, ({ webContents }, url) => Boolean(webContents.getAllWebContents().find(candidate => candidate.getURL() === url)?.focusedFrame), url), { message: 'the page has focus' }).toBe(true);
    await evaluateInMain(app, ({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find(candidate => candidate.getURL() === url);
      for (const type of ['keyDown', 'keyUp'] as const) contents?.sendInputEvent({ type, keyCode: 'P', modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] });
    }, url);
  };
  /** Every page prints into this list instead of the computer's dialog, which no test can answer. */
  const watchPrints = () => evaluateInMain(app, ({ webContents }) => {
    for (const contents of webContents.getAllWebContents()) {
      contents.print = (_options, done) => { (globalThis.__prints ??= []).push(contents.getURL()); done?.(false, 'Print job canceled'); };
    }
  });
  const prints = () => evaluateInMain(app, () => globalThis.__prints?.splice(0) ?? []);
  const windows = () => evaluateInMain(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(window => window.isVisible()).length);
  try {
    await dismissDialogs(page);
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(pane, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(pane, ['panes', 'create', '--repo', 'repo', '--name', 'window-open', '--agent', 'claude', '--tool-command', 'bash', '--focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string }> };
    const agent = created.items[0];
    // SAFETY: `runpane browser open --json` prints the tab it opened.
    const { tab: shop } = JSON.parse(await runpane(pane, ['browser', 'open', '--url', `${site}/shop`, '--json'], agent)) as { tab: string };
    await page.getByRole('button', { name: 'window-open', exact: true }).first().click();
    const shopView = page.locator(`[data-browser-page="${shop}"][data-browser-page-visible="true"] webview`);
    await expect(shopView).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => inShop('document.readyState')).toBe('complete');
    /** The Pane's browser tabs as the agent sees them. */
    const tabs = async () => {
      // SAFETY: `browser tabs --json` prints each tab with these fields.
      const listed = JSON.parse(await runpane(pane, ['browser', 'tabs', '--json'], agent)) as { tabs: Array<{ id: string; url: string; openedBy: string }> };
      return listed.tabs;
    };
    const tabAt = async (url: string) => {
      await expect.poll(async () => (await tabs()).filter(tab => tab.url === url).length, { message: `one tab at ${url}`, timeout: 15_000 }).toBe(1);
      const tab = (await tabs()).find(candidate => candidate.url === url);
      if (!tab) throw new Error(`no tab at ${url}`);
      return tab;
    };
    const inFront = (tab: string) => page.locator(`[data-browser-page="${tab}"][data-browser-page-visible="true"]`);
    const picture = (tab: string) => page.locator(`[data-browser-streamed="${tab}"] canvas`);
    const close = (tab: string) => page.evaluate(id => window.electronAPI.panels.deletePanel(id), tab);
    const showShop = async () => { await page.locator(`[data-panel-id="${shop}"]`).first().click(); await expect(inFront(shop)).toBeVisible(); };
    const choosePrint = async (tab: string) => {
      await inFront(tab).getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Print…' }).click();
    };
    const visible = await windows();

    // The person's click: the site holds the window, and the tab is in front.
    await clickShop();
    const receipt = await tabAt(`${other}/receipt`);
    await expect(inFront(receipt.id)).toBeVisible({ timeout: 15_000 });
    expect(await inShop('receipt !== null && receipt.closed === false'), 'the site holds its window').toBe(true);
    await expect(picture(receipt.id)).toBeVisible({ timeout: 30_000 });
    expect.soft(receipt.openedBy, 'the person\'s click opened it').toBe('person');
    expect.soft(await inShop('heard'), 'postMessage reaches the opener').toBe('/receipt ready');
    expect.soft(await inPage(`${other}/receipt`, 'linked'), 'opener').toBe(true);
    expect.soft(await inShop('receipt.focus(), true'), 'focus() does not throw').toBe(true);
    expect.soft(referrers.get('/receipt')).toBe(`${site}/`);
    expect.soft(await windows(), 'a tab, not a window').toBe(visible);
    await page.screenshot({ path: testInfo.outputPath('receipt-tab.png') });

    // Opened again by name: the same tab comes back to the front.
    await showShop();
    await clickShop();
    await expect(inFront(receipt.id)).toBeVisible({ timeout: 15_000 });
    await tabAt(`${other}/receipt`);

    // An agent can't close the person's tab; the person can, and the site sees it closed.
    await expect(runpane(pane, ['browser', 'close', '--tab', receipt.id, '--json'], agent)).rejects.toThrow('was opened by the person');
    // Prints from the menu, and by the key while the drawn page has focus.
    await watchPrints();
    await choosePrint(receipt.id);
    await expect.poll(prints).toEqual([`${other}/receipt`]);
    await picture(receipt.id).click();
    await evaluateInMain(app, ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(candidate => candidate.isVisible());
      for (const type of ['keyDown', 'keyUp'] as const) window?.webContents.sendInputEvent({ type, keyCode: 'P', modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] });
    });
    await expect.poll(prints).toEqual([`${other}/receipt`]);
    // An app link asks here as in an ordinary tab, from the page itself and from a window it opens.
    const appQuestion = inFront(receipt.id).getByText(/This page wants to open/);
    for (const ask of [`location.href = 'zoommtg://meet.example/join'`, `void window.open('slack://open')`]) {
      await inPage(`${other}/receipt`, ask);
      await expect(appQuestion).toBeVisible({ timeout: 15_000 });
      await inFront(receipt.id).getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(appQuestion).toHaveCount(0);
    }

    // The drawn page gets the keys an editor needs, as in an ordinary tab, and a pasted image.
    await inPage(`${other}/receipt`, `globalThis.keys = ''; globalThis.pasted = '';
      document.body.innerHTML = '<div id="editor" contenteditable style="height:300px">word</div>'; document.getElementById('editor').focus();
      addEventListener('keydown', event => { if (event.key.length === 1) keys += event.key.toLowerCase(); });
      addEventListener('paste', event => { pasted = [...event.clipboardData.files].map(file => file.type).join(); }); true`);
    await picture(receipt.id).click({ position: { x: 60, y: 40 } });
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    for (const key of ['i', 's', 'u']) await page.keyboard.press(`${mod}+${key}`);
    await expect.poll(() => inPage(`${other}/receipt`, 'keys')).toBe('isu');
    await evaluateInMain(app, ({ clipboard, nativeImage }) => clipboard.writeImage(nativeImage.createFromBitmap(Buffer.alloc(16, 255), { width: 2, height: 2 })));
    await inFront(receipt.id).getByLabel('Type into the page').evaluate((field) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File(['picture'], 'picture.png', { type: 'image/png' }));
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    await expect.poll(() => inPage(`${other}/receipt`, 'pasted')).toBe('image/png');
    await close(receipt.id);
    await expect.poll(() => inShop('receipt.closed')).toBe(true);

    // The site closes its own window, opened without a name and from another site's frame.
    for (const frame of [false, true]) {
      const from = frame ? 'frame' : 'page';
      expect.soft(await inShop(`(globalThis.view = open('${other}/${from}-view')) !== null && !view.closed`, frame), from).toBe(true);
      await tabAt(`${other}/${from}-view`);
      await inShop('view.close()', frame);
      await expect.poll(() => inShop('view.closed', frame)).toBe(true);
      await expect.poll(async () => (await tabs()).some(tab => tab.url === `${other}/${from}-view`)).toBe(false);
    }

    // A PDF shows, and prints from the menu and by the key.
    await showShop();
    expect.soft(await inShop(`(globalThis.pdf = open('/receipt.pdf')) !== null && !pdf.closed`)).toBe(true);
    const pdf = await tabAt(`${site}/receipt.pdf`);
    await expect(picture(pdf.id)).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => evaluateInMain(app, ({ webContents }, url) => webContents.getAllWebContents().find(contents => contents.getURL() === url)?.mainFrame.framesInSubtree.some(frame => frame.url.startsWith('chrome-extension:')), `${site}/receipt.pdf`), { message: 'the PDF viewer runs', timeout: 15_000 }).toBe(true);
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: testInfo.outputPath('pdf-tab.png') });
    await watchPrints();
    await choosePrint(pdf.id);
    await expect.poll(prints).toEqual([`${site}/receipt.pdf`]);

    // An ordinary tab: from the menu, and by the key unless the page prints its own way.
    await showShop();
    await choosePrint(shop);
    await expect.poll(prints).toEqual([`${site}/shop`]);
    await pressPrint(`${site}/shop`);
    await expect.poll(prints).toEqual([`${site}/shop`]);
    await inShop(`addEventListener('keydown', event => { globalThis.own = event.key; event.preventDefault(); }, { once: true })`);
    await pressPrint(`${site}/shop`);
    await expect.poll(() => inShop('globalThis.own?.toLowerCase()')).toBe('p');
    await page.waitForTimeout(500);
    expect.soft(await prints(), 'the page took the key').toEqual([]);

    // noopener and noreferrer give no window, and a link is an ordinary tab in front.
    for (const given of ['noopener', 'noreferrer']) {
      expect.soft(await inShop(`open('${other}/${given}', '_blank', '${given}') === null`), given).toBe(true);
      await expect.poll(async () => (await tabs()).some(tab => tab.url === `${other}/${given}`), { timeout: 15_000 }).toBe(true);
    }
    await showShop();
    await inShop(`document.getElementById('link').click()`);
    const link = await tabAt(`${other}/linked`);
    await expect.soft(inFront(link.id).locator('webview'), 'a link opens in front').toBeVisible({ timeout: 15_000 });
    await expect.poll(() => inPage(`${other}/linked`, 'globalThis.linked').catch(() => undefined)).toBe(false);

    // What the agent's own call opens is the agent's, link or window, and it may close it.
    // A click of the person's counts as theirs for a few seconds.
    await page.waitForTimeout(7_000);
    await runpane(pane, ['browser', 'evaluate', '--tab', shop, '--expression', `Boolean(open('${other}/agents'))`, '--json'], agent);
    const agents = await tabAt(`${other}/agents`);
    expect(agents.openedBy).toBe('you');
    await runpane(pane, ['browser', 'close', '--tab', agents.id, '--json'], agent);
    await runpane(pane, ['browser', 'evaluate', '--tab', shop, '--expression', `document.getElementById('link').click()`, '--json'], agent);
    await expect.poll(async () => (await tabs()).filter(tab => tab.url === `${other}/linked`).map(tab => tab.openedBy).sort(), { timeout: 15_000 }).toEqual(['person', 'you']);

    // The key on a PDF in an ordinary tab, whose viewer never says whether it used it.
    await close(pdf.id);
    await showShop();
    await inShop(`location.href = '/receipt.pdf'`);
    const viewer = () => evaluateInMain(app, ({ webContents }, url) => webContents.getAllWebContents().find(contents => contents.getURL() === url)?.mainFrame.framesInSubtree.some(frame => frame.url.startsWith('chrome-extension:')), `${site}/receipt.pdf`);
    await expect.poll(viewer, { timeout: 15_000 }).toBe(true);
    await page.waitForTimeout(1_500);
    await pressPrint(`${site}/receipt.pdf`);
    await expect.poll(prints).toEqual([`${site}/receipt.pdf`]);
  } finally {
    await app.close().catch(() => undefined);
    server.close();
  }
});
