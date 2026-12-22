import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { dismissDialogs, evaluateInMain, isolatedPane, launchIsolated, runpane } from './isolatedPane';

/**
 * ⌘F (Ctrl+F off macOS) on the Approvals screen of the desktop app. Keys go through Electron's
 * own input path (`sendInputEvent`: main's before-input-event, then the page), the way a keyboard
 * reaches Pane's window or a linked page's <webview>. Browser-only journeys passed while the app
 * did nothing in two places: right after opening Approvals (focus still on the sidebar), and
 * inside a linked HTML or web page, whose keys never left the page.
 */

const SHOTS = process.env.PANE_FIND_SHOTS;
const MOD = process.platform === 'darwin' ? 'meta' : 'control';

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

function write(file: string, data: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

/** One key press: to Pane's window, or to the guest page whose URL contains `guest`. */
async function press(app: ElectronApplication, key: string, modifiers: string[], guest?: string): Promise<void> {
  await evaluateInMain(app, ({ BrowserWindow, webContents }, arg) => {
    const window = BrowserWindow.getAllWindows().find(candidate => !candidate.webContents.getURL().includes('notify.html'));
    const target = arg.guest
      ? webContents.getAllWebContents().find(contents => contents.getType() === 'webview' && contents.getURL().includes(arg.guest!))
      : window?.webContents;
    if (!target) throw new Error(`no web contents for ${arg.guest ?? 'the window'}`);
    // SAFETY: the spec passes Electron modifier names.
    const modifiers = arg.modifiers as Array<'meta' | 'control' | 'shift'>;
    target.sendInputEvent({ type: 'keyDown', keyCode: arg.key, modifiers });
    target.sendInputEvent({ type: 'keyUp', keyCode: arg.key, modifiers });
  }, { key, modifiers, guest });
}

const findBar = (page: Page) => page.getByRole('search', { name: 'Find in tab' });
const findInput = (page: Page) => findBar(page).getByRole('textbox', { name: 'Find' });

/** Type `query` in the bar ⌘F opened, and check the count. */
async function search(page: Page, query: string, count: string | RegExp): Promise<void> {
  await expect(findInput(page)).toBeFocused();
  await findInput(page).fill(query);
  await expect(findBar(page)).toContainText(count);
}

async function escape(page: Page): Promise<void> {
  await findInput(page).focus();
  await page.keyboard.press('Escape');
  await expect(findBar(page)).toHaveCount(0);
}

test('Approvals in the desktop app: ⌘F after opening it, and inside a linked page and a web page', async ({ baseURL }) => {
  test.setTimeout(4 * 60_000);
  const pane = isolatedPane('approvals-find');
  const docs = path.join(pane.root, 'docs');
  write(path.join(docs, 'page.html'), '<!doctype html><html><body><h1>Linked page</h1><p>A lighthouse stands in the linked page.</p><p>A second lighthouse.</p><p>A third lighthouse.</p></body></html>');
  const server: Server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    // /own-find is a page with its own ⌘F: it notes the key in its title.
    if (request.url === '/own-find') response.end('<!doctype html><html><body><p>Own find</p><script>addEventListener("keydown", (event) => { if ((event.metaKey || event.ctrlKey) && event.key === "f") document.title = "own find"; });</script></body></html>');
    else response.end('<!doctype html><html><body><h1>Web page</h1><p>A lighthouse on the web page.</p></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  // SAFETY: a server listening on a TCP port reports an AddressInfo.
  const webUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/pr`;
  const waiting: ChildProcess[] = [];
  const { app, page } = await launchIsolated(pane, baseURL);
  try {
    await dismissDialogs(page);
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    const post = (args: string[]) => {
      // As runpane() in isolatedPane.ts: Windows cannot execute the `bin/runpane` shell shim.
      const win = process.platform === 'win32';
      const child = win
        ? spawn(process.execPath, [path.resolve('main/dist/runpane/runpane.cjs'), ...args, '--json'], { env: pane.env })
        : spawn(path.join(pane.paneDir, 'bin', 'runpane'), [...args, '--json'], { env: pane.env });
      waiting.push(child);
    };
    post(['notify', '--ui', 'approve', '--title', 'Q-12: Approve the harbour plan', '--context', 'The harbour has no tower.']);
    post(['notify', '--ui', 'options', '--title', 'Q-11: Pick the lighthouse colour', '--context', 'The lighthouse needs a colour before the build.',
      '--choices', '[{"label":"Red","detail":"Paints it red.","recommended":true},{"label":"White","detail":"Paints it white."}]',
      '--links', JSON.stringify([{ label: 'Page', path: path.join(docs, 'page.html') }, { label: 'Web', url: webUrl }])]);
    // Not on macOS, where window focus would activate the test Pane over the person's app.
    await evaluateInMain(app, ({ BrowserWindow }) => {
      if (process.platform !== 'darwin') BrowserWindow.getAllWindows().find(candidate => !candidate.webContents.getURL().includes('notify.html'))?.focus();
    });

    // Right after opening Approvals: focus is still on its sidebar button.
    // First-run dialogs can open late on a busy machine: dismiss them until Approvals takes the click.
    await expect(async () => {
      await dismissDialogs(page);
      // A second click would close Approvals again.
      if (await page.getByTestId('approvals-nav').getAttribute('aria-pressed') !== 'true') await page.getByTestId('approvals-nav').click({ timeout: 3_000 });
      await expect(page.getByText('Q-11: Pick the lighthouse colour').first()).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 90_000 });
    await page.getByText('Q-11: Pick the lighthouse colour').first().click();
    await page.getByTestId('approvals-nav').focus();
    await expect(page.getByTestId('approval-title')).toHaveText('Q-11: Pick the lighthouse colour');
    await press(app, 'f', [MOD]);
    // The list row, the title and the subtitle.
    await search(page, 'lighthouse', '1 of 3');
    await shot(page, 'after-opening');
    // Esc gives focus back to the sidebar button ⌘F came from.
    await escape(page);
    await expect(page.getByTestId('approvals-nav')).toBeFocused();
    await press(app, 'f', [MOD]);
    await expect(findInput(page)).toBeFocused();
    // Another card with the bar open: searched again.
    await page.getByText('Q-12: Approve the harbour plan').first().click();
    await expect(page.getByTestId('approval-title')).toHaveText('Q-12: Approve the harbour plan');
    await expect(findBar(page)).toContainText('1 of 1');
    await escape(page);
    await page.getByText('Q-11: Pick the lighthouse colour').first().click();

    // Inside the linked HTML page (a <webview> at its own pane-page:// address, D-680): ⌘F, then ⌘G from the page itself.
    await page.getByRole('tab', { name: /^Files/ }).click();
    await page.getByTestId('approval-reference').filter({ hasText: /^Page/ }).click();
    const webview = page.getByTestId('linked-webview');
    await expect(webview).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => evaluateInMain(app, ({ webContents }) => webContents.getAllWebContents()
      .some(contents => contents.getType() === 'webview' && contents.getURL().startsWith('pane-page://') && !contents.isLoading())), { timeout: 20_000 }).toBe(true);
    await webview.click();
    await press(app, 'f', [MOD], 'pane-page://');
    await search(page, 'lighthouse', '1 of 3');
    await shot(page, 'linked-page');
    // A click in the page moves where find starts (Chromium's own rule): from the top, the first
    // ⌘G lands on the first match and the next one steps on.
    await webview.click({ position: { x: 4, y: 4 } });
    await press(app, 'g', [MOD], 'pane-page://');
    await expect(findBar(page)).toContainText('1 of 3');
    await press(app, 'g', [MOD], 'pane-page://');
    await expect(findBar(page)).toContainText('2 of 3');
    await press(app, 'g', [MOD, 'shift'], 'pane-page://');
    await expect(findBar(page)).toContainText('1 of 3');
    // Esc in the page closes the bar first (an expanded page would otherwise collapse).
    await press(app, 'Escape', [], 'pane-page://');
    await expect(findBar(page)).toHaveCount(0);
    await expect(webview).toBeFocused();
    // Esc from the bar gives focus back to the page ⌘F came from.
    await press(app, 'f', [MOD], 'pane-page://');
    await expect(findInput(page)).toBeFocused();
    await escape(page);
    await expect(webview).toBeFocused();
    // The bar owns Esc while it is open, whatever is typed in it: blank, or cleared.
    for (const query of ['', 'light']) {
      await press(app, 'f', [MOD], 'pane-page://');
      await findInput(page).fill(query);
      await findInput(page).fill('');
      await webview.click({ position: { x: 4, y: 4 } });
      await press(app, 'Escape', [], 'pane-page://');
      await expect(findBar(page)).toHaveCount(0);
    }

    // Inside a web page (a PR page, say).
    await page.getByRole('tab', { name: /^Files/ }).click();
    await page.getByTestId('approval-reference').filter({ hasText: /^Web/ }).click();
    await expect.poll(() => evaluateInMain(app, ({ webContents }) => webContents.getAllWebContents()
      .some(contents => contents.getType() === 'webview' && contents.getURL().includes('/pr') && !contents.isLoading())), { timeout: 20_000 }).toBe(true);
    await page.getByTestId('linked-webview').click();
    await press(app, 'f', [MOD], '/pr');
    await search(page, 'lighthouse', '1 of 1');
    await shot(page, 'web-page');
    await escape(page);

    // A page outside every searchable surface (an attachment, say) keeps its own ⌘F.
    await page.evaluate((src) => {
      const guest = document.createElement('webview');
      guest.setAttribute('src', src);
      guest.setAttribute('data-find-webview', '');
      guest.setAttribute('data-testid', 'outside-webview');
      guest.style.cssText = 'position:fixed;left:0;bottom:0;width:300px;height:120px;z-index:9999';
      document.body.appendChild(guest);
    }, `${webUrl.replace('/pr', '/own-find')}`);
    await expect.poll(() => evaluateInMain(app, ({ webContents }) => webContents.getAllWebContents()
      .some(contents => contents.getType() === 'webview' && contents.getURL().includes('/own-find') && !contents.isLoading())), { timeout: 20_000 }).toBe(true);
    await page.getByTestId('outside-webview').click();
    await press(app, 'f', [MOD], '/own-find');
    await expect.poll(() => evaluateInMain(app, ({ webContents }) => webContents.getAllWebContents()
      .find(contents => contents.getURL().includes('/own-find'))?.executeJavaScript('document.title'))).toBe('own find');
    await expect(findBar(page)).toHaveCount(0);
  } finally {
    for (const child of waiting) child.kill();
    server.close();
    await app.close();
    rmSync(pane.root, { recursive: true, force: true });
  }
});
