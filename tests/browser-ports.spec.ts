import { expect, test, type Page } from '@playwright/test';
import { bundleFixture } from './fixtures/bundle';
import type { ListeningPortsSnapshot } from '../shared/types/listeningPorts';

const snapshot = (...ports: number[]): ListeningPortsSnapshot => ({
  host: 'devbox',
  ports: ports.map(port => ({ port, pid: port, process: 'node', group: 'other', kind: 'web' })),
});

async function openBrowserPanel(page: Page, url = '', shown?: 'live' | 'offersLive'): Promise<void> {
  const fixture = await bundleFixture('browser-ports');
  // A real origin: the panel's stores read localStorage, which about:blank denies.
  await page.route('https://pane.test/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root" style="height: 100vh"></div>' }));
  await page.goto(`https://pane.test/#${new URLSearchParams({ url, ...(shown && { [shown]: '1' }) })}`);
  await page.addScriptTag({ content: fixture });
}

/** Sends a guest event to the tab's `<webview>` once the panel listens for it, the guest now reporting `url`. */
async function guestEvent(page: Page, type: string, url: string, { canGoBack, fields = {} }: { canGoBack?: boolean; fields?: { isMainFrame: boolean; errorCode: number; errorDescription: string } } = {}): Promise<void> {
  const webview = page.locator('webview');
  await expect.poll(() => webview.evaluate((element, event) => window.portsTest.listensTo(element, event), type)).toBe(true);
  await webview.evaluate((element, event) => {
    Object.assign(element, { getURL: () => event.url });
    if (event.canGoBack !== undefined) Object.assign(element, { canGoBack: () => event.canGoBack, canGoForward: () => false });
    element.dispatchEvent(Object.assign(new Event(event.type), event.fields));
  }, { type, url, canGoBack, fields });
}

const answerPortsList = (page: Page, ports: ListeningPortsSnapshot) => page.evaluate(value => window.portsTest.answerPortsList(value), ports);
const answerConnectionState = (page: Page, mode: 'local' | 'remote') => page.evaluate(value => window.portsTest.answerConnectionState(value), mode);
const emitPorts = (page: Page, ports: ListeningPortsSnapshot) => page.evaluate(value => window.portsTest.emitPorts(value), ports);
const loadConfig = (page: Page, mode: 'local' | 'remote') => page.evaluate(value => window.portsTest.loadConfig(value), mode);

/** Opens the bar's … menu. */
async function openMore(page: Page) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  return page.getByRole('menu', { name: 'More' });
}
/** Opens the ports from the … menu. */
async function openAllPorts(page: Page): Promise<void> {
  await (await openMore(page)).getByRole('menuitem', { name: 'Ports' }).click();
}
/** Rows take a press once the list has stopped changing. */
const settled = (page: Page) => page.waitForTimeout(300);
const address = (page: Page) => page.getByRole('textbox', { name: 'Address' });
/** The short address over the resting field. */
const shortAddress = (page: Page) => page.getByTestId('browser-address');

test('ports open only once this computer is known to be the host', async ({ page }) => {
  await openBrowserPanel(page);
  await answerPortsList(page, snapshot(5173));

  await expect(page.getByText('5173')).toBeVisible();
  await expect(page.getByTitle('Open localhost:5173')).toHaveCount(0);

  await answerConnectionState(page, 'local');
  await expect(page.getByTitle('Open localhost:5173')).toBeVisible();
});

test('ports stay closed on a remote desktop', async ({ page }) => {
  await openBrowserPanel(page);
  await answerPortsList(page, snapshot(5173));
  await answerConnectionState(page, 'remote');

  await expect(page.getByText("These ports are on devbox, so this computer can't open them.")).toBeVisible();
  await expect(page.getByTitle('Open localhost:5173')).toHaveCount(0);
});

test('a late list reply does not replace a newer port change', async ({ page }) => {
  await openBrowserPanel(page);
  await answerConnectionState(page, 'local');
  await emitPorts(page, snapshot(5174));
  await expect(page.getByTitle('Open localhost:5174')).toBeVisible();

  await answerPortsList(page, snapshot(5173));
  // Give the late reply time to render if it were going to.
  await page.waitForTimeout(200);
  await expect(page.getByTitle('Open localhost:5174')).toBeVisible();
  await expect(page.getByText('5173')).toHaveCount(0);
});

test('opening the Ports menu lists a port that started after the tab opened', async ({ page }) => {
  await openBrowserPanel(page, 'http://localhost:5173');
  await answerConnectionState(page, 'local');
  await answerPortsList(page, snapshot(5173));
  await openAllPorts(page);
  await answerPortsList(page, snapshot(5173, 5175));
  await expect(page.getByTitle('Open localhost:5175')).toBeVisible();
});

test('an open Ports list shows a port that started elsewhere within a minute', async ({ page }) => {
  await page.clock.install();
  await openBrowserPanel(page, 'http://localhost:5173');
  await answerConnectionState(page, 'local');
  await answerPortsList(page, snapshot(5173));
  await openAllPorts(page);
  await answerPortsList(page, snapshot(5173));
  await expect(page.getByTitle('Open localhost:5173')).toBeVisible();

  await answerPortsList(page, snapshot(5173, 5175));
  await page.clock.fastForward(60_000);
  await expect(page.getByTitle('Open localhost:5175')).toBeVisible();
});

test('an open browser tab reads ports again when the window comes back on screen', async ({ page }) => {
  await openBrowserPanel(page, 'http://localhost:5173');
  await answerConnectionState(page, 'local');
  await answerPortsList(page, snapshot(5173));
  await openAllPorts(page);
  await answerPortsList(page, snapshot(5173));
  await expect(page.getByTitle('Open localhost:5173')).toBeVisible();

  await answerPortsList(page, snapshot(5173, 5175));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTitle('Open localhost:5175')).toBeVisible();
});

test('a Ports list that stays open has other programs\' ports checked only while the window has focus', async ({ page }) => {
  await page.clock.install();
  await openBrowserPanel(page);
  await answerConnectionState(page, 'local');
  await answerPortsList(page, snapshot(5173));
  await expect(page.getByTitle('Open localhost:5173')).toBeVisible();
  const asks = () => page.evaluate(() => window.portsTest.portsAsks);
  expect(await asks()).toEqual(['all']);

  // The person signs in to another program, with Pane still on screen beside it.
  await page.evaluate(() => { document.hasFocus = () => false; });
  await page.clock.fastForward(60_000);
  expect(await asks()).toEqual(['all', 'read']);

  await page.evaluate(() => {
    document.hasFocus = () => true;
    window.dispatchEvent(new Event('focus'));
  });
  expect(await asks()).toEqual(['all', 'read', 'all']);
  await page.clock.fastForward(60_000);
  expect(await asks()).toEqual(['all', 'read', 'all', 'all']);
});

for (const [list, url] of [['the list of a new tab', ''], ['the open Ports menu', 'http://localhost:5173']]) {
  test(`a server that starts while ${list} is on screen can be opened at once`, async ({ page }) => {
    await openBrowserPanel(page, url);
    await answerConnectionState(page, 'local');
    await answerPortsList(page, snapshot(5173));
    if (url) {
      await openAllPorts(page);
      await answerPortsList(page, snapshot(5173));
    }
    await expect(page.getByTitle('Open localhost:5173')).toBeVisible();
    const asks = () => page.evaluate(() => window.portsTest.portsAsks);
    const before = url ? ['read', 'all'] : ['all'];
    await expect.poll(asks).toEqual(before);

    const started: ListeningPortsSnapshot = { host: 'devbox', ports: [...snapshot(5173).ports, { port: 5175, pid: 5175, process: 'node', group: 'other', kind: 'tcp', unasked: true }] };
    await emitPorts(page, started);
    await expect.poll(asks).toEqual([...before, 'all']);
    await answerPortsList(page, snapshot(5173, 5175));
    await expect(page.getByTitle('Open localhost:5175')).toBeVisible();

    // A sign-in's port stays unchecked: it is asked for once, not at every change.
    const signIn = { port: 8085, pid: 8085, process: 'python', group: 'pane-terminal', kind: 'tcp', unasked: true } as const;
    const withSignIn: ListeningPortsSnapshot = { host: 'devbox', ports: [signIn, ...snapshot(5173, 5175).ports] };
    await emitPorts(page, withSignIn);
    await expect.poll(asks).toEqual([...before, 'all', 'all']);
    await answerPortsList(page, withSignIn);
    await emitPorts(page, { host: 'devbox', ports: [signIn, ...snapshot(5173).ports] });
    await expect(page.getByTitle('Open localhost:5175')).toHaveCount(0);
    expect(await asks()).toEqual([...before, 'all', 'all']);
  });
}

test('the Ports menu works from the keyboard', async ({ page }) => {
  await openBrowserPanel(page, 'http://localhost:5173');
  await answerConnectionState(page, 'local');
  await answerPortsList(page, snapshot(5173, 5174));
  const trigger = page.getByRole('button', { name: 'More', exact: true });

  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Copy address' })).toBeFocused();
  while (!(await page.getByRole('menuitem', { name: 'Ports' }).evaluate(item => item === document.activeElement))) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByTitle('Open localhost:5173')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTitle('Open localhost:5174')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTitle('Open localhost:5174')).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test.describe('a remote desktop loading a host page', () => {
  const tunnelled = (localPort: number): ListeningPortsSnapshot => ({
    host: 'devbox',
    ports: [{ port: 5173, pid: 5173, process: 'node', group: 'other', kind: 'web', localPort }],
  });
  const page5173 = 'http://localhost:5173/app';

  test('waits for the host\'s ports, then loads the tunnelled port marked with the host', async ({ page }) => {
    await openBrowserPanel(page, page5173);
    await loadConfig(page, 'remote');
    await expect(page.getByText("Connecting to the host's ports…")).toBeVisible();
    await expect(page.locator('webview')).toHaveCount(0);

    await answerPortsList(page, tunnelled(5174));
    await expect(page.locator('webview')).toHaveAttribute('src', 'http://localhost:5174/app');
    await expect(page.getByText('on devbox')).toBeVisible();
  });

  test('never loads this computer\'s own port for a host port without a tunnel', async ({ page }) => {
    await openBrowserPanel(page, page5173);
    await loadConfig(page, 'remote');
    await answerPortsList(page, snapshot(5173));

    await expect(page.getByText("Port 5173 on devbox isn't reachable from this computer.")).toBeVisible();
    await expect(page.locator('webview')).toHaveCount(0);
  });

  test('unloads the page while the host stops listening, and loads it again when the port returns', async ({ page }) => {
    await openBrowserPanel(page, page5173);
    await loadConfig(page, 'remote');
    await answerPortsList(page, tunnelled(5174));
    await expect(page.locator('webview')).toHaveAttribute('src', 'http://localhost:5174/app');

    await emitPorts(page, { host: 'devbox', ports: [] });
    await expect(page.getByText("The host isn't listing it right now.", { exact: false })).toBeVisible();
    await expect(page.locator('webview')).toHaveCount(0);

    await emitPorts(page, tunnelled(5175));
    await expect(page.locator('webview')).toHaveAttribute('src', 'http://localhost:5175/app');
  });

  test('loads the URL as it is from a host too old to list ports', async ({ page }) => {
    await openBrowserPanel(page, page5173);
    await loadConfig(page, 'remote');
    await answerPortsList(page, { host: 'old host', ports: [], unsupportedHost: true });

    await expect(page.locator('webview')).toHaveAttribute('src', page5173);
    await expect(page.getByText('on old host')).toHaveCount(0);
  });
});

test('a page that loads after its skeleton shows still follows the page\'s own navigation', async ({ page }) => {
  await openBrowserPanel(page, 'http://localhost:5173/login');
  await expect(page.locator('[data-skeleton="visible"]')).toBeAttached();
  await loadConfig(page, 'local');

  await guestEvent(page, 'did-navigate', 'http://localhost:5173/settings', { canGoBack: true });
  await expect(page.getByPlaceholder('Enter a URL (e.g. localhost:3000)')).toHaveValue('http://localhost:5173/settings');
  await expect(page.getByTitle('Back')).toBeEnabled();
});

test('Open in your browser hands the tab\'s address to the OS, and says why when it cannot', async ({ page }) => {
  await openBrowserPanel(page, 'http://localhost:5173/login');
  await loadConfig(page, 'local');
  const open = { click: async () => (await openMore(page)).getByRole('menuitem', { name: 'Open in your browser' }).click() };

  await open.click();
  await expect.poll(() => page.evaluate(() => window.portsTest.openedExternally)).toEqual(['http://localhost:5173/login']);

  // A link clicked inside the page moves the tab without a new address being typed.
  await guestEvent(page, 'did-navigate', 'http://localhost:5173/settings', { canGoBack: true });
  await open.click();
  await expect.poll(() => page.evaluate(() => window.portsTest.openedExternally.at(-1))).toBe('http://localhost:5173/settings');

  // A page that fails to load never sends did-navigate, but the tab shows its address.
  await guestEvent(page, 'did-fail-load', 'http://localhost:5174/', { fields: { isMainFrame: true, errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED' } });
  await open.click();
  await expect.poll(() => page.evaluate(() => window.portsTest.openedExternally.at(-1))).toBe('http://localhost:5174/');

  await page.evaluate(() => { window.portsTest.openExternalError = 'That port on the host is not reachable from this computer right now.'; });
  await open.click();
  await expect(page.getByText('That port on the host is not reachable from this computer right now.')).toBeVisible();
});

test('Open in your browser opens a local .html page, and says why when it cannot', async ({ page }) => {
  await openBrowserPanel(page, 'file:///Users/me/status.html');
  await loadConfig(page, 'local');

  await (await openMore(page)).getByRole('menuitem', { name: 'Open in your browser' }).click();
  await expect.poll(() => page.evaluate(() => window.portsTest.openedLocally)).toEqual(['file:///Users/me/status.html browser-1']);

  await guestEvent(page, 'did-navigate', 'file:///Users/me/notes.txt', { canGoBack: true });
  await (await openMore(page)).getByRole('menuitem', { name: "Can't open: Only .html and .htm files open in your browser" }).click();
  await expect(page.getByText("Pane can't open this page in your browser: Only .html and .htm files open in your browser.")).toBeVisible();

  await guestEvent(page, 'did-navigate', 'file://server/share/page.html');
  await (await openMore(page)).getByRole('menuitem', { name: "Can't open: This file is on server, not this computer" }).click();
  await expect(page.getByText("Pane can't open this page in your browser: This file is on server, not this computer.")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.portsTest.openedLocally)).toHaveLength(1);
});

test('on a remote desktop, Open in your browser opens the host\'s .html page through its tab', async ({ page }) => {
  await openBrowserPanel(page, 'file:///Users/me/session/index.html');
  await loadConfig(page, 'remote');
  await answerPortsList(page, snapshot());

  await page.evaluate(() => window.portsTest.holdLocalOpens());
  await (await openMore(page)).getByRole('menuitem', { name: 'Open in your browser' }).click();
  await expect.poll(() => page.evaluate(() => window.portsTest.openedLocally)).toEqual(['file:///Users/me/session/index.html browser-1']);

  // Copying the page from the host takes a while: a second click waits for the first instead of opening another copy.
  await (await openMore(page)).getByRole('menuitem', { name: 'Opening in your browser…' }).click();
  await page.evaluate(() => window.portsTest.finishLocalOpen?.());
  await expect((await openMore(page)).getByRole('menuitem', { name: 'Open in your browser' })).toBeVisible();
  expect(await page.evaluate(() => window.portsTest.openedLocally)).toHaveLength(1);
});

test('on a remote desktop, Open in your browser waits for a forwarded port', async ({ page }) => {
  await openBrowserPanel(page, 'http://localhost:5173/');
  await loadConfig(page, 'remote');
  await answerPortsList(page, snapshot(5173));
  await (await openMore(page)).getByRole('menuitem', { name: "Can't open: Port 5173 on devbox isn't forwarded to this computer" }).click();
  await expect(page.getByText("Pane can't open this page in your browser: Port 5173 on devbox isn't forwarded to this computer.")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.portsTest.openedExternally)).toEqual([]);

  await emitPorts(page, { host: 'devbox', ports: [{ port: 5173, localPort: 5173, pid: 1, process: 'node', group: 'other', kind: 'web' }] });
  await (await openMore(page)).getByRole('menuitem', { name: 'Open in your browser' }).click();
  await expect.poll(() => page.evaluate(() => window.portsTest.openedExternally)).toEqual(['http://localhost:5173/']);

  // The tab moves to a port the host doesn't forward: the button names that port, not the page before it.
  await guestEvent(page, 'did-navigate', 'http://localhost:5173/');
  await page.getByPlaceholder('Enter a URL (e.g. localhost:3000)').fill('localhost:5174');
  await page.keyboard.press('Enter');
  await (await openMore(page)).getByRole('menuitem', { name: "Can't open: Port 5174 on devbox isn't forwarded to this computer" }).click();
  await expect(page.getByText("Pane can't open this page in your browser: Port 5174 on devbox isn't forwarded to this computer.")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.portsTest.openedExternally)).toEqual(['http://localhost:5173/']);
});

test('a sign-in Google refuses shows one line for its page, which opens that page in your browser', async ({ page }) => {
  await openBrowserPanel(page, 'https://www.reddit.com/login/');
  await loadConfig(page, 'local');
  await guestEvent(page, 'did-navigate', 'https://www.reddit.com/login/');
  const refuse = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('browser-panel:notice', {
    detail: { panelId: 'browser-1', notice: { kind: 'sign-in', site: 'Google', url: 'https://www.reddit.com/login/' } },
  })));
  const line = page.getByText("Google won't sign in here.");

  await refuse();
  await refuse();
  await refuse();
  await expect(line).toHaveCount(1);

  await page.getByRole('button', { name: 'Open this page in your browser' }).click();
  await expect.poll(() => page.evaluate(() => window.portsTest.openedExternally)).toEqual(['https://www.reddit.com/login/']);
  await expect(line).toHaveCount(0);

  // Google refusing again on the same page stays quiet; the page loading again resets it.
  await refuse();
  await expect(line).toHaveCount(0);
  await guestEvent(page, 'did-navigate', 'https://www.reddit.com/login/');
  await refuse();
  await expect(line).toHaveCount(1);

  // The line belongs to its page: moving on drops it.
  await guestEvent(page, 'did-navigate', 'https://accounts.google.com/v3/signin/identifier');
  await expect(line).toHaveCount(0);
});

test.describe('DevTools', () => {
  /** The guest page finishes loading as the page main knows by `id`. */
  async function pageLoads(page: Page, id: number): Promise<void> {
    await page.locator('webview').evaluate((element, wcId) => { Object.assign(element, { getWebContentsId: () => wcId }); }, id);
    await guestEvent(page, 'dom-ready', 'http://localhost:5173/app');
  }
  const pressDevTools = async (page: Page) => (await openMore(page)).getByRole('menuitemcheckbox', { name: 'Developer tools' }).click();
  /** Opens the menu to read whether they are open, and closes it. */
  async function expectDevTools(page: Page, open: boolean): Promise<void> {
    await expect((await openMore(page)).getByRole('menuitemcheckbox', { name: 'Developer tools' })).toHaveAttribute('aria-checked', String(open));
    await page.keyboard.press('Escape');
  }
  const openedFor = (page: Page) => page.evaluate(() => window.portsTest.devToolsOpenedFor);

  test('says why they could not open, and opens them on the next press', async ({ page }) => {
    await openBrowserPanel(page, 'http://localhost:5173/app');
    await loadConfig(page, 'local');
    await pageLoads(page, 7);
    await page.evaluate(() => { window.portsTest.devToolsError = "This tab's page closed before its DevTools could open, so no DevTools opened."; });

    await pressDevTools(page);
    await expect(page.getByText("This tab's page closed before its DevTools could open, so no DevTools opened.")).toBeVisible();
    await expectDevTools(page, false);

    await page.evaluate(() => { window.portsTest.devToolsError = null; });
    await pressDevTools(page);
    await expectDevTools(page, true);
    expect(await openedFor(page)).toEqual([7, 7]);
  });

  test('make room while a menu of the bar is open, since they draw over everything', async ({ page }) => {
    await openBrowserPanel(page, 'http://localhost:5173/app');
    await loadConfig(page, 'local');
    await pageLoads(page, 7);
    await pressDevTools(page);
    const width = () => page.evaluate(() => window.portsTest.devToolsWidth);
    await expect.poll(width).toBeGreaterThan(0);

    await openMore(page);
    await expect.poll(width).toBe(0);
    await page.keyboard.press('Escape');
    await expect.poll(width).toBeGreaterThan(0);

    await address(page).click();
    await expect.poll(width).toBe(0);
    await page.keyboard.press('Escape');
    await expect.poll(width).toBeGreaterThan(0);
  });

  test('close again when the call to open them is refused outright', async ({ page }) => {
    await openBrowserPanel(page, 'http://localhost:5173/app');
    await loadConfig(page, 'local');
    await pageLoads(page, 7);
    await page.evaluate(() => { window.portsTest.devToolsRejection = 'No handler registered for DevTools'; });

    await pressDevTools(page);
    await expect(page.getByText('No handler registered for DevTools')).toBeVisible();
    await expectDevTools(page, false);
  });

  test('close on a press after the tab unloaded the page they were open for', async ({ page }) => {
    await openBrowserPanel(page, 'http://localhost:5173/app');
    await loadConfig(page, 'remote');
    await answerPortsList(page, { host: 'devbox', ports: [{ port: 5173, pid: 1, process: 'node', group: 'other', kind: 'web', localPort: 5174 }] });
    await pageLoads(page, 7);
    await pressDevTools(page);
    await expectDevTools(page, true);

    await emitPorts(page, { host: 'devbox', ports: [] });
    await expect(page.locator('webview')).toHaveCount(0);
    await pressDevTools(page);
    await expectDevTools(page, false);
  });

  test('are not asked for a page the tab has unloaded, and follow the page that loads next', async ({ page }) => {
    await openBrowserPanel(page, 'http://localhost:5173/app');
    await loadConfig(page, 'remote');
    const tunnelled = (localPort: number): ListeningPortsSnapshot => ({
      host: 'devbox',
      ports: [{ port: 5173, pid: 1, process: 'node', group: 'other', kind: 'web', localPort }],
    });
    await answerPortsList(page, tunnelled(5174));
    await pageLoads(page, 7);

    // The host stops listening: the page is gone, and its id with it.
    await emitPorts(page, { host: 'devbox', ports: [] });
    await expect(page.locator('webview')).toHaveCount(0);
    await pressDevTools(page);
    await expectDevTools(page, false);

    await emitPorts(page, tunnelled(5175));
    await pageLoads(page, 8);
    await pressDevTools(page);
    await expectDevTools(page, true);
    expect(await openedFor(page)).toEqual([8]);
  });
});

test.describe('the bar', () => {
  const paneApp: ListeningPortsSnapshot = {
    host: 'devbox',
    ports: [
      { port: 3000, pid: 1, process: 'node', group: 'pane-terminal', kind: 'web', paneName: 'Spring sale banner' },
      { port: 5173, pid: 2, process: 'node', group: 'pane-terminal', kind: 'web', paneName: 'Checkout speed' },
      { port: 5432, pid: 3, process: 'postgres', group: 'other', kind: 'tcp' },
    ],
  };
  const shop = 'https://www.example.com/shop/spring-sale?ref=newsletter';

  test('shows the site at rest, and the whole address selected once clicked', async ({ page }) => {
    await openBrowserPanel(page, shop);
    await loadConfig(page, 'local');
    await expect(shortAddress(page)).toHaveText('example.com/shop/spring-sale?ref=newsletter');
    await expect(address(page)).toHaveValue(shop);

    await address(page).click();
    await expect(shortAddress(page)).toHaveCount(0);
    await expect.poll(() => address(page).evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0))).toBe(shop);

    // Escape puts the page's address back, and what was typed goes.
    await page.keyboard.type('exam');
    await page.keyboard.press('Escape');
    await expect(shortAddress(page)).toBeVisible();
    await expect(address(page)).toHaveValue(shop);
    await expect(address(page)).toBeFocused();

    // Text that isn't an address stays to be fixed, with the reason.
    await address(page).fill('https://');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Enter a valid http, https, or file URL')).toBeVisible();
    await expect(address(page)).toHaveValue('https://');
    await address(page).fill('localhost:3000/bag');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Enter a valid http, https, or file URL')).toHaveCount(0);
    await expect(shortAddress(page)).toHaveText('localhost:3000/bag');
  });

  test('keeps typing that a page took the focus from, and starts over on the next click', async ({ page }) => {
    await openBrowserPanel(page, shop);
    await address(page).click();
    await page.keyboard.type('exam');
    // As pageFocusGuard does: the page has focus, then the field gets it back.
    await address(page).evaluate((input: HTMLInputElement) => { input.blur(); input.focus(); });
    await page.keyboard.type('ple');
    await expect(address(page)).toHaveValue('example');

    await page.getByTitle('Refresh').focus();
    await expect(shortAddress(page)).toContainText('example.com');
    await address(page).click();
    await expect(address(page)).toHaveValue(shop);
  });

  test('says http on a site that is not this computer', async ({ page }) => {
    await openBrowserPanel(page, 'http://www.example.com/shop');
    await loadConfig(page, 'local');
    await expect(shortAddress(page)).toHaveText('http://example.com/shop');
    await guestEvent(page, 'did-navigate', 'http://localhost:3000/');
    await expect(shortAddress(page)).toHaveText('localhost:3000');
  });

  test('clicking the address lists the pages running in Panes, then every port', async ({ page }) => {
    await openBrowserPanel(page, shop);
    await loadConfig(page, 'local');
    await answerConnectionState(page, 'local');
    await answerPortsList(page, paneApp);
    await answerPortsList(page, paneApp);

    await address(page).click();
    const list = page.getByRole('group', { name: 'Pages to open' });
    await expect(list.getByRole('button')).toHaveText(['localhost:3000Spring sale banner', 'localhost:5173Checkout speed', 'All ports on this computer']);

    // By keyboard, one step further to every port.
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(list.getByText('postgres')).toBeVisible();
    await expect(page.getByTitle('Open localhost:3000')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(address(page)).toBeFocused();

    await answerPortsList(page, paneApp);
    await address(page).click();
    await settled(page);
    await list.getByRole('button', { name: 'localhost:5173' }).click();
    // Reads still waiting from closing "All ports" and opening the list again, then the check before the page opens.
    for (let read = 0; read < 3; read += 1) await answerPortsList(page, paneApp);
    await expect(page.locator('webview')).toHaveAttribute('src', 'http://localhost:5173');
    await expect(list).toHaveCount(0);
    await expect(page.getByTitle('This page runs in Checkout speed')).toBeVisible();
  });

  test.describe('the list under the address', () => {
    const list = (page: Page) => page.getByRole('group', { name: 'Pages to open' });
    /** The list open, beside a control that keeps focus where it is and a frame that takes it as a <webview> does. */
    async function openList(page: Page) {
      await openBrowserPanel(page, shop);
      await loadConfig(page, 'local');
      await answerConnectionState(page, 'local');
      await page.route('https://guest.test/', route => route.fulfill({ contentType: 'text/html', body: '<input aria-label="In the page">' }));
      await page.evaluate(async () => {
        const button = document.createElement('button');
        button.textContent = 'Keeps focus';
        button.style.cssText = 'position: fixed; right: 0; bottom: 0';
        button.onmousedown = event => event.preventDefault();
        button.onclick = () => { button.textContent = 'Pressed'; };
        const guest = document.createElement('iframe');
        Object.defineProperty(guest, 'tagName', { value: 'WEBVIEW' });
        Object.assign(guest, { src: 'https://guest.test/', getWebContentsId: () => 7 });
        guest.style.cssText = 'position: fixed; left: 0; bottom: 0; height: 100px';
        document.body.append(button, guest);
        await new Promise(resolve => { guest.onload = resolve; });
      });
      await address(page).click();
      await expect(list(page)).toBeVisible();
      return page.frameLocator('iframe').getByLabel('In the page');
    }

    test('closes on a press that leaves the focus in the field, and the press still counts', async ({ page }) => {
      await openList(page);
      await page.getByRole('button', { name: 'Keeps focus' }).click();
      await expect(page.getByRole('button', { name: 'Pressed' })).toBeVisible();
      await expect(address(page)).toBeFocused();
      await expect(list(page)).toHaveCount(0);

      // The field still has the focus: a click, typing or an arrow key opens the list again.
      await address(page).click();
      await expect(list(page)).toBeVisible();
      await page.getByRole('button', { name: 'Pressed' }).click();
      await page.keyboard.press('ArrowDown');
      await expect(list(page)).toBeVisible();
    });

    test('closes on the person\'s press in the page, and stays through an agent\'s', async ({ page }) => {
      const inPage = await openList(page);
      await page.keyboard.type('exam');
      await page.evaluate(() => { window.portsTest.pageKeepsFocus = false; });
      await inPage.click();
      await expect(address(page)).toBeFocused();
      await page.keyboard.type('ple');
      await expect(address(page)).toHaveValue('example');
      await expect(list(page)).toBeVisible();

      await page.evaluate(() => { window.portsTest.pageKeepsFocus = true; });
      await inPage.click();
      await expect(list(page)).toHaveCount(0);
      await expect(inPage).toBeFocused();

      // The bar's … menu closes on it too.
      const more = await openMore(page);
      await expect(more).toBeVisible();
      await inPage.click();
      await expect(more).toHaveCount(0);
    });

    test('closes when the tab is hidden, and is closed when it is back', async ({ page }) => {
      await openList(page);
      await page.evaluate(() => window.portsTest.showTab(false));
      await expect(list(page)).toHaveCount(0);
      await page.evaluate(() => window.portsTest.showTab(true));
      await expect(shortAddress(page)).toBeVisible();
      await expect(list(page)).toHaveCount(0);
    });

    test('stays closed when the window or Pane gives the field its focus back', async ({ page }) => {
      await openList(page);
      await page.keyboard.press('Escape');
      // The window goes behind another and comes back, then a find bar hands focus back as it closes.
      await address(page).evaluate((input: HTMLInputElement) => { input.blur(); input.focus(); });
      await expect(address(page)).toBeFocused();
      await expect(list(page)).toHaveCount(0);
      await page.getByTitle('Refresh').focus();
      await address(page).evaluate((input: HTMLInputElement) => input.focus());
      await expect(address(page)).toBeFocused();
      await expect(list(page)).toHaveCount(0);

      // Typing starts over with a new address.
      await page.keyboard.type('exam');
      await expect(address(page)).toHaveValue('exam');
      await expect(list(page)).toBeVisible();
    });
  });

  test.describe('a page is not lost to a port', () => {
    const doc = 'file:///repo/docs/plan.html';
    const list = (page: Page) => page.getByRole('group', { name: 'Pages to open' });
    const webview = (page: Page) => page.locator('webview');
    const refused = { isMainFrame: true, errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED' };
    async function openDoc(page: Page, url = doc) {
      await openBrowserPanel(page, url);
      await loadConfig(page, 'local');
      await answerConnectionState(page, 'local');
      await answerPortsList(page, paneApp);
      await guestEvent(page, 'did-navigate', url);
    }

    test('a second press that lands on a row just shown under it opens nothing', async ({ page }) => {
      await openDoc(page);
      await address(page).click();
      await answerPortsList(page, paneApp);
      const all = list(page).getByRole('button', { name: 'All ports on this computer' });
      await settled(page);
      // A row takes the place of the one pressed, as in a double click on "All ports".
      await all.evaluate((button: HTMLButtonElement) => {
        const press = (target: Element) => {
          target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        };
        press(button);
        const next = new MutationObserver(() => {
          const row = document.querySelector('[title="Open localhost:3000"]');
          if (!row || document.body.contains(button)) return;
          next.disconnect();
          press(row);
        });
        next.observe(document.body, { subtree: true, childList: true });
      });
      await answerPortsList(page, paneApp);
      await answerPortsList(page, paneApp);
      await expect(list(page).getByText('postgres')).toBeVisible();
      await page.waitForTimeout(300);
      await expect(webview(page)).toHaveAttribute('src', doc);

      // Once it has settled, a press on the row counts.
      await page.getByTitle('Open localhost:3000').click();
      await answerPortsList(page, paneApp);
      await expect(webview(page)).toHaveAttribute('src', 'http://localhost:3000');
    });

    test('Enter held on "All ports" does not open the row it moves to', async ({ page }) => {
      await openDoc(page);
      await address(page).click();
      await answerPortsList(page, paneApp);
      await page.keyboard.press('ArrowUp');
      await page.keyboard.down('Enter');
      await expect(page.getByTitle('Open localhost:3000')).toBeFocused();
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      await expect(list(page).getByText('postgres')).toBeVisible();
    });

    test('a port that stopped since the list was read leaves the page, and says so', async ({ page }) => {
      await openDoc(page);
      await address(page).click();
      await answerPortsList(page, paneApp);
      await settled(page);
      await list(page).getByRole('button', { name: 'localhost:3000' }).click();
      await answerPortsList(page, { ...paneApp, ports: paneApp.ports.filter(port => port.port !== 3000) });
      await expect(page.getByText('Nothing is listening on port 3000 any more.')).toBeVisible();
      await expect(webview(page)).toHaveAttribute('src', doc);
    });

    for (const [kind, loaded, name] of [['file', doc, 'plan.html in repo/docs'], ['web page', shop, 'example.com/shop/spring-sale?ref=newsletter']]) {
      test(`a ${kind} replaced by a page that fails to load is offered again, and stays the saved one`, async ({ page }) => {
        await openDoc(page, loaded);
        await address(page).fill('localhost:49579');
        await page.keyboard.press('Enter');
        await expect(webview(page)).toHaveAttribute('src', 'http://localhost:49579');
        await guestEvent(page, 'did-fail-load', 'http://localhost:49579/', { fields: refused });
        const saved = () => page.evaluate(() => window.portsTest.savedPages);
        await expect.poll(saved).toEqual([loaded]);

        await page.getByRole('button', { name: `Go back to ${name}` }).click();
        await expect(webview(page)).toHaveAttribute('src', loaded);
        await guestEvent(page, 'did-navigate', loaded);
        await expect(page.getByText('Unable to load this page')).toHaveCount(0);
        await expect(shortAddress(page)).toHaveText(name);
      });
    }
  });

  test('lists another computer\'s pages, and opens only the ones forwarded here', async ({ page }) => {
    const remote: ListeningPortsSnapshot = { ...paneApp, ports: paneApp.ports.map(port => (port.port === 3000 ? { ...port, localPort: 3001 } : port)) };
    await openBrowserPanel(page, shop);
    await loadConfig(page, 'remote');
    await answerConnectionState(page, 'remote');
    await answerPortsList(page, remote);
    await answerPortsList(page, remote);

    await address(page).click();
    const list = page.getByRole('group', { name: 'Pages to open' });
    await expect(list.getByRole('button')).toHaveText(['localhost:3000Spring sale banner', 'All ports on devbox']);
    await expect(list.getByTitle("This computer can't open port 5173 on devbox")).toBeVisible();
    await settled(page);
    await list.getByRole('button', { name: 'localhost:3000' }).click();
    await answerPortsList(page, remote);
    await expect(page.locator('webview')).toHaveAttribute('src', 'http://localhost:3001/');
    await expect(page.getByTitle("This page runs on devbox, reached through Pane's connection")).toHaveText('on devbox');
  });

  test('offers View live and the file in the editor only where they apply', async ({ page }) => {
    await openBrowserPanel(page, 'file:///repo/docs/plan.html', 'offersLive');
    await loadConfig(page, 'local');
    await expect(shortAddress(page)).toHaveText('plan.html in repo/docs');
    await page.getByRole('button', { name: 'View live' }).click();
    expect(await page.evaluate(() => window.portsTest.viewedLive)).toBe(1);
    await (await openMore(page)).getByRole('menuitem', { name: 'Open file in the editor' }).click();
    await expect.poll(() => page.evaluate(() => window.portsTest.openedInEditor)).toEqual(['docs/plan.html']);
    await expect(page.getByText('No editor here')).toBeVisible();

    await guestEvent(page, 'did-navigate', shop, { canGoBack: true });
    await expect((await openMore(page)).getByRole('menuitem', { name: 'Open file in the editor' })).toHaveCount(0);
  });

  test('has only what works on a page viewed live from another computer', async ({ page }) => {
    await openBrowserPanel(page, shop, 'live');
    await expect(shortAddress(page)).toHaveText('example.com/shop/spring-sale?ref=newsletter');
    await expect((await openMore(page)).getByRole('menuitem')).toHaveText(['Copy address']);
    await page.getByTestId('browser-zoom-in').click();
    await page.keyboard.press('Escape');
    await page.getByTestId('browser-zoom-chip').click();
    await page.getByTitle('Back').click();
    await page.getByTitle('Refresh').click();
    await address(page).fill('http://localhost:3000/bag');
    await expect(page.getByRole('group', { name: 'Pages to open' })).toHaveCount(0);
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => window.portsTest.sentToHost)).toEqual([
      { kind: 'zoom', step: 'in' }, { kind: 'zoom', step: 'reset' }, { kind: 'history', go: 'back' }, { kind: 'history', go: 'reload' },
      { kind: 'navigate', url: 'http://localhost:3000/bag' },
    ]);
  });

  for (const shown of [undefined, 'live'] as const) {
    test(`prints ${shown ? 'a page drawn as a picture' : 'an ordinary page'} on this computer, from the menu and by the key`, async ({ page }) => {
      await openBrowserPanel(page, shop, shown);
      await loadConfig(page, 'local');
      await answerConnectionState(page, 'local');
      if (!shown) {
        await page.locator('webview').evaluate(element => { Object.assign(element, { getWebContentsId: () => 7 }); });
        await guestEvent(page, 'did-attach', shop);
      }
      await (await openMore(page)).getByRole('menuitem', { name: 'Print…' }).click();
      await page.evaluate(() => { window.portsTest.printError = 'No printer is set up.'; window.dispatchEvent(new CustomEvent('browser-panel:print-key', { detail: { panelId: 'browser-1' } })); });
      await expect(page.getByText('No printer is set up.')).toBeVisible();
      expect(await page.evaluate(() => window.portsTest.printed)).toEqual(['browser-1', 'browser-1']);
    });
  }

  for (const shown of [undefined, 'live'] as const) {
    test(`asks before ${shown ? 'a page drawn as a picture' : 'an ordinary page'} opens an app`, async ({ page }) => {
      await openBrowserPanel(page, shop, shown);
      await loadConfig(page, 'local');
      const ask = (id: string) => page.evaluate(id => { window.dispatchEvent(new CustomEvent('browser-panel:notice', { detail: { panelId: 'browser-1', notice: { kind: 'app', id, app: 'Meetings', scheme: 'meet' } } })); }, id);
      // Asked while the tab is still coming up: the question waits for it.
      await ask('first');
      await answerConnectionState(page, 'local');
      const question = page.getByText('This page wants to open Meetings.');
      await expect(question).toHaveCount(1);
      await page.getByRole('button', { name: 'Cancel' }).click();
      await expect(question).toHaveCount(0);
      expect(await page.evaluate(() => window.portsTest.openedApps)).toEqual([]);
      await ask('second');
      await page.getByRole('button', { name: 'Open', exact: true }).click();
      await expect(question).toHaveCount(0);
      expect(await page.evaluate(() => window.portsTest.openedApps)).toEqual(['second']);
    });
  }

  test('sends a drawn page on this computer the keys and images an ordinary tab gets, and leaves Pane its own', async ({ page }) => {
    await openBrowserPanel(page, shop, 'live');
    await loadConfig(page, 'local');
    await answerConnectionState(page, 'local');
    await expect((await openMore(page)).getByRole('menuitem', { name: 'Print…' })).toHaveCount(1);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.addEventListener('keydown', event => { if (event.key.length === 1) document.body.dataset.pane = `${document.body.dataset.pane ?? ''}${event.key}`; }); });
    await page.getByLabel('Type into the page').focus();
    for (const key of ['b', 'i', 's', 'f']) await page.keyboard.press(`ControlOrMeta+${key}`);
    await expect.poll(() => page.evaluate(() => window.portsTest.sentToHost.flatMap(input => input.kind === 'key' ? [input.key] : []))).toEqual(['i', 's']);
    // Only Pane's own keys reached the window, where its commands listen.
    expect(await page.evaluate(() => document.body.dataset.pane)).toBe('bf');
    await page.getByLabel('Type into the page').evaluate((field) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File(['picture'], 'picture.png', { type: 'image/png' }));
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    expect(await page.evaluate(() => window.portsTest.pastedIn)).toEqual(['browser-1']);
  });

  test('copies the whole address, and keeps one row in a narrow tab', async ({ page, request }) => {
    await page.setViewportSize({ width: 420, height: 700 });
    await openBrowserPanel(page, shop);
    // The app's own styles, as Vite serves them to a stylesheet link.
    await page.addStyleTag({ content: await (await request.get('/src/index.css', { headers: { accept: 'text/css' } })).text() });
    await loadConfig(page, 'local');
    await guestEvent(page, 'did-navigate', shop, { canGoBack: true });
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { document.title = text; } } });
      window.dispatchEvent(new CustomEvent('browser-panel:page-zoom', { detail: { panelId: 'browser-1', zoom: 1.25 } }));
    });
    await (await openMore(page)).getByRole('menuitem', { name: 'Copy address' }).click();
    await expect(page).toHaveTitle(shop);
    await expect(page.getByRole('menuitem', { name: 'Copied' })).toBeVisible();
    await page.keyboard.press('Escape');

    await expect(page.getByTestId('browser-zoom-chip')).toHaveText('125%');
    const middles = await page.getByTestId('browser-bar').locator('button, form').evaluateAll(controls => controls.map(control => { const box = control.getBoundingClientRect(); return Math.round(box.top + box.height / 2); }));
    expect(middles).toHaveLength(7);
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(1);
    expect((await page.getByTestId('browser-bar').boundingBox())?.width).toBe(420);
  });
});
