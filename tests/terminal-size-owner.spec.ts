import { expect, test, type Locator, type Page } from '@playwright/test';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import { xtermEvaluate } from './terminalXterm';

// The window's half of "one screen sets a terminal's size"; the host's half is terminalSizeOwners.test.ts.
const now = new Date(0).toISOString();
const project = { id: 620, name: 'Size fixture', path: '/tmp/size-fixture', active: true, created_at: now, updated_at: now };
const session = {
  id: 'size-session', name: 'Size pane', worktreePath: project.path, prompt: '', status: 'stopped', createdAt: now, lastActivity: now,
  output: [], jsonMessages: [], isRunning: false, permissionMode: 'ignore', projectId: project.id, displayOrder: 0, isFavorite: false,
  toolType: 'none', archived: false,
  gitStatus: { state: 'clean', ahead: 0, behind: 0, hasUncommittedChanges: false, hasUntrackedFiles: false, filesChanged: 0 },
};
const panel = (id: string, title: string, position: number, isActive: boolean) => ({
  id, sessionId: session.id, type: 'terminal', title,
  state: { isActive, hasBeenViewed: true, customState: { isInitialized: true } },
  metadata: { createdAt: now, lastActiveAt: now, position, permanent: false },
});
// The Pane's own dock shell, which every Pane has.
const dock = { ...panel('size-dock', 'Terminal', 0, false), state: { isActive: false, hasBeenViewed: true, customState: { isInitialized: false } }, metadata: { createdAt: now, lastActiveAt: now, position: 0, permanent: true } };
const main = panel('size-main', 'Main', 1, true);
const other = panel('size-other', 'Other', 2, false);
// Taller than the window, as a phone's grid often is.
const PHONE = { cols: 48, rows: 70, viewerId: 'phone', label: 'iPhone' };

interface Resize { cols: number; rows: number; claim: boolean; owned: boolean }

declare global {
  interface Window {
    /** Each grid change, and whether the loading overlay was on screen when it happened. */
    __gridChanges?: boolean[];
    __sizeHost?: { resizes: Resize[]; phoneTakesIt(): void; phoneLeaves(): void; redrawDuringNextRead(text: string): void };
  }
}

/** A host that gives the size to whoever used the terminal last, and announces it. */
async function open(page: Page, platform: 'darwin' | 'win32' = 'darwin'): Promise<Locator> {
  await installElectronApiMock(page, {
    platform, initialConfig: {}, initialProjects: [project], initialSessions: [session], initialPanels: [dock, main, other],
    initialTerminalStates: { [main.id]: { scrollbackBuffer: 'ready\r\n' }, [other.id]: { scrollbackBuffer: 'ready\r\n' } },
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.evaluate(({ panelId, sessionId, phone }) => {
    const invoke = window.electronAPI.invoke;
    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const mock = (window as typeof window & {
      __paneTestElectronMock: { emitPanelTerminalOutput(sessionId: string, panelId: string, output: string): void; emitTerminalSize(size: { panelId: string; cols: number; rows: number; viewerId: string; label: string }): void };
    }).__paneTestElectronMock;
    let mine = { cols: 80, rows: 24, viewerId: 'window', label: 'studio' };
    let phoneOwns = false;
    const resizes: Resize[] = [];
    let redraw: string | null = null;
    let screen: string | null = null;
    window.__sizeHost = {
      resizes,
      phoneTakesIt: () => { phoneOwns = true; mock.emitTerminalSize({ panelId, ...phone }); },
      phoneLeaves: () => { phoneOwns = false; mock.emitTerminalSize({ panelId, ...mine }); },
      redrawDuringNextRead: text => { redraw = text; },
    };
    window.electronAPI.invoke = async (channel: string, ...args: unknown[]) => {
      if (channel === 'terminal:getState' && args[0] === panelId && (redraw !== null || screen !== null)) {
        // The program redraws after the host took this snapshot and before it arrives.
        const state = { scrollbackBuffer: screen ?? 'half drawn' };
        if (redraw !== null) {
          screen = redraw;
          mock.emitPanelTerminalOutput(sessionId, panelId, `\x1b[2J\x1b[H${redraw}`);
          redraw = null;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
        return state;
      }
      if (channel !== 'terminal:resize' || args[0] !== panelId) return invoke(channel, ...args);
      // SAFETY: the app's own resize request, whose shape this spec checks below.
      const options = args[3] as { claim: boolean; viewerId: string };
      mine = { ...mine, cols: Number(args[1]), rows: Number(args[2]), viewerId: options.viewerId };
      if (options.claim) phoneOwns = false;
      resizes.push({ cols: mine.cols, rows: mine.rows, claim: options.claim, owned: !phoneOwns });
      return { ...(phoneOwns ? phone : mine), owned: !phoneOwns };
    };
  }, { panelId: main.id, sessionId: session.id, phone: PHONE });
  await page.getByRole('button', { name: `Expand project ${project.name}`, exact: true }).click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  const tab = page.getByRole('tabpanel', { name: main.title });
  await expect(tab.locator('.xterm-screen')).toBeVisible({ timeout: 15_000 });
  await settled(tab);
  return tab;
}

const settled = (tab: Locator) => expect(tab.getByTestId('terminal-activation-mask')).toHaveCount(0, { timeout: 15_000 });
const grid = (tab: Locator) => xtermEvaluate(tab, terminal => `${terminal.cols}x${terminal.rows}`);
const resizes = (page: Page) => page.evaluate(() => window.__sizeHost!.resizes);
const line = (tab: Locator) => tab.getByTestId('terminal-size-owner');

test('opening a terminal takes its size, and the window follows a phone that takes it', async ({ page }) => {
  const tab = await open(page);
  expect((await resizes(page))[0]).toMatchObject({ claim: true, owned: true });
  await expect(line(tab)).toHaveCount(0);

  await page.evaluate(() => window.__sizeHost!.phoneTakesIt());
  await expect.poll(() => grid(tab)).toBe('48x70');
  await expect(line(tab)).toHaveText('Sized to fit iPhone. Click to fit this window.');
  await settled(tab);
  // The line never covers the last row, where the prompt is.
  const bottom = (locator: Locator) => locator.evaluate(element => element.getBoundingClientRect().bottom);
  const top = await line(tab).evaluate(element => element.getBoundingClientRect().top);
  expect(await bottom(tab.locator('.xterm-screen'))).toBeLessThanOrEqual(top);

  // A new window shape is reported, and changes nothing here until someone uses the terminal.
  const viewport = page.viewportSize()!;
  const before = (await resizes(page)).length;
  await page.setViewportSize({ width: viewport.width - 120, height: viewport.height - 80 });
  await expect.poll(async () => (await resizes(page)).length).toBeGreaterThan(before);
  expect((await resizes(page)).slice(before).every(resize => !resize.claim)).toBe(true);
  expect(await grid(tab)).toBe('48x70');
  const gap = async () => await line(tab).evaluate(element => element.getBoundingClientRect().top) - await bottom(tab.locator('.xterm-screen'));
  await expect.poll(gap).toBeGreaterThanOrEqual(0);
});

for (const [how, use] of [
  ['clicking the line', (_page: Page, tab: Locator) => line(tab).click()],
  ['clicking in it', (_page: Page, tab: Locator) => tab.locator('.xterm-screen').click()],
  ['typing in it', async (page: Page, tab: Locator) => { await tab.locator('.xterm-helper-textarea').focus(); await page.keyboard.press('a'); }],
] as const) {
  test(`${how} takes the size back`, async ({ page }) => {
    const tab = await open(page);
    const fitted = await grid(tab);
    await page.evaluate(() => window.__sizeHost!.phoneTakesIt());
    await expect(line(tab)).toBeVisible();
    await settled(tab);

    await use(page, tab);
    await expect.poll(() => grid(tab)).toBe(fitted);
    await expect(line(tab)).toHaveCount(0);
  });
}

for (const platform of ['darwin', 'win32'] as const) test(`a modifier key alone is not typing (${platform})`, async ({ page }) => {
  const tab = await open(page, platform);
  await page.evaluate(() => window.__sizeHost!.phoneTakesIt());
  await expect(line(tab)).toBeVisible();
  await settled(tab);
  // Windows programs can ask for every key, modifiers included.
  await page.evaluate(({ sessionId, panelId }) => {
    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    (window as typeof window & { __paneTestElectronMock: { emitPanelTerminalOutput(sessionId: string, panelId: string, output: string): void } })
      .__paneTestElectronMock.emitPanelTerminalOutput(sessionId, panelId, '\x1b[?9001h');
  }, { sessionId: session.id, panelId: main.id });
  await tab.locator('.xterm-helper-textarea').focus();
  for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock']) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  expect((await resizes(page)).at(-1)).toMatchObject({ owned: false });
  await expect(line(tab)).toBeVisible();
});

for (const focused of [true, false]) test(`the loading overlay covers every grid change a handoff makes, and lifts after it (window ${focused ? 'focused' : 'on another monitor, unfocused'})`, async ({ page }) => {
  const tab = await open(page);
  if (!focused) {
    await page.evaluate(() => {
      // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
      (window as typeof window & { __paneTestElectronMock: { emitWindowFocusChanged(focused: boolean): void } }).__paneTestElectronMock.emitWindowFocusChanged(false);
    });
  }
  await tab.locator('.xterm').evaluate(element => {
    const owner = element.closest('[role="tabpanel"]')!;
    const changes: boolean[] = [];
    window.__gridChanges = changes;
    let last = '';
    new ResizeObserver(() => {
      const size = `${element.querySelector('.xterm-screen')?.clientWidth}x${element.querySelector('.xterm-screen')?.clientHeight}`;
      if (size === last) return;
      last = size;
      changes.push(owner.querySelector('[data-testid="terminal-activation-mask"]') !== null);
    }).observe(element.querySelector('.xterm-screen')!);
  });
  // The observer's first reading is the grid as it was.
  await expect.poll(() => page.evaluate(() => window.__gridChanges!.length)).toBe(1);
  const changes = () => page.evaluate(() => window.__gridChanges!.slice(1));
  await page.evaluate(() => window.__sizeHost!.phoneTakesIt());
  await expect.poll(() => grid(tab)).toBe('48x70');
  await settled(tab);
  await page.evaluate(() => window.__sizeHost!.phoneLeaves());
  await expect(line(tab)).toHaveCount(0);
  await settled(tab);
  expect((await changes()).length).toBeGreaterThanOrEqual(2);
  expect(await changes()).not.toContain(false);
});

test('a redraw that arrives while the window reads the screen is not wiped', async ({ page }) => {
  const tab = await open(page);
  await page.evaluate(() => {
    window.__sizeHost!.redrawDuringNextRead('whole frame');
    window.__sizeHost!.phoneTakesIt();
  });
  await expect(line(tab)).toBeVisible();
  await settled(tab);
  await expect.poll(() => xtermEvaluate(tab, terminal => terminal.buffer.active.getLine(0)?.translateToString(true))).toBe('whole frame');
});

test('the window fits again when the phone leaves, without claiming', async ({ page }) => {
  const tab = await open(page);
  const fitted = await grid(tab);
  await page.evaluate(() => window.__sizeHost!.phoneTakesIt());
  await expect(line(tab)).toBeVisible();
  await settled(tab);
  const before = (await resizes(page)).length;

  await page.evaluate(() => window.__sizeHost!.phoneLeaves());
  await expect.poll(() => grid(tab)).toBe(fitted);
  await expect(line(tab)).toHaveCount(0);
  await settled(tab);
  expect((await resizes(page)).slice(before).some(resize => resize.claim)).toBe(false);
});

test('a hidden tab leaves the phone its size, and takes it when shown', async ({ page }) => {
  const tab = await open(page);
  const fitted = await grid(tab);
  await page.getByRole('tab', { name: other.title }).click();
  await settled(page.getByRole('tabpanel', { name: other.title }));
  const before = (await resizes(page)).length;
  await page.evaluate(() => window.__sizeHost!.phoneTakesIt());
  await page.waitForTimeout(500);
  expect((await resizes(page)).length).toBe(before);

  await page.getByRole('tab', { name: main.title }).click();
  await expect.poll(() => grid(tab)).toBe(fitted);
  await expect(line(tab)).toHaveCount(0);
  expect((await resizes(page))[before]).toMatchObject({ claim: true });
});
