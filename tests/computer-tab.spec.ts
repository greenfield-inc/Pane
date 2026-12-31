import { expect, test, type Page } from '@playwright/test';
import type { ComputerScreenAnswer } from '../shared/types/computerScreen';
import type { MachineState } from '../shared/types/machineConnections';
import { computer, installStandInComputers } from './computerScreensFixture';
import { gotoApp } from './electronApiMock';
import { dismissStartupDialogs, dragSessionOntoTile, installSessionsFixture, layoutBox, sessionFixture } from './orchestrationSessionsFixture';

// Another computer's screen as a tab (docs/REMOTE_SCREEN.md), against stand-in computers with made-up pictures.

const THIS_MAC: MachineState = { id: 'local', label: 'travel-laptop', kind: 'local', status: 'online', offlineSince: null, installId: 'install-here' };
const STUDIO = computer('studio', 'studio-mac');
const COMPUTERS = [
  THIS_MAC, STUDIO,
  computer('warehouse', 'warehouse-office-mini'),
  computer('design', 'design-imac'),
  computer('garage', 'garage-mini', { status: 'offline' }),
];

async function start(page: Page, { machines = COMPUTERS, answers = {} }: { machines?: MachineState[]; answers?: Record<string, ComputerScreenAnswer> } = {}) {
  // CI runs on Linux, where Pane's own keys are Ctrl's.
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' }));
  await installSessionsFixture(page, [
    sessionFixture('sale', 'Spring sale launch', '', '', new Date(0).toISOString()),
    sessionFixture('speed', 'Checkout speed', '', '', new Date(0).toISOString()),
  ], [], { machineConnections: { machines, reads: {} }, rememberPaneLayouts: true });
  await installStandInComputers(page, answers);
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await openSession(page, 'sale');
}

const openSession = (page: Page, id: 'sale' | 'speed') => page.getByTestId(`orchestration-session-${id}`).click();
const tab = (page: Page, name = 'studio-mac') => page.getByRole('tab', { name, exact: true });
const picture = (page: Page) => page.getByTestId('computer-picture');
const live = (page: Page) => page.locator('[data-testid="computer-panel"][data-phase="live"]');
const log = (page: Page) => page.evaluate(() => window.standIn.log);
const sent = (page: Page) => page.evaluate(() => window.standIn.sent);

async function add(page: Page, name = 'studio-mac') {
  await page.getByRole('button', { name: 'Add tool' }).first().click();
  await page.getByRole('menuitem', { name }).click();
}

async function openStudio(page: Page) {
  await add(page);
  await expect(live(page)).toBeVisible();
}

test('the plus menu lists the person’s computers, and one opens beside the chat', async ({ page }) => {
  await start(page, {
    machines: [...COMPUTERS, computer('teammate', 'someone-elses-mac', { mine: undefined })],
    answers: { design: { state: 'refused', code: 'ERR_REMOTE_SCREEN_OFF', message: '' } },
  });
  await page.getByRole('button', { name: 'Add tool' }).first().click();
  const menu = page.getByRole('menu');
  await expect(menu.getByText('Computers', { exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'design-imac' })).toContainText('Set up');
  await expect(menu.getByRole('menuitem', { name: 'garage-mini' })).toBeDisabled();
  await expect(menu.getByRole('menuitem', { name: 'garage-mini' })).toContainText('Offline');
  await expect(menu).not.toContainText('travel-laptop');
  await expect(menu).not.toContainText('someone-elses-mac');
  await menu.getByRole('menuitem', { name: 'studio-mac' }).click();
  await expect(live(page)).toBeVisible();
  // Beside the chat, which stays, and the keyboard isn't the other computer's until its picture is clicked.
  await expect(page.locator('[data-panel-group-id]')).toHaveCount(2);
  await expect(picture(page)).toHaveAttribute('data-has-keys', 'false');
  // Chosen again, it goes to the same tab.
  await add(page);
  await expect(tab(page)).toHaveCount(1);
  expect(await log(page)).toEqual(['open studio']);
});

test('with five or more computers, the rest are behind More computers', async ({ page }) => {
  await start(page, { machines: [...COMPUTERS, computer('print', 'print-room-mini'), computer('desk', 'front-desk-mini')] });
  await page.getByRole('button', { name: 'Add tool' }).first().click();
  await expect(page.getByRole('menuitem', { name: 'design-imac' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'studio-mac' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'More computers' }).click();
  await page.getByRole('textbox', { name: 'Find a computer' }).fill('studio');
  await expect(page.getByRole('menu', { name: 'More computers' }).getByRole('menuitem')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(live(page)).toBeVisible();
  // Used last, it now lists first.
  await page.getByRole('button', { name: 'Add tool' }).first().click();
  await expect(page.getByRole('menuitem', { name: 'studio-mac' })).toBeVisible();
});

test('a computer that isn’t set up says what is missing, and opens by itself after', async ({ page }) => {
  await start(page, { answers: { studio: { state: 'refused', code: 'ERR_REMOTE_SCREEN_OFF', message: '' } } });
  await add(page);
  await expect(page.getByTestId('computer-setup')).toContainText('Set up studio-mac once');
  await expect(page.getByTestId('computer-setup')).toContainText('Use this Mac from your other computers');
  await page.evaluate(() => { window.standIn.answers = {}; });
  await expect(live(page)).toBeVisible({ timeout: 8_000 });
});

test('it drags below another tab on its side, never onto the chat, and expands and collapses', async ({ page }) => {
  await start(page);
  await openStudio(page);
  await page.getByRole('button', { name: 'Add tool' }).click();
  await page.getByRole('menuitem', { name: 'Browser' }).click();
  await tab(page).click();
  const groups = page.locator('[data-panel-group-id]');
  await expect(groups).toHaveCount(2);
  const [chat, side] = [await layoutBox(groups.first()), await layoutBox(groups.last())];
  const dragTo = async (x: number, y: number) => {
    await tab(page).hover();
    await page.mouse.down();
    await page.mouse.move(x, y - 40, { steps: 8 });
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.up();
  };
  await dragTo(chat.x + chat.width / 2, chat.y + chat.height / 2);
  await expect(groups).toHaveCount(2);
  await expect(groups.last().getByRole('tab', { name: 'studio-mac' })).toBeVisible();
  await dragTo(side.x + side.width / 2, side.y + side.height - 12);
  await expect(groups).toHaveCount(3);
  await expect(groups.last().getByRole('tab')).toHaveCount(1);
  await expect(groups.last().getByRole('tab', { name: 'studio-mac' })).toBeVisible();
  await expect(live(page)).toBeVisible();

  const before = await layoutBox(picture(page));
  await groups.last().getByTestId('expand-tab').click();
  await expect.poll(async () => (await layoutBox(picture(page))).width).toBeGreaterThan(before.width * 1.3);
  // It stays: a tab's page that isn't drawn collapses after a second (BrowserLayer).
  await page.waitForTimeout(1_300);
  expect((await layoutBox(picture(page))).width).toBeGreaterThan(before.width * 1.3);
  await page.getByTestId('expanded-bar').getByRole('button', { name: /^Collapse/ }).click();
  await expect.poll(async () => Math.round((await layoutBox(picture(page))).width)).toBe(Math.round(before.width));
  expect(await log(page)).toEqual(['open studio']);
});

test('minimized, it stays live in every Session, moves, and goes back where it was', async ({ page }) => {
  await start(page);
  await openStudio(page);
  await page.getByRole('button', { name: 'Minimize to a small picture' }).click();
  const small = page.getByTestId('small-screen');
  await expect(small).toBeVisible();
  await expect(tab(page)).toHaveCount(0);

  await openSession(page, 'speed');
  await expect(small).toBeVisible();
  const at = await layoutBox(small);
  await page.mouse.move(at.x + 100, at.y + 60);
  await page.mouse.down();
  await page.mouse.move(at.x - 100, at.y - 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await layoutBox(small)).x)).toBe(Math.round(at.x - 200));

  // Another tab of the same computer takes the picture; the small one steps aside, and comes back.
  await openStudio(page);
  await expect(small).toHaveCount(0);
  await page.getByRole('button', { name: 'Close studio-mac' }).click();
  await expect(small).toBeVisible();

  await small.getByRole('button', { name: 'Go back to studio-mac’s screen' }).click();
  await expect(live(page)).toBeVisible();
  await expect(page.locator('[data-panel-group-id]').last().getByRole('tab', { name: 'studio-mac' })).toBeVisible();
  await expect(small).toHaveCount(0);
  expect(await log(page)).toEqual(['open studio']);

  await page.getByRole('button', { name: 'Minimize to a small picture' }).click();
  await small.getByRole('button', { name: 'Close studio-mac' }).click();
  await expect(small).toHaveCount(0);
  await expect(tab(page)).toHaveCount(0);
  expect(await log(page)).toEqual(['open studio', 'close studio']);
});

test('the same computer in two Sessions carries on with one connection, and its last tab ends it', async ({ page }) => {
  await start(page);
  await openStudio(page);
  await openSession(page, 'speed');
  await openStudio(page);
  await openSession(page, 'sale');
  await expect(live(page)).toBeVisible();
  expect(await log(page)).toEqual(['open studio']);
  await page.getByRole('button', { name: 'Close studio-mac' }).click();
  await expect.poll(() => log(page)).toEqual(['open studio', 'close studio']);
});

test('side by side, the Session clicked last is live and the other is paused with its last picture', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await start(page);
  await openStudio(page);
  await openSession(page, 'speed');
  await openStudio(page);
  const stage = await layoutBox(page.getByTestId('session-tile-layout'));
  await dragSessionOntoTile(page, 'orchestration-session-sale', { x: stage.x + stage.width - 20, y: stage.y + stage.height / 2 });
  await expect(page.getByTestId('session-tile-header')).toHaveCount(2);
  const paused = page.locator('[data-testid="computer-panel"][data-phase="paused"]');
  await expect(live(page)).toHaveCount(1);
  await expect(paused).toHaveCount(1);
  const pausedIn = (await paused.getByRole('status').textContent()) ?? '';
  expect(pausedIn).toMatch(/Paused · live in (Checkout speed|Spring sale launch)/);
  // The kept picture isn't blank.
  expect(await paused.locator('canvas').evaluate(node => node instanceof HTMLCanvasElement && node.getContext('2d')?.getImageData(400, 300, 1, 1).data[3])).toBe(255);
  await paused.getByTestId('computer-picture').click();
  await expect(live(page)).toHaveCount(1);
  await expect(paused.getByRole('status')).not.toHaveText(pausedIn);
  expect(await log(page)).not.toContain('close studio');
});

test('a phone keeps the screen until “Use it here”, and can take it back', async ({ page }) => {
  await start(page, { answers: { studio: { state: 'used', by: 'iPhone Duo' } } });
  await add(page);
  await expect(page.getByTestId('computer-panel')).toContainText('Paused · iPhone Duo is using studio-mac');
  await page.getByRole('button', { name: 'Use it here' }).click();
  await expect(live(page)).toBeVisible();
  expect(await log(page)).toEqual(['open studio', 'open studio take over']);
  await page.evaluate(() => window.standIn.say({ machineId: 'studio', t: 'line', line: { t: 'ended', reason: 'replaced', by: 'iPhone Duo' } }));
  await expect(page.getByTestId('computer-panel')).toContainText('Paused · iPhone Duo is using studio-mac');
  await expect(picture(page)).toBeVisible();
});

test('a click gives the computer the pointer and keyboard, and holding esc brings the keyboard back', async ({ page }) => {
  await start(page);
  await openStudio(page);
  const box = await layoutBox(picture(page));
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 4);
  await expect(picture(page)).toHaveAttribute('data-has-keys', 'true');
  await expect(page.locator('[data-pane-part="tab-bar"]').getByLabel('Has your keyboard')).toBeVisible();
  const [down, up] = await sent(page);
  expect(down).toMatchObject({ t: 'down', button: 'left', count: 1 });
  expect(down.t === 'down' && Math.abs(down.x - 0.5) < 0.01 && Math.abs(down.y - 0.25) < 0.01).toBe(true);
  expect(up).toMatchObject({ t: 'up', button: 'left' });

  // Pane's own ⌘W goes there too, and the tab says so the first time only.
  await page.evaluate(() => { window.standIn.sent.length = 0; });
  await page.keyboard.press('Meta+KeyW');
  await expect(page.getByTestId('computer-key-note')).toContainText('went to studio-mac. For Pane’s, hold esc first.');
  await expect(tab(page)).toHaveCount(1);
  expect(await sent(page)).toEqual([
    { t: 'key', code: 'MetaLeft', down: true }, { t: 'key', code: 'KeyW', down: true },
    { t: 'key', code: 'KeyW', down: false }, { t: 'key', code: 'MetaLeft', down: false },
  ]);
  // ⌘V puts this Mac's text there first.
  await page.keyboard.press('Meta+KeyV');
  expect(await log(page)).toEqual(['open studio', 'keys studio on', 'paste studio']);

  // A tap of esc goes there; held, it brings the keyboard back and nothing more is sent.
  await page.evaluate(() => { window.standIn.sent.length = 0; });
  await page.keyboard.press('Escape');
  expect(await sent(page)).toEqual([{ t: 'key', code: 'Escape', down: true }, { t: 'key', code: 'Escape', down: false }]);
  await page.keyboard.down('Escape');
  await expect(picture(page)).toHaveAttribute('data-has-keys', 'false');
  await page.keyboard.up('Escape');
  await page.keyboard.press('KeyA');
  expect(await sent(page)).toHaveLength(2);
  expect((await log(page)).at(-1)).toBe('keys studio off');
});

test('Stop on the other computer ends it until it is opened again', async ({ page }) => {
  await start(page);
  await openStudio(page);
  await page.evaluate(() => window.standIn.say({ machineId: 'studio', t: 'line', line: { t: 'ended', reason: 'stopped' } }));
  await expect(page.getByText('Stopped on studio-mac')).toBeVisible();
  await openSession(page, 'speed');
  await openSession(page, 'sale');
  await expect(page.getByText('Stopped on studio-mac')).toBeVisible();
  expect((await log(page)).filter(line => line.startsWith('open'))).toHaveLength(1);
  await page.getByRole('button', { name: 'Open again' }).click();
  await expect(live(page)).toBeVisible();
});

test('picking an open computer brings it back when the split is closed', async ({ page }) => {
  await start(page);
  await openStudio(page);
  await page.getByRole('button', { name: 'Close split' }).click();
  await expect(tab(page)).toHaveCount(0);
  await add(page);
  await expect(live(page)).toBeVisible();
  await expect(tab(page)).toHaveCount(1);
  expect(await log(page)).toEqual(['open studio']);
});
