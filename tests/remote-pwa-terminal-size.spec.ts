import { expect, test, type Page } from '@playwright/test';
import { boundary, decodeBoundary, type JsonValue } from '../shared/validation/boundaryDecoder';
import { dropRemoteConnection, emitRemoteHostEvent, openConnectedRemotePwa, restoreRemoteConnection } from './remotePwaMock';

// The web client's half of "one screen sets a terminal's size"; the host's half is terminalSizeOwners.test.ts.
interface Call { channel: string; args: JsonValue[] }
const optionsSchema = boundary.object({ claim: boundary.boolean, viewerId: boundary.string });
const claimOf = (call: Call) => decodeBoundary(call.args[3], optionsSchema).claim;
const DESKTOP = { cols: 125, rows: 30, viewerId: 'window', label: 'studio' };

/** Records the terminal calls of the connected client, and answers each resize as a host where a claim wins. */
async function open(page: Page) {
  const calls: Call[] = [];
  let desktopOwns = false;
  await openConnectedRemotePwa(page, { panelTitles: ['claude', 'shell'] });
  await page.route('http://anim-pane.test/**', async route => {
    // SAFETY: the test route receives the remote invoke envelope this client sends.
    const call = JSON.parse(route.request().postData() ?? '{}') as Call;
    if (call.channel?.startsWith('terminal:')) calls.push(call);
    if (call.channel !== 'terminal:resize') return route.fallback();
    const [, cols, rows] = call.args;
    const options = decodeBoundary(call.args[3], optionsSchema);
    if (options.claim) desktopOwns = false;
    const result = desktopOwns ? { ...DESKTOP, owned: false } : { cols, rows, viewerId: options.viewerId, label: 'phone', owned: true };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, result }) });
  });
  const tab = page.getByRole('tab', { name: 'shell', exact: true });
  await tab.click();
  // The tab that was open first may still be answering, so wait for this one.
  const panelId = 'anim-panel-1';
  await expect.poll(() => calls.some(call => call.channel === 'terminal:setVisibility' && call.args[0] === panelId && call.args[1] === true)).toBe(true);
  return {
    calls,
    panelId,
    desktopTakesIt: async () => { desktopOwns = true; await emitRemoteHostEvent(page, 'terminal:size', { panelId, ...DESKTOP }); },
    claims: () => calls.filter(call => call.channel === 'terminal:resize' && call.args[0] === panelId).map(claimOf),
  };
}

const line = (page: Page) => page.getByTestId('terminal-size-owner');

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
  // One tap may claim more than once: a layout change before the host answers repeats it.
  expect(claims().slice(before)).toContain(true);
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
