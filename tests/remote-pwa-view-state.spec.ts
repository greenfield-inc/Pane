import { expect, test, type Page } from '@playwright/test';
import { connectAnotherRemoteClient, dropRemoteConnection, emitRemoteHostEvent, openConnectedRemotePwa, restoreRemoteConnection } from './remotePwaMock';

// Each phone or browser keeps its own Pane and tab. It brings a tab forward
// only when the host asks for the Pane it is showing, and it remembers its
// place across reloads.

const P = 'anim-remote-0';
const S = '__orchestration_session_mock-0__';
const Q = 'anim-remote-1';
const paneButton = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name}`) });
const shownPane = (page: Page) => page.locator('[aria-current="page"]');
const selectedTab = (page: Page) => page.getByRole('tab', { selected: true });

/** A reload reconnects to the saved host on its own. */
async function reconnected(page: Page) {
  await page.getByRole('tablist', { name: 'Remote tool panels' }).waitFor({ state: 'attached' });
}

test('follows a host activation only on the Pane it shows', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'] });
  await expect(shownPane(page)).toHaveText(/^Pane P/);
  await expect(selectedTab(page)).toHaveText('claude');

  // An agent opens a page in P: this phone is on P, so it shows it.
  host.activePanelIds[P] = 'anim-panel-1';
  await emitRemoteHostEvent(page, 'panel:activeChanged', { sessionId: P, panelId: 'anim-panel-1', placement: 'split' });
  await expect(selectedTab(page)).toHaveText('shell');

  // This phone remembers claude in Q; then an agent brings shell forward in Q.
  await paneButton(page, 'Pane Q').click();
  await page.getByRole('tab', { name: 'claude', exact: true }).click();
  await paneButton(page, 'Pane P').click();
  host.activePanelIds[Q] = `${Q}-panel-1`;
  await emitRemoteHostEvent(page, 'panel:activeChanged', { sessionId: Q, panelId: `${Q}-panel-1` });
  await expect(shownPane(page)).toHaveText(/^Pane P/);
  await expect(selectedTab(page)).toHaveText('shell');

  // Opening Q later shows this phone's own tab there.
  await paneButton(page, 'Pane Q').click();
  await expect(shownPane(page)).toHaveText(/^Pane Q/);
  await expect(selectedTab(page)).toHaveText('claude');
});

test('stays on its tab when the host brings forward a tab phones cannot show, and never remembers one', async ({ page }, testInfo) => {
  const host = await openConnectedRemotePwa(page, {
    sessionNames: ['Pane P', 'Pane Q'],
    panelTitles: ['claude', 'shell', 'notes.md'],
    panelTypes: ['terminal', 'terminal', 'editor'],
  });
  await page.getByRole('tab', { name: 'shell', exact: true }).click();

  // An agent opens an editor in P. Events arrive in order, so the rename landing means the activation was handled.
  host.activePanelIds[P] = 'anim-panel-2';
  await emitRemoteHostEvent(page, 'panel:activeChanged', { sessionId: P, panelId: 'anim-panel-2', placement: 'split' });
  await emitRemoteHostEvent(page, 'panel:updated', {
    id: 'anim-panel-0', sessionId: P, type: 'terminal', title: 'claude (renamed)',
    state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
  });
  await expect(page.getByRole('tab', { name: 'claude (renamed)', exact: true })).toBeVisible();
  await expect(selectedTab(page)).toHaveText('shell');
  const screenshot = testInfo.outputPath('phone-stays-on-terminal.png');
  await page.screenshot({ path: screenshot });
  await testInfo.attach('phone-stays-on-terminal.png', { path: screenshot, contentType: 'image/png' });

  // Another browser tab of this profile moves to Q. Tapping the editor here shows its desktop-only card;
  // a reload returns to this Pane and the last tab the phone can show.
  const second = await page.context().newPage();
  await connectAnotherRemoteClient(second, host);
  let releasePanels: () => void = () => {};
  host.held['panels:getActive'] = new Promise<void>(resolve => { releasePanels = resolve; });
  const pendingQ = second.waitForRequest(request => {
    const body = request.postDataJSON();
    return body?.channel === 'panels:getActive' && body?.args?.[0] === Q;
  });
  await paneButton(second, 'Pane Q').click();
  await pendingQ;
  await expect(shownPane(second)).toHaveText(/^Pane Q/);
  await page.getByRole('tab', { name: 'notes.md', exact: true }).click();
  await expect(selectedTab(page)).toHaveText('notes.md');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('pane.remotePwa.view@anim-host') ?? '{}').paneId)).toBe(P);
  releasePanels();
  delete host.held['panels:getActive'];
  await expect(selectedTab(second)).toHaveText('claude');
  await page.reload();
  await reconnected(page);
  await expect(shownPane(page)).toHaveText(/^Pane P/);
  await expect(selectedTab(page)).toHaveText('shell');
});

test('remembers its Pane and tab across a reload and a dropped connection', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'] });
  await paneButton(page, 'Pane Q').click();
  await page.getByRole('tab', { name: 'shell', exact: true }).click();
  // Another client then picks claude in Q, so the host's last-used tab differs.
  host.activePanelIds[Q] = `${Q}-panel-0`;

  await page.reload();
  await reconnected(page);
  await expect(shownPane(page)).toHaveText(/^Pane Q/);
  await expect(selectedTab(page)).toHaveText('shell');

  await dropRemoteConnection(page);
  // The status bar is busy while the phone reconnects.
  await expect(page.locator('[aria-busy="true"]')).toBeAttached();
  // A change made while this phone was away shows that the reconnect resync has run.
  host.panes[1].name = 'Pane Q renamed';
  await restoreRemoteConnection(page);
  await expect(shownPane(page)).toHaveText(/^Pane Q renamed/);
  await expect(selectedTab(page)).toHaveText('shell');
});

for (const timing of ['before', 'during'] as const) {
  test(`a background refresh preserves a same-Pane tab chosen ${timing} its request`, async ({ page, context }) => {
    const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'] });
    const second = await context.newPage();
    await connectAnotherRemoteClient(second, host);
    // A title restored by panels:list gives us an observable completion barrier.
    await emitRemoteHostEvent(second, 'panel:updated', {
      id: 'anim-panel-0', sessionId: P, type: 'terminal', title: 'claude (before refresh)',
      state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 },
    });
    await expect(selectedTab(second)).toHaveText('claude (before refresh)');
    if (timing === 'before') await page.getByRole('tab', { name: 'shell', exact: true }).click();

    let releasePanels = () => {};
    host.held['panels:getActive'] = new Promise<void>(resolve => { releasePanels = resolve; });
    await dropRemoteConnection(second);
    const pendingPanels = second.waitForRequest(request => {
      const body = request.postDataJSON();
      return body?.channel === 'panels:getActive' && body?.args?.[0] === P;
    });
    await restoreRemoteConnection(second);
    await pendingPanels;
    if (timing === 'during') await page.getByRole('tab', { name: 'shell', exact: true }).click();
    await expect(selectedTab(page)).toHaveText('shell');

    releasePanels();
    delete host.held['panels:getActive'];
    await expect(selectedTab(second)).toHaveText('claude');
    await page.reload();
    await reconnected(page);
    await expect(shownPane(page)).toHaveText(/^Pane P/);
    await expect(selectedTab(page)).toHaveText('shell');
  });
}

test('caches the initial host default before another client changes the host tab', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { activePanelIndex: 1 });
  await expect(selectedTab(page)).toHaveText('shell');
  host.activePanelIds[P] = 'anim-panel-0';

  await page.reload();
  await reconnected(page);
  await expect(selectedTab(page)).toHaveText('shell');
});

test('two browser tabs of one profile stay independent and a reload restores the last one used', async ({ page, context }) => {
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'] });
  const second = await context.newPage();
  await connectAnotherRemoteClient(second, host);

  await page.getByRole('tab', { name: 'shell', exact: true }).click();
  await paneButton(second, 'Pane Q').click();
  await second.getByRole('tab', { name: 'shell', exact: true }).click();
  host.activePanelIds[Q] = `${Q}-panel-0`;
  await expect(shownPane(page)).toHaveText(/^Pane P/);
  await expect(selectedTab(page)).toHaveText('shell');

  await page.reload();
  await reconnected(page);
  await expect(shownPane(page)).toHaveText(/^Pane Q/);
  await expect(selectedTab(page)).toHaveText('shell');
});

test('falls back to the first Pane when the remembered Pane is gone', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'] });
  await paneButton(page, 'Pane Q').click();
  await expect(shownPane(page)).toHaveText(/^Pane Q/);
  host.archivedPanes.push(...host.panes.filter(pane => pane.id === Q));
  host.panes = host.panes.filter(pane => pane.id !== Q);

  await page.reload();
  await reconnected(page);
  await expect(shownPane(page)).toHaveText(/^Pane P/);
});

test('says so when what it shows is archived elsewhere, and opens nothing in its place', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'], orchestrationSessionNames: ['Release prep'] });
  await paneButton(page, 'Pane Q').click();
  await expect(shownPane(page)).toHaveText(/^Pane Q/);
  host.archivedPanes.push(...host.panes.filter(pane => pane.id === Q));
  host.panes = host.panes.filter(pane => pane.id !== Q);
  await emitRemoteHostEvent(page, 'session:deleted', { id: Q });
  await expect(page.getByText('“Pane Q” was archived or removed.')).toBeVisible();

  // Later news from the host does not open another Pane either.
  await emitRemoteHostEvent(page, 'project:updated', {});
  await page.waitForTimeout(300);
  await expect(shownPane(page)).toHaveCount(0);
  await paneButton(page, 'Pane P').click();
  await expect(shownPane(page)).toHaveText(/^Pane P/);

  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect(selectedTab(page)).toHaveText('Claude');
  // Back never lands on the page that said so.
  await page.goBack();
  await expect(shownPane(page)).toHaveText(/^Pane P/);
  await page.goForward();
  await expect(selectedTab(page)).toHaveText('Claude');
  host.sessions[0].archived = true;
  await emitRemoteHostEvent(page, 'orchestration-sessions:changed');
  await expect(page.getByText('“Release prep” was archived or removed.')).toBeVisible();
  await expect(shownPane(page)).toHaveCount(0);
});

test('opens no other Pane while a Session is still opening from the page that says one is gone', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'], orchestrationSessionNames: ['Release prep'] });
  await paneButton(page, 'Pane Q').click();
  await expect(shownPane(page)).toHaveText(/^Pane Q/);
  host.panes = host.panes.filter(pane => pane.id !== Q);
  await emitRemoteHostEvent(page, 'session:deleted', { id: Q });
  await expect(page.getByText('“Pane Q” was archived or removed.')).toBeVisible();

  // The host takes its time: it may have to start the Session's agent first.
  let answer: () => void = () => undefined;
  const answers = new Promise<void>(resolve => { answer = resolve; });
  let asked = 0;
  await page.route('http://anim-pane.test/**', async route => {
    if (route.request().postData()?.includes('"orchestration-sessions:get"')) { asked += 1; await answers; }
    await route.fallback();
  });
  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await emitRemoteHostEvent(page, 'project:updated', {});
  await page.waitForTimeout(300);
  await expect(shownPane(page)).toHaveCount(0);
  await expect(page.getByText('“Pane Q” was archived or removed.')).toBeVisible();
  answer();
  await expect(selectedTab(page)).toHaveText('Claude');
});

test('shows what was archived again once it is restored', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'], orchestrationSessionNames: ['Release prep'] });
  await paneButton(page, 'Pane Q').click();
  await expect(shownPane(page)).toHaveText(/^Pane Q/);
  const before = host.panes;
  host.panes = before.filter(pane => pane.id !== Q);
  await emitRemoteHostEvent(page, 'session:deleted', { id: Q });
  await expect(page.getByText('“Pane Q” was archived or removed.')).toBeVisible();
  host.panes = before;
  await emitRemoteHostEvent(page, 'project:updated', {});
  await expect(shownPane(page)).toHaveText(/^Pane Q/);

  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect(selectedTab(page)).toHaveText('Claude');
  host.sessions[0].archived = true;
  await emitRemoteHostEvent(page, 'orchestration-sessions:changed');
  await expect(page.getByText('“Release prep” was archived or removed.')).toBeVisible();
  host.sessions[0].archived = false;
  await emitRemoteHostEvent(page, 'orchestration-sessions:changed');
  await expect(selectedTab(page)).toHaveText('Claude');
  await expect(page.getByText('“Release prep” was archived or removed.')).toHaveCount(0);
});

test('reopens its Session when the first connection fails and a retry gets through', async ({ page }) => {
  await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'], orchestrationSessionNames: ['Release prep'] });
  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect(selectedTab(page)).toHaveText('Claude');

  // Every health check of the first connect fails; the one after it is answered.
  const health = 'http://anim-pane.test/remote/browser/health';
  let refused = 0;
  await page.route(health, async route => { refused += 1; await route.abort(); });
  await page.reload();
  await expect(page.getByText('Select a remote pane')).toBeVisible({ timeout: 25_000 });
  await expect.poll(() => refused, { timeout: 25_000 }).toBeGreaterThanOrEqual(5);
  await page.unroute(health);
  await expect(selectedTab(page)).toHaveText('Claude', { timeout: 25_000 });
  await expect(shownPane(page)).toHaveCount(0);
});

test('works without remembering when browser storage is blocked', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    // Private windows and blocked site data throw on every storage call this app makes for its view.
    const getItem = Storage.prototype.getItem;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.getItem = function (key: string) {
      if (key.startsWith('pane.remotePwa.view')) throw new DOMException('blocked', 'SecurityError');
      return getItem.call(this, key);
    };
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith('pane.remotePwa.view')) throw new DOMException('blocked', 'QuotaExceededError');
      setItem.call(this, key, value);
    };
  });
  await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'] });
  await paneButton(page, 'Pane Q').click();
  await page.getByRole('tab', { name: 'shell', exact: true }).click();
  await expect(selectedTab(page)).toHaveText('shell');

  await page.reload();
  await reconnected(page);
  await expect(shownPane(page)).toHaveText(/^Pane P/);
  expect(errors).toEqual([]);
});

test('reopens the Session it had open after a reload', async ({ page }) => {
  await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'], orchestrationSessionNames: ['Release prep'] });
  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect(page.getByRole('tab', { name: 'Claude', exact: true })).toHaveAttribute('aria-selected', 'true');

  await page.reload();
  await reconnected(page);
  await expect(page.getByRole('tab', { name: 'Claude', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(shownPane(page)).toHaveCount(0);
});

test('moves to a neighbouring tab when another client closes the one it shows, and remembers it', async ({ page }) => {
  await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'], panelTitles: ['claude', 'shell', 'logs'] });
  await page.getByRole('tab', { name: 'shell', exact: true }).click();

  await emitRemoteHostEvent(page, 'panel:deleted', { sessionId: P, panelId: 'anim-panel-1' });
  await expect(selectedTab(page)).toHaveText('logs');

  // A background tab opened on any Pane afterwards moves nobody.
  for (const sessionId of [Q, P]) {
    await emitRemoteHostEvent(page, 'panel:created', {
      id: `${sessionId}-background`, sessionId, type: 'terminal', title: 'background',
      state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 9 },
    });
  }
  await expect(page.getByRole('tab', { name: 'background', exact: true })).toBeVisible();
  await expect(selectedTab(page)).toHaveText('logs');

  await page.reload();
  await reconnected(page);
  await expect(selectedTab(page)).toHaveText('logs');
});

test('reopens a remembered Session even when a Pane loads first during startup', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'], orchestrationSessionNames: ['Release prep'] });
  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect(selectedTab(page)).toHaveText('Claude');

  // The Session list answers last, after the Panes have loaded.
  let release = () => {};
  host.held['orchestration-sessions:list'] = new Promise<void>(resolve => { release = resolve; });
  await page.reload();
  await reconnected(page);
  await page.waitForTimeout(1000);
  release();
  delete host.held['orchestration-sessions:list'];

  await expect(selectedTab(page)).toHaveText('Claude');
  await expect(shownPane(page)).toHaveCount(0);
});

test('keeps the tool tab it chose in a Session across reopening and reload', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'], orchestrationSessionNames: ['Release prep'] });
  host.sessionTools[S] = [{ id: `${S}tool-a`, title: 'Tool A' }, { id: `${S}tool-b`, title: 'Tool B' }];
  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  await page.getByRole('tab', { name: 'Tool A', exact: true }).click();

  await paneButton(page, 'Pane P').click();
  await expect(shownPane(page)).toHaveText(/^Pane P/);
  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect(selectedTab(page)).toHaveText('Tool A');

  await page.reload();
  await reconnected(page);
  await expect(selectedTab(page)).toHaveText('Tool A');
});

test('moves to the next visible Session tab when another client closes the one it shows', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P'], orchestrationSessionNames: ['Release prep'] });
  host.sessionTools[S] = [{ id: `${S}tool-a`, title: 'Tool A' }, { id: `${S}tool-b`, title: 'Tool B' }];
  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  // The host keeps Codex's chat between Tool A and Tool B; the strip hides it.
  await expect(page.getByRole('tab')).toHaveText(['Claude', 'Tool A', 'Tool B']);
  await page.getByRole('tab', { name: 'Tool A', exact: true }).click();

  await emitRemoteHostEvent(page, 'panel:deleted', { sessionId: `${S}terminal__`, panelId: `${S}tool-a` });
  await expect(selectedTab(page)).toHaveText('Tool B');

  await page.reload();
  await reconnected(page);
  await expect(selectedTab(page)).toHaveText('Tool B');
});

async function recordTerminalInput(page: Page) {
  const writes: string[] = [];
  await page.route('http://anim-pane.test/**/invoke', route => {
    // SAFETY: this fixture intercepts the PWA's JSON invoke envelope for terminal:input(panelId, data).
    const { channel, args } = route.request().postDataJSON() as { channel: string; args: string[] };
    if (channel === 'terminal:input') writes.push(args[1]);
    return route.fallback();
  });
  return writes;
}

test('the terminal ignores invalid positions and still reports desktop clicks, scrolling and typing', async ({ page }) => {
  await openConnectedRemotePwa(page);
  const writes = await recordTerminalInput(page);
  const screen = page.locator('.xterm-screen:visible');
  await expect(screen.locator('.xterm-rows')).toHaveText(/\S/);
  await emitRemoteHostEvent(page, 'terminal:output', { panelId: 'anim-panel-0', output: '\x1b[?1000h\x1b[?1006h' });
  await expect(page.locator('.xterm.enable-mouse-events')).toBeVisible();
  await screen.evaluate(element => {
    const { left, top } = element.getBoundingClientRect();
    // After a finger lifts, xterm continues the gesture without a position.
    element.dispatchEvent(Object.assign(new CustomEvent('-xterm-gesturechange'), { translationY: -80 }));
    const wheel = () => new WheelEvent('wheel', { bubbles: true, clientX: left + 2, clientY: top + 2, deltaY: -100 });
    element.dispatchEvent(Object.defineProperty(wheel(), 'clientX', { value: Infinity }));
    element.dispatchEvent(Object.defineProperty(wheel(), 'clientY', { value: NaN }));
    element.dispatchEvent(wheel());
  });
  await screen.click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('x');
  // On keypress, 229 is the printable character å.
  await page.locator('.xterm:visible textarea').dispatchEvent('keypress', { key: 'å', keyCode: 229, charCode: 229 });
  await expect.poll(() => writes.join('')).toBe('\x1b[<64;1;1M\x1b[<0;1;1M\x1b[<0;1;1mxå');
});

test.describe('phone terminal', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 568 } });

  test('Android composition sends only the committed text to a Windows terminal', async ({ page }) => {
    await openConnectedRemotePwa(page);
    const writes = await recordTerminalInput(page);
    const screen = page.locator('.xterm-screen:visible');
    await expect(screen.locator('.xterm-rows')).toHaveText(/\S/);
    await emitRemoteHostEvent(page, 'terminal:output', { panelId: 'anim-panel-0', output: '\x1b[?9001h\r\nready' });
    await expect(screen).toContainText('ready');
    const input = page.locator('.xterm:visible textarea');
    await input.focus();
    const cdp = await page.context().newCDPSession(page);
    const key = { key: 'Unidentified', keyCode: 229 };
    await input.dispatchEvent('keydown', key);
    await cdp.send('Input.imeSetComposition', { text: 'hel', selectionStart: 3, selectionEnd: 3 });
    await input.dispatchEvent('keyup', key);
    const enter = { key: 'Enter', code: 'Enter', keyCode: 13 };
    await input.dispatchEvent('keydown', { ...enter, isComposing: true });
    await cdp.send('Input.insertText', { text: 'hello' });
    await input.dispatchEvent('keyup', enter);
    await expect.poll(() => writes.join('')).toBe('hello');

    // The same keyboard can insert punctuation without a composition.
    await input.evaluate((element: HTMLTextAreaElement, init) => {
      element.dispatchEvent(new KeyboardEvent('keydown', init));
      element.setRangeText('!', element.selectionStart, element.selectionEnd, 'end');
      element.dispatchEvent(new InputEvent('input', { composed: true, data: '!', inputType: 'insertText' }));
      element.dispatchEvent(new KeyboardEvent('keyup', init));
    }, key);
    await expect.poll(() => writes.join('')).toBe('hello!');
    await input.press('Enter');
    await expect.poll(() => writes.join('')).toBe('hello!\x1b[13;28;13;1;0;1_\x1b[13;28;13;0;0;1_');
  });

  test('the input bar keeps an IME Enter in the draft until Send', async ({ page }) => {
    await openConnectedRemotePwa(page);
    const writes = await recordTerminalInput(page);
    const draft = page.getByRole('textbox', { name: 'Command or prompt' });
    await draft.tap();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'hel', selectionStart: 3, selectionEnd: 3 });
    await draft.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
    await cdp.send('Input.insertText', { text: 'hello' });
    await expect(draft).toHaveValue('hello');
    await page.getByRole('button', { name: 'Send input' }).tap();
    await expect(draft).toHaveValue('');
    expect(writes).toEqual(['hello', '\r']);
  });

  test('shortcuts and Paste edit the draft while a control key explains itself and sends immediately', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => ' --short' } });
    });
    await openConnectedRemotePwa(page, { shortcuts: [{ id: 'status', key: 'g', label: 'Check changes', text: 'git status' }] });
    const writes = await recordTerminalInput(page);

    const draft = page.getByRole('textbox', { name: 'Command or prompt' });
    await page.getByRole('button', { name: 'Shortcuts' }).tap();
    await page.getByRole('button', { name: /Check changes/ }).tap();
    await page.getByRole('button', { name: 'Paste clipboard into input' }).tap();
    await expect(draft).toHaveValue('git status --short');
    await page.getByRole('button', { name: 'Up', exact: true }).tap();
    await expect.poll(() => writes).toEqual(['\x1b[A']);
    await expect(page.getByRole('tooltip')).toHaveText('Send Up Arrow');
    await expect(draft).toHaveValue('git status --short');

    await page.getByRole('button', { name: 'Send input' }).tap();
    await expect(page.getByRole('tooltip')).toBeHidden();
    await expect(draft).toHaveValue('');
    expect(writes).toEqual(['\x1b[A', 'git status --short', '\r']);
  });
});

test('typing goes on in the box when the message before it lands', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const host = await openConnectedRemotePwa(page);
  const draft = page.getByRole('textbox', { name: 'Command or prompt' });
  let land = () => {};
  host.held['terminal:input'] = new Promise<void>(resolve => { land = resolve; });
  await draft.click();
  await page.keyboard.type('git status');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' now');
  land();
  delete host.held['terminal:input'];
  await expect(draft).toHaveValue(' now');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.keyboard.type(' please');
  await expect(draft).toHaveValue(' now please');
});

test('typing goes on in the box while the connection is away, and waits there', async ({ page }) => {
  // The box is only on phone-sized screens.
  await page.setViewportSize({ width: 390, height: 844 });
  await openConnectedRemotePwa(page);
  const draft = page.getByRole('textbox', { name: 'Command or prompt' });
  await draft.click();
  await page.keyboard.type('git st');
  await dropRemoteConnection(page);
  await expect(page.getByRole('button', { name: 'Paste clipboard into input' })).toBeDisabled();
  await page.keyboard.type('atus');
  await expect(draft).toHaveValue('git status');
  await expect(page.getByRole('button', { name: 'Send input' })).toBeDisabled();
});

test('text typed in a terminal\'s box stays through another Pane and a reload, and goes when the person disconnects', async ({ page }) => {
  // The box is only on phone-sized screens, where the Panes are in a drawer.
  await page.setViewportSize({ width: 390, height: 844 });
  const openPane = async (name: string) => {
    await page.getByRole('button', { name: 'Open remote panes' }).click();
    await paneButton(page, name).click();
  };
  const host = await openConnectedRemotePwa(page, { sessionNames: ['Pane P', 'Pane Q'] });
  const draft = page.getByRole('textbox', { name: 'Command or prompt' });
  await draft.fill('git push origin main');
  await openPane('Pane Q');
  await expect(draft).toHaveValue('');
  await openPane('Pane P');
  await expect(draft).toHaveValue('git push origin main');
  await page.reload();
  await reconnected(page);
  await expect(draft).toHaveValue('git push origin main');

  // A second tab of the browser, on the same computer, has text of its own.
  const second = await page.context().newPage();
  await second.setViewportSize({ width: 390, height: 844 });
  await connectAnotherRemoteClient(second, host);
  const draftThere = second.getByRole('textbox', { name: 'Command or prompt' });
  await draftThere.fill('git tag v2');

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  await draftThere.pressSequentially(' --force');
  const kept = () => page.evaluate(() => JSON.stringify(localStorage));
  await expect.poll(kept).not.toContain('git push origin main');
  await page.waitForTimeout(300);
  expect(await kept()).not.toContain('git tag v2');
});

test('a Session opened here is read on the computer too, again when the person comes back to the page', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { orchestrationSessionNames: ['Release prep'] });
  const viewed: string[] = [];
  await page.route('http://anim-pane.test/**/invoke', route => {
    // SAFETY: this fixture intercepts the PWA's JSON invoke envelope for sessions:mark-viewed(sessionId).
    const { channel, args } = route.request().postDataJSON() as { channel: string; args: string[] };
    if (channel === 'sessions:mark-viewed') viewed.push(args[0]);
    return route.fallback();
  });
  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect.poll(() => viewed).toEqual([host.sessions[0].internalSessionId]);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => viewed.length).toBe(2);
});

test('keeps a phone draft and identifies unknown delivery without replaying it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openConnectedRemotePwa(page);
  let submissions = 0;
  await page.route('http://anim-pane.test/**/invoke', async route => {
    // SAFETY: this fixture intercepts the PWA's JSON invoke request envelope.
    const body = route.request().postDataJSON() as { channel?: string };
    if (body.channel !== 'terminal:input') return route.fallback();
    submissions += 1;
    await route.abort('failed');
  });
  const draft = page.getByPlaceholder('Type command or prompt...');
  await draft.fill('do this once');
  await draft.press('Enter');
  await expect(page.getByText(/Delivery unknown/).last()).toBeVisible();
  await expect(draft).toHaveValue('do this once');
  await expect.poll(() => submissions).toBe(1);
  await expect(draft).toBeEnabled();
  expect(submissions).toBe(1);
});
