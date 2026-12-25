import { expect, test, type Page } from '@playwright/test';
import { boundary, decodeBoundary, type JsonValue } from '../shared/validation/boundaryDecoder';
import { dropRemoteConnection, emitRemoteHostEvent, openConnectedRemotePwa, reloadRemotePwa, restoreRemoteConnection } from './remotePwaMock';

// The web client's half of "one screen sets a terminal's size"; the host's half is terminalSizeOwners.test.ts.
interface Call { channel: string; args: JsonValue[] }
const optionsSchema = boundary.object({ claim: boundary.boolean, viewerId: boundary.string });
const claimOf = (call: Call) => decodeBoundary(call.args[3], optionsSchema).claim;
const DESKTOP = { cols: 125, rows: 30, viewerId: 'window', label: 'studio' };

/** Records the terminal calls of the connected client, and answers each resize as a host where a claim wins. */
async function open(page: Page) {
  const calls: Call[] = [];
  let desktopOwns = false;
  let desktop = DESKTOP;
  /** How long the host takes to answer a claim; a phone's connection can be that slow. */
  let claimDelay = 0;
  /** Resizes the host refuses from now on, as a request lost to a bad connection would fail. */
  let failResizes = 0;
  await openConnectedRemotePwa(page, { panelTitles: ['claude', 'shell'] });
  await page.route('http://anim-pane.test/**', async route => {
    // SAFETY: the test route receives the remote invoke envelope this client sends.
    const call = JSON.parse(route.request().postData() ?? '{}') as Call;
    if (call.channel?.startsWith('terminal:')) calls.push(call);
    if (call.channel !== 'terminal:resize') return route.fallback();
    if (failResizes > 0) {
      failResizes -= 1;
      return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { message: 'connection lost' } }) });
    }
    const [, cols, rows] = call.args;
    const options = decodeBoundary(call.args[3], optionsSchema);
    if (options.claim) desktopOwns = false;
    const result = desktopOwns ? { ...desktop, owned: false } : { cols, rows, viewerId: options.viewerId, label: 'phone', owned: true };
    if (options.claim && claimDelay > 0) await new Promise(resolve => setTimeout(resolve, claimDelay));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, result }) });
    calls.push({ channel: ANSWERED, args: [options.claim] });
  });
  const tab = page.getByRole('tab', { name: 'shell', exact: true });
  await tab.click();
  // The tab that was open first may still be answering, so wait for this one.
  const panelId = 'anim-panel-1';
  await expect.poll(() => calls.some(call => call.channel === 'terminal:setVisibility' && call.args[0] === panelId && call.args[1] === true)).toBe(true);
  // A visibility request is recorded before its answer; hydration reads the snapshot only after that answer.
  await expect.poll(() => calls.some(call => call.channel === 'terminal:getState' && call.args[0] === panelId)).toBe(true);
  return {
    calls,
    panelId,
    desktopTakesIt: async (rows = DESKTOP.rows) => {
      desktopOwns = true;
      desktop = { ...DESKTOP, rows };
      await emitRemoteHostEvent(page, 'terminal:size', { panelId, ...desktop });
    },
    slowClaims: (ms: number) => { claimDelay = ms; },
    failResizes: (count: number) => { failResizes = count; },
    claims: () => calls.filter(call => call.channel === 'terminal:resize' && call.args[0] === panelId).map(claimOf),
  };
}

/** Recorded once the host has answered a resize. */
const ANSWERED = 'answered:terminal:resize';

const line = (page: Page) => page.getByTestId('terminal-size-owner');
/** The rows the shown terminal draws. */
const visibleRows = (page: Page) => page.locator('.xterm-rows').locator('visible=true').first().evaluate(rows => rows.childElementCount);

test('opening a terminal fits it to this screen before its content is read', async ({ page }) => {
  const { calls, panelId } = await open(page);
  const opened = calls.filter(call => call.args[0] === panelId).map(call => call.channel);
  expect(opened.indexOf('terminal:resize')).toBeLessThan(opened.indexOf('terminal:getState'));
  expect(calls.find(call => call.channel === 'terminal:resize' && call.args[0] === panelId)!.args[3]).toMatchObject({ claim: true });
});

test('follows the desktop, and takes the size back with a tap', async ({ page }) => {
  const { claims, desktopTakesIt } = await open(page);
  await desktopTakesIt();
  await expect(line(page)).toHaveText('Sized to fit studio. Tap to fit this screen.');
  await expect.poll(() => claims().at(-1)).toBe(false);

  const before = claims().length;
  await line(page).click();
  await expect(line(page)).toHaveCount(0);
  expect(claims().slice(before).filter(Boolean)).toHaveLength(1);
});

test('a layout change while the host answers a tap claims only once', async ({ page }) => {
  const { claims, desktopTakesIt, slowClaims } = await open(page);
  await desktopTakesIt();
  await expect(line(page)).toBeVisible();
  slowClaims(400);
  const before = claims().length;
  await line(page).click();
  await expect.poll(() => claims().slice(before)).toContain(true);
  for (let i = 0; i < 3; i += 1) {
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await page.waitForTimeout(80);
  }
  await expect(line(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(claims().slice(before).filter(Boolean)).toHaveLength(1);
});

test('a size event newer than a resize reply wins over it', async ({ page }) => {
  const { claims, desktopTakesIt, slowClaims } = await open(page);
  await desktopTakesIt();
  await expect(line(page)).toBeVisible();
  slowClaims(400);
  const before = claims().length;
  await line(page).click();
  await expect.poll(() => claims().slice(before)).toContain(true);
  // The desktop takes it back before the host's reply to the tap reaches this phone.
  await desktopTakesIt(41);
  await page.waitForTimeout(700);
  await expect(line(page)).toBeVisible();
  await expect.poll(() => visibleRows(page)).toBe(41);
});

test('a layout change after a failed resize is still reported', async ({ page }) => {
  const { calls, panelId, failResizes } = await open(page);
  const sizes = () => calls.filter(call => call.channel === 'terminal:resize' && call.args[0] === panelId).map(call => `${call.args[1]}x${call.args[2]}`);
  const viewport = page.viewportSize()!;
  failResizes(1);
  const before = sizes().length;
  await page.setViewportSize({ width: viewport.width, height: viewport.height - 120 });
  await expect.poll(() => sizes().length).toBeGreaterThan(before);
  const failed = sizes().at(-1);
  // The host never took that size, and the screen changes again: the new size goes out too.
  // (The refused size may be sent again first; only a different one shows the change was reported.)
  await page.setViewportSize({ width: viewport.width, height: viewport.height - 240 });
  await expect.poll(() => sizes().slice(before + 1).some(size => size !== failed)).toBe(true);
});

for (const how of ['typing', 'the input bar'] as const) {
  test(`input sent by ${how} reaches the host after the resize that takes the size`, async ({ page }) => {
    // The input bar is a phone's.
    if (how === 'the input bar') await page.setViewportSize({ width: 390, height: 844 });
    const { calls, panelId, desktopTakesIt, slowClaims } = await open(page);
    await desktopTakesIt();
    await expect(line(page)).toBeVisible();
    slowClaims(400);
    const from = calls.length;
    if (how === 'typing') {
      await page.locator('.xterm').locator('visible=true').first().locator('.xterm-helper-textarea').focus();
      await page.keyboard.press('x');
    } else {
      const shell = page.getByRole('tabpanel', { name: 'shell' });
      await shell.getByPlaceholder('Type command or prompt...').fill('ls');
      await shell.getByRole('button', { name: 'Send input' }).click();
    }
    await expect.poll(() => calls.slice(from).some(call => call.channel === 'terminal:input' && call.args[0] === panelId)).toBe(true);
    const later = calls.slice(from).map(call => call.channel);
    expect(later.indexOf(ANSWERED)).toBeGreaterThanOrEqual(0);
    expect(later.indexOf(ANSWERED)).toBeLessThan(later.indexOf('terminal:input'));
  });
}

test('input waits for the claim\'s own answer, even when a newer replay finishes first', async ({ page }) => {
  const { calls, panelId, desktopTakesIt, slowClaims } = await open(page);
  await desktopTakesIt();
  await expect(line(page)).toBeVisible();
  slowClaims(1_500);
  const from = calls.length;
  await page.locator('.xterm').locator('visible=true').first().locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('x');
  await expect.poll(() => calls.slice(from).some(call => call.channel === 'terminal:resize')).toBe(true);
  // The desktop is used meanwhile: this screen replays at its size, quickly, while the claim is still out.
  await desktopTakesIt();
  await expect.poll(() => calls.slice(from).some(call => call.channel === 'terminal:input' && call.args[0] === panelId), { timeout: 10_000 }).toBe(true);
  const later = calls.slice(from);
  const claimAnswered = later.findIndex(call => call.channel === ANSWERED && call.args[0] === true);
  expect(claimAnswered).toBeGreaterThanOrEqual(0);
  expect(claimAnswered).toBeLessThan(later.findIndex(call => call.channel === 'terminal:input'));
});

test('a finger takes the size back with a tap in the terminal, not with a swipe', async ({ page }) => {
  const { claims, desktopTakesIt } = await open(page);
  await desktopTakesIt();
  await expect(line(page)).toBeVisible();
  const before = claims().length;
  // Real touches, which xterm handles itself: the browser then sends no click.
  const cdp = await page.context().newCDPSession(page);
  const box = (await page.locator('.xterm-screen').locator('visible=true').first().boundingBox())!;
  const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + 150 + x, y: box.y + 60 }],
  });
  await touch('touchStart');
  for (const x of [-20, -60, -100]) await touch('touchMove', x);
  await touch('touchEnd');
  await page.waitForTimeout(300);
  expect(claims().slice(before)).not.toContain(true);
  await expect(line(page)).toBeVisible();

  await touch('touchStart');
  await touch('touchEnd');
  await expect(line(page)).toHaveCount(0);
  expect(claims().slice(before)).toContain(true);
});

test('a finger pans up and down over a full-screen program taller than this screen', async ({ page }) => {
  const { panelId, desktopTakesIt } = await open(page);
  await desktopTakesIt(90);
  await expect(line(page)).toBeVisible();
  await page.waitForTimeout(500);
  await emitRemoteHostEvent(page, 'terminal:output', { panelId, output: '\x1b[?1049h\x1b[Htop row' });
  await expect.poll(() => page.locator('.xterm-rows').locator('visible=true').first().textContent()).toContain('top row');
  const container = page.locator('.xterm').locator('visible=true').first().locator('xpath=..');
  await expect.poll(() => container.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  await container.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const bottom = await container.evaluate(element => element.scrollTop);
  const cdp = await page.context().newCDPSession(page);
  const box = (await container.boundingBox())!;
  const at = (y: number) => [{ x: box.x + 100, y: box.y + y }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(100) });
  for (const y of [140, 200, 300]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(y) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  expect(await container.evaluate(element => element.scrollTop)).toBeLessThan(bottom - 100);
});

test('a hidden page gives the size up and takes it again when it is back', async ({ page }) => {
  const { calls, claims } = await open(page);
  const setPage = (state: string) => page.evaluate(next => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => next });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  const from = calls.length;
  await setPage('hidden');
  await expect.poll(() => calls.slice(from).some(call => call.channel === 'terminal:setVisibility' && call.args[1] === false)).toBe(true);

  const before = claims().length;
  await setPage('visible');
  await expect.poll(() => claims().slice(before)).toContain(true);
});

test('another tab gives the size up; a reconnect alone never takes it', async ({ page }) => {
  const { calls, claims, desktopTakesIt, panelId } = await open(page);
  await desktopTakesIt();
  await expect(line(page)).toBeVisible();
  const before = claims().length;
  await dropRemoteConnection(page);
  await restoreRemoteConnection(page);
  await expect.poll(() => claims().length, { timeout: 15_000 }).toBeGreaterThan(before);
  expect(claims().slice(before)).not.toContain(true);

  await page.getByRole('tab', { name: 'claude', exact: true }).click();
  await expect.poll(() => calls.some(call => call.channel === 'terminal:setVisibility' && call.args[0] === panelId && call.args[1] === false)).toBe(true);
});

test('a read-only viewer replays the snapshot at the grid that came with it', async ({ page }) => {
  await openConnectedRemotePwa(page, { panelTitles: ['claude', 'shell'] });
  // A read-only device's token; the page opens again with it.
  await page.addInitScript(() => {
    const key = 'pane.remotePwa.savedProfiles';
    // SAFETY: the mock seeded this list just before, in this shape.
    const saved = JSON.parse(window.localStorage.getItem(key) ?? '[]') as Array<{ token: string }>;
    window.localStorage.setItem(key, JSON.stringify(saved.map(profile => ({ ...profile, token: `pane_read_${profile.token}` }))));
  });
  await page.route('http://anim-pane.test/**', async route => {
    // SAFETY: the test route receives the remote invoke envelope this client sends.
    const call = JSON.parse(route.request().postData() ?? '{}') as Call;
    // The separate lookup still has the size from before the owner's last resize.
    const result = call.channel === 'mission-control:snapshots'
      ? { snapshots: [{ panelId: 'anim-panel-1', text: '', lastActivityAt: null, cols: 125, rows: 30 }] }
      : call.channel === 'terminal:getState' && call.args[0] === 'anim-panel-1'
        ? { scrollbackBuffer: 'watched\r\n', grid: { cols: 90, rows: 23 } }
        : null;
    if (!result) return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, result }) });
  });
  await reloadRemotePwa(page);
  await page.getByRole('tab', { name: 'shell', exact: true }).click();
  await expect.poll(() => page.locator('.xterm-rows').locator('visible=true').first().textContent()).toContain('watched');
  await expect.poll(() => visibleRows(page)).toBe(23);
});
