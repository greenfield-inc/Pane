import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { THEME_CLASSES, type Theme } from '../shared/types/appearance';
import { getThemeCorners, windowBaseFor } from '../shared/theme/themeCatalog';
import { installElectronApiMock, gotoApp } from './electronApiMock';

/**
 * The window base sweep (glass plan, D1). For every shipped theme it opens the
 * main window with the sidebar and a terminal, records which base the window
 * drew (data-pane-base on <html>) and fails when that differs from the theme's
 * corners in shared/theme/themeCatalog.ts: rounded themes draw Layers (rounded
 * platforms over the theme's wash), sharp themes the Hybrid (flat blocks told
 * apart by tone). It also checks the geometry each base promises.
 *
 * Captures land in the Playwright output folder, or in PANE_GLASS_SWEEP_DIR when
 * it is set (the PR's evidence run).
 */

const SWEEP_DIR = process.env.PANE_GLASS_SWEEP_DIR;
// SAFETY: THEME_CLASSES is a closed object literal, so its keys are exactly Theme.
const THEMES = Object.keys(THEME_CLASSES) as Theme[];
const BLACK_THEMES: readonly Theme[] = ['oled', 'dusk-oled', 'night-owl-oled'];

const now = new Date(0).toISOString();
const project = { id: 611, name: 'pane', path: '/tmp/glass-fixture/pane', active: true, created_at: now, updated_at: now };
const session = {
  id: 'glass-session',
  name: 'spring-sale-launch',
  worktreePath: '/tmp/glass-fixture/pane/worktrees/spring-sale-launch',
  prompt: '',
  status: 'stopped',
  createdAt: now,
  lastActivity: now,
  output: [],
  jsonMessages: [],
  isRunning: false,
  permissionMode: 'ignore',
  projectId: project.id,
  displayOrder: 0,
  isFavorite: false,
  toolType: 'none',
  archived: false,
  gitStatus: { state: 'clean', ahead: 0, behind: 0, hasUncommittedChanges: false, hasUntrackedFiles: false, filesChanged: 0 },
};
const otherSession = { ...session, id: 'glass-session-2', name: 'fix-checkout-race', worktreePath: '/tmp/glass-fixture/pane/worktrees/fix-checkout-race', displayOrder: 1 };
const panels = [
  {
    id: 'glass-dock',
    sessionId: session.id,
    type: 'terminal',
    title: 'Terminal',
    state: { isActive: false, hasBeenViewed: true, customState: { isInitialized: false } },
    metadata: { createdAt: now, lastActiveAt: now, position: 0, permanent: true },
  },
  {
    id: 'glass-terminal',
    sessionId: session.id,
    type: 'terminal',
    title: 'Claude Code',
    state: { isActive: true, hasBeenViewed: true, customState: { isInitialized: true } },
    metadata: { createdAt: now, lastActiveAt: now, position: 1, permanent: false },
  },
];
const ESC = '\u001b[';
const scrollback = [
  `${ESC}1;32m➜${ESC}0m ${ESC}1;36mpane${ESC}0m ${ESC}1;34mgit:(${ESC}1;31mspring-sale-launch${ESC}1;34m)${ESC}0m claude`,
  '',
  '> What is left before the sale?',
  '',
  '● fix-checkout-race: tests pass.',
  '● rate-limit-retries: wants approval for a staging migration.',
  '',
  `  ${ESC}32m✓${ESC}0m pnpm test — 412 passed (6.1s)`,
].join('\r\n');

async function openWindow(page: Page, theme: Theme, opts: { highContrast?: boolean; followSystem?: boolean; windowControlsOverlay?: boolean } = {}): Promise<void> {
  const highContrast = opts.highContrast === true;
  await page.addInitScript(({ themeId, hc, system }) => {
    if (!system) window.localStorage.setItem('theme', themeId);
    if (hc) window.localStorage.setItem('high-contrast', 'true');
  }, { themeId: theme, hc: highContrast, system: opts.followSystem === true });
  await installElectronApiMock(page, {
    initialConfig: opts.followSystem
      ? { appearanceMode: 'system', systemLightTheme: 'folio', systemDarkTheme: 'dusk-oled', highContrast }
      : { theme, appearanceMode: 'fixed', highContrast },
    initialProjects: [project],
    initialSessions: [session, otherSession],
    initialPanels: panels,
    initialTerminalStates: { 'glass-terminal': { scrollbackBuffer: scrollback } },
    initialUiState: { expandedProjects: [project.id] },
    activeProjectId: project.id,
    windowControlsOverlayEnabled: opts.windowControlsOverlay === true,
  });
  await gotoApp(page);
  await expect(page.locator('[data-testid="sidebar"]').first()).toBeVisible({ timeout: 15_000 });
  const expandRepo = page.getByRole('button', { name: /^Expand project pane$/ });
  if (await expandRepo.isVisible().catch(() => false)) await expandRepo.click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  await expect(page.locator('.xterm-screen').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  await page.mouse.move(4, 4);
  await page.waitForTimeout(400);
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (SWEEP_DIR) mkdirSync(SWEEP_DIR, { recursive: true });
  const file = SWEEP_DIR ? path.join(SWEEP_DIR, name) : testInfo.outputPath(name);
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

/** What the sweep measures in the live window. */
interface Frame {
  base: string | null;
  appBackground: string;
  appBackgroundImage: string;
  sidebarRadius: number;
  mainRadius: number;
  sidebarRight: number;
  mainLeft: number;
  dividers: string[];
  cardRadius: number;
  terminalBackground: string;
  terminalTheme: string;
  terminalOverlaps: number;
}

function readFrame(page: Page): Promise<Frame> {
  return page.evaluate(() => {
    const px = (value: string): number => Number.parseFloat(value) || 0;
    const root = document.documentElement;
    const app = document.querySelector<HTMLElement>('[data-pane-part="app"]');
    const sidebar = document.querySelector<HTMLElement>('.pane-sidebar-shell');
    const main = document.querySelector<HTMLElement>('[data-pane-part="main"]');
    const titleBar = document.querySelector<HTMLElement>('[data-testid="window-title-bar"]');
    const tabBar = document.querySelector<HTMLElement>('[data-pane-part="tab-bar"]');
    const terminal = document.querySelector<HTMLElement>('.xterm-screen');
    if (!app || !sidebar || !main || !terminal) throw new Error('the window is missing a region');
    const style = (el: Element) => getComputedStyle(el);
    const visibleBorder = (el: Element | null, side: 'top' | 'right' | 'bottom' | 'left'): boolean => {
      if (!el) return false;
      const s = style(el);
      const width = px(s.getPropertyValue(`border-${side}-width`));
      const color = s.getPropertyValue(`border-${side}-color`);
      return width > 0 && s.getPropertyValue(`border-${side}-style`) !== 'none' && !/rgba\([^)]*,\s*0\)|transparent/.test(color);
    };
    // A platform's own edge runs all the way round it (Layers); a divider is a line on one side only.
    const oneSided = (el: Element, side: 'right' | 'left'): boolean => visibleBorder(el, side)
      && !(visibleBorder(el, side === 'right' ? 'left' : 'right') && visibleBorder(el, 'top') && visibleBorder(el, 'bottom'));
    const dividers: string[] = [];
    if (oneSided(sidebar, 'right')) dividers.push('sidebar right edge');
    if (oneSided(main, 'left')) dividers.push('main left edge');
    if (visibleBorder(titleBar, 'bottom')) dividers.push('title bar bottom');
    // A tab bar's line can be its own border or its wrapper's.
    if (visibleBorder(tabBar, 'bottom') || visibleBorder(tabBar?.parentElement ?? null, 'bottom')) dividers.push('tab bar bottom');
    const sidebarRect = sidebar.getBoundingClientRect();
    const mainShell = main;
    const mainRect = mainShell.getBoundingClientRect();
    // Count elements with a translucent fill or a backdrop filter drawn over the terminal's text.
    const termRect = terminal.getBoundingClientRect();
    const probes = [[0.25, 0.25], [0.5, 0.5], [0.75, 0.3]].map(([fx, fy]) => [termRect.left + termRect.width * fx, termRect.top + termRect.height * fy]);
    let terminalOverlaps = 0;
    for (const [x, y] of probes) {
      for (const el of document.elementsFromPoint(x, y)) {
        if (terminal.contains(el) || el.contains(terminal)) continue;
        const s = style(el);
        if (s.backdropFilter !== 'none' && s.backdropFilter !== '') terminalOverlaps += 1;
      }
    }
    // The terminal's block is the first ancestor of its text that paints a background.
    let painted: Element | null = terminal;
    while (painted && /rgba\(\d+, \d+, \d+, 0\)|transparent/.test(style(painted).backgroundColor)) painted = painted.parentElement;
    const termBg = painted ? style(painted).backgroundColor : 'none';
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'var(--color-terminal-bg)';
    document.body.append(probe);
    const terminalTheme = style(probe).backgroundColor;
    probe.remove();
    return {
      base: root.getAttribute('data-pane-base'),
      appBackground: style(app).backgroundColor,
      appBackgroundImage: style(app).backgroundImage,
      sidebarRadius: px(style(sidebar).borderTopRightRadius),
      mainRadius: px(style(mainShell).borderTopLeftRadius),
      sidebarRight: sidebarRect.right,
      mainLeft: mainRect.left,
      dividers,
      cardRadius: px(style(root).getPropertyValue('--card-radius')) * (style(root).getPropertyValue('--card-radius').includes('rem') ? 16 : 1),
      terminalBackground: termBg,
      terminalTheme,
      terminalOverlaps,
    };
  });
}

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

for (const theme of THEMES) {
  const corners = getThemeCorners(theme);
  test(`${theme} (${corners}): draws the base its corners name`, async ({ page }, testInfo) => {
    await openWindow(page, theme);
    await capture(page, testInfo, `${corners}-${theme}.png`);
    const frame = await readFrame(page);
    testInfo.annotations.push({ type: 'base', description: `${theme}: ${frame.base}` });

    expect(frame.base, `${theme} is ${corners}`).toBe(corners === 'sharp' ? 'hybrid' : 'layers');
    // High Legibility draws its borders back, as High contrast does.
    if (theme !== 'high-legibility') expect(frame.dividers, `${theme}: dividing lines`).toEqual([]);
    if (corners === 'rounded') {
      expect(frame.sidebarRadius, 'sidebar platform corners').toBeGreaterThan(4);
      expect(frame.mainRadius, 'content platform corners').toBeGreaterThan(4);
      expect(frame.mainLeft - frame.sidebarRight, 'base shows between the platforms').toBeGreaterThanOrEqual(4);
    } else {
      expect(frame.sidebarRadius).toBeLessThanOrEqual(frame.cardRadius);
      expect(frame.mainRadius).toBeLessThanOrEqual(frame.cardRadius);
      expect(frame.appBackgroundImage, 'no wash on the Hybrid').toBe('none');
    }
    if (BLACK_THEMES.includes(theme)) {
      expect(frame.appBackground).toBe('rgb(0, 0, 0)');
      expect(frame.appBackgroundImage, 'black themes have no depth tint').toBe('none');
    }
    // The terminal is a solid block in the theme's terminal colour, with nothing blurred over its text.
    expect(frame.terminalBackground, 'the terminal block is the terminal colour').toBe(frame.terminalTheme);
    expect(frame.terminalOverlaps).toBe(0);
  });
}

for (const theme of ['folio', 'dusk-oled', 'light-rounded'] as const satisfies readonly Theme[]) {
  test(`${theme}: high contrast draws borders on opaque platforms`, async ({ page }, testInfo) => {
    await openWindow(page, theme, { highContrast: true });
    await capture(page, testInfo, `high-contrast-${theme}.png`);
    const seen = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.backgroundColor = 'var(--color-border-primary)';
      document.body.append(probe);
      const borderPrimary = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const sidebar = getComputedStyle(document.querySelector('.pane-sidebar-shell') ?? document.body);
      const tabBar = getComputedStyle(document.querySelector('.panel-tab-bar') ?? document.body);
      return {
        borderPrimary,
        sidebarBg: sidebar.backgroundColor,
        sidebarRight: `${sidebar.borderRightWidth} ${sidebar.borderRightStyle} ${sidebar.borderRightColor}`,
        tabBarBottom: `${tabBar.borderBottomWidth} ${tabBar.borderBottomStyle} ${tabBar.borderBottomColor}`,
      };
    });
    expect(seen.sidebarBg, 'the sidebar platform is opaque').toMatch(/^(rgb\(|color\(srgb [\d.]+ [\d.]+ [\d.]+\)$)/);
    expect(seen.sidebarRight).toBe(`1px solid ${seen.borderPrimary}`);
    expect(seen.tabBarBottom).toBe(`1px solid ${seen.borderPrimary}`);
  });
}

// Windows and Linux: the min/max/close plate is painted by Electron, which only
// takes hex. Most rounded themes write the plate (the window base) as a
// color-mix(), which computes to color(srgb ...); the plate must still follow.
for (const theme of ['light-rounded', 'dusk', 'ember', 'teletype', 'dusk-oled', 'folio'] as const satisfies readonly Theme[]) {
  test(`${theme}: the window-controls plate takes the colour behind it`, async ({ page }) => {
    await openWindow(page, theme, { windowControlsOverlay: true });
    const { writes, expected } = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.backgroundColor = 'var(--window-controls-plate)';
      document.body.append(probe);
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('no 2d context');
      context.fillStyle = getComputedStyle(probe).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      probe.remove();
      return {
        // SAFETY: the mock installed by openWindow exposes this test hook.
        writes: (window as typeof window & { __paneTestElectronMock?: { getTitleBarOverlayWrites: () => Array<{ color?: string }> } }).__paneTestElectronMock?.getTitleBarOverlayWrites() ?? [],
        expected: Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3)),
      };
    });
    const color = writes.at(-1)?.color;
    expect(color, 'a plate colour was sent to the main process').toMatch(/^#[0-9a-f]{6}$/);
    const sent = [1, 3, 5].map((offset) => parseInt(String(color).slice(offset, offset + 2), 16));
    // The canvas and the converter may round a channel differently by one step.
    sent.forEach((channel, index) => expect(Math.abs(channel - expected[index])).toBeLessThanOrEqual(1));
  });
}

test('switching theme swaps the base without a reload', async ({ page }) => {
  await openWindow(page, 'folio');
  await expect(page.locator('html')).toHaveAttribute('data-pane-base', 'hybrid');
  // Every class swap and the base swap happen in one layout effect, so no frame shows the wrong pairing.
  await page.evaluate(() => {
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      const root = document.documentElement;
      seen.push(`${root.classList.contains('dusk-oled') ? 'dusk-oled' : root.classList.contains('folio') ? 'folio' : '?'}:${root.getAttribute('data-pane-base')}`);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-pane-base'] });
    // SAFETY: a test-only global this spec defines here and reads below.
    (window as typeof window & { __glassSeen?: string[] }).__glassSeen = seen;
  });
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('combobox', { name: 'Theme' }).click();
  await page.getByRole('option', { name: /^Dusk \(OLED\)/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-pane-base', 'layers');
  const seenAtPaint = await page.evaluate(() => new Promise<string[]>((resolve) => requestAnimationFrame(() => {
    // SAFETY: the test-only global set above.
    resolve((window as typeof window & { __glassSeen?: string[] }).__glassSeen ?? []);
  })));
  expect(seenAtPaint.at(-1)).toBe('dusk-oled:layers');
  expect(seenAtPaint.filter((entry) => entry === 'dusk-oled:hybrid' || entry === 'folio:layers')).toEqual([]);
});

test('the system flipping between light and dark swaps Folio and Dusk OLED and their bases', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openWindow(page, 'folio', { followSystem: true });
  await expect(page.locator('html')).toHaveClass(/\bfolio\b/);
  await expect(page.locator('html')).toHaveAttribute('data-pane-base', 'hybrid');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass(/\bdusk-oled\b/);
  await expect(page.locator('html')).toHaveAttribute('data-pane-base', 'layers');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-pane-base', 'hybrid');
});

const openedExternalUrls = (page: Page): Promise<string[]> => page.evaluate(() => {
  // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
  const mock = (window as typeof window & { __paneTestElectronMock?: { getOpenedExternalUrls: () => string[] } }).__paneTestElectronMock;
  return mock?.getOpenedExternalUrls() ?? [];
});

for (const theme of ['folio', 'dusk-oled'] as const satisfies readonly Theme[]) {
  test(`${theme}: Discord stays in the More menu at the sidebar's bottom left, expanded and collapsed`, async ({ page }, testInfo) => {
    await openWindow(page, theme);
    const sidebar = page.locator('.pane-sidebar-shell');
    const footerMore = sidebar.getByRole('button', { name: 'More', exact: true });
    const [box, frame] = await Promise.all([footerMore.boundingBox(), sidebar.boundingBox()]);
    expect(box && frame).toBeTruthy();
    if (!box || !frame) return;
    expect(box.y + box.height, 'in the footer').toBeGreaterThan(frame.y + frame.height - 56);
    expect(box.x + box.width, 'inside the sidebar').toBeLessThanOrEqual(frame.x + frame.width);
    await footerMore.click();
    await page.getByRole('menuitem', { name: 'Discord' }).click();
    await expect.poll(() => openedExternalUrls(page)).toContainEqual(expect.stringMatching(/discord/i));

    await page.getByRole('button', { name: 'Collapse sidebar' }).first().click();
    await expect(page.locator('.pane-sidebar-shell-collapsed')).toBeVisible();
    await page.waitForTimeout(300);
    await capture(page, testInfo, `collapsed-${getThemeCorners(theme)}-${theme}.png`);
    const more = page.locator('.pane-sidebar-shell-collapsed').getByRole('button', { name: 'More', exact: true });
    const moreBox = await more.boundingBox();
    const railBox = await page.locator('.pane-sidebar-shell-collapsed').boundingBox();
    if (!moreBox || !railBox) throw new Error('the collapsed rail is missing');
    expect(moreBox.y + moreBox.height).toBeGreaterThan(railBox.y + railBox.height - 56);
    await more.click();
    const before = (await openedExternalUrls(page)).length;
    await page.getByRole('menuitem', { name: 'Discord' }).click();
    await expect.poll(async () => (await openedExternalUrls(page)).length).toBe(before + 1);
  });
}

for (const base of ['folio', 'dusk'] as const satisfies readonly Theme[]) {
  test(`a Custom theme on ${base} keeps its border colour and its sidebar CSS on the new base`, async ({ page }, testInfo) => {
    await page.addInitScript((baseTheme) => {
      const theme = {
        base: baseTheme,
        colors: { '--color-border-primary': '#00ff00' },
        css: '[data-pane-part="sidebar"] { border-right: 3px solid rgb(255, 0, 0); }',
      };
      window.localStorage.setItem('pane.custom-theme.v1', JSON.stringify({ theme, base: baseTheme }));
    }, base);
    await installElectronApiMock(page, {
      initialConfig: { theme: 'custom', appearanceMode: 'fixed' },
      initialProjects: [project],
      initialSessions: [session, otherSession],
      initialPanels: panels,
      initialUiState: { expandedProjects: [project.id] },
      activeProjectId: project.id,
    });
    await gotoApp(page);
    await expect(page.locator('html')).toHaveClass(/\bpane-custom-theme\b/);
    await expect(page.locator('html')).toHaveAttribute('data-pane-base', windowBaseFor(base));
    await page.waitForTimeout(300);
    await capture(page, testInfo, `custom-${base}.png`);
    const seen = await page.evaluate(() => {
      const sidebar = getComputedStyle(document.querySelector('[data-pane-part="sidebar"]') ?? document.body);
      const search = document.querySelector('.pane-sidebar-shell button.border');
      return {
        sidebarRight: `${sidebar.borderRightWidth} ${sidebar.borderRightStyle} ${sidebar.borderRightColor}`,
        searchBorder: search ? getComputedStyle(search).borderTopColor : null,
      };
    });
    expect(seen.sidebarRight).toBe('3px solid rgb(255, 0, 0)');
    expect(seen.searchBorder).toBe('rgb(0, 255, 0)');
  });
}

test('on Layers the sidebar edge stays under the pointer while resizing', async ({ page }) => {
  await openWindow(page, 'dusk');
  const sidebar = page.locator('.pane-sidebar-shell');
  const before = await sidebar.boundingBox();
  if (!before) throw new Error('no sidebar');
  // The sidebar's border, its last pixel: the handle covers it, and the list's scrollbar stops just inside it (#1595).
  const grabX = before.x + before.width - 1;
  const y = before.y + before.height / 2;
  await page.mouse.move(grabX, y);
  await page.mouse.down();
  await page.mouse.move(grabX + 60, y, { steps: 4 });
  await page.mouse.up();
  const after = await sidebar.boundingBox();
  expect(Math.abs((after?.x ?? 0) + (after?.width ?? 0) - (before.x + before.width + 60))).toBeLessThanOrEqual(1);
});

// A Custom theme's own corners name its base (glass plan, D5): from the first frame, before React mounts.
for (const [base, corners] of [['dusk', 'sharp'], ['folio', 'rounded']] as const satisfies ReadonlyArray<readonly [Theme, 'sharp' | 'rounded']>) {
  test(`a Custom theme on ${base} with ${corners} corners draws ${corners === 'sharp' ? 'the Hybrid' : 'Layers'} from the first frame`, async ({ page }, testInfo) => {
    await page.addInitScript(([baseTheme, ownCorners]) => {
      window.localStorage.setItem('pane.custom-theme.v1', JSON.stringify({ theme: { base: baseTheme, colors: {}, corners: ownCorners }, base: baseTheme }));
      // Every base the window draws, from the bootstrap's first stamp on.
      const seen: string[] = [];
      Object.assign(window, { __paneBasesSeen: seen });
      new MutationObserver(() => {
        const value = document.documentElement.getAttribute('data-pane-base');
        if (value && seen.at(-1) !== value) seen.push(value);
      // On the document: <html> does not exist yet when an init script runs.
      }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-pane-base'] });
    }, [base, corners] as const);
    await installElectronApiMock(page, {
      initialConfig: { theme: 'custom', appearanceMode: 'fixed' },
      initialProjects: [project],
      initialSessions: [session, otherSession],
      initialPanels: panels,
      initialUiState: { expandedProjects: [project.id] },
      activeProjectId: project.id,
    });
    await gotoApp(page);
    const expected = corners === 'sharp' ? 'hybrid' : 'layers';
    expect(expected, 'the override differs from the base theme').not.toBe(windowBaseFor(base));
    await expect(page.locator('html')).toHaveClass(/\bpane-custom-theme\b/);
    await expect(page.locator('html')).toHaveAttribute('data-pane-base', expected);
    await page.waitForTimeout(300);
    // SAFETY: the init script above put __paneBasesSeen on window as a string array.
    expect(await page.evaluate(() => (window as Window & { __paneBasesSeen?: string[] }).__paneBasesSeen)).toEqual([expected]);
    await capture(page, testInfo, `custom-${base}-${corners}.png`);
  });
}

// What `runpane theme set --colors '{"--color-glass": …}' --corners …` does to an open window: main pushes the new
// Custom theme, and the palette's glass and the base change within a second, with no reload.
test('a pushed Custom theme recolours the palette\'s glass and swaps the base within a second', async ({ page }, testInfo) => {
  const before = { theme: { base: 'folio', colors: {} }, base: 'folio', error: null };
  await page.addInitScript((state) => window.localStorage.setItem('pane.custom-theme.v1', JSON.stringify({ theme: state.theme, base: state.base })), before);
  await installElectronApiMock(page, {
    initialConfig: { theme: 'custom', appearanceMode: 'fixed' },
    customTheme: before,
    initialProjects: [project],
    initialSessions: [session, otherSession],
    initialPanels: panels,
    initialUiState: { expandedProjects: [project.id] },
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await expect(page.locator('html')).toHaveAttribute('data-pane-base', 'hybrid');
  await page.keyboard.press('ControlOrMeta+Shift+P');
  await expect(page.getByRole('combobox', { name: 'Search', exact: true })).toBeFocused();
  const glass = page.locator('[data-pane-part="dialog"] .pane-glass').filter({ has: page.getByRole('combobox', { name: 'Search', exact: true }) });
  const tint = () => glass.evaluate((element) => getComputedStyle(element).backgroundColor);
  // Folio's own glass first, so the push below is what changes it.
  const folioGlass = await tint();
  // Folio's surface mixed 88% over transparency (colors.css, Floating glass).
  expect(folioGlass).toMatch(/\/ 0\.88\)$/);

  const after = { theme: { base: 'folio', colors: { '--color-glass': 'rgba(40, 90, 200, 0.9)' }, corners: 'rounded' }, base: 'folio', error: null };
  // SAFETY: installElectronApiMock puts __paneTestElectronMock, with emitCustomTheme, on window.
  await page.evaluate((state) => (window as Window & { __paneTestElectronMock: { emitCustomTheme(next: typeof state): void } }).__paneTestElectronMock.emitCustomTheme(state), after);
  await expect.poll(tint, { timeout: 1_000 }).toBe('rgba(40, 90, 200, 0.9)');
  await expect(page.locator('html')).toHaveAttribute('data-pane-base', 'layers', { timeout: 1_000 });
  await capture(page, testInfo, 'custom-glass-tint-rounded.png');
});
