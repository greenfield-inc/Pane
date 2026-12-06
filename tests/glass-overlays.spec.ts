import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { THEME_CLASSES, type Theme } from '../shared/types/appearance';
import { getThemeCorners } from '../shared/theme/themeCatalog';
import { installElectronApiMock, gotoApp } from './electronApiMock';

/**
 * The floating glass sweep (glass plan, D3). For every shipped theme it opens
 * the command palette, a menu (the tab bar's Add tool menu) and a dialog (About
 * Pane) over the main window and checks each is glass: a blur of what is behind
 * it under a translucent tint, with no line inside. Menus take Layers' rounded
 * corners on rounded themes and the theme's own on sharp ones. Reduce
 * transparency (Pane's switch, or the system's through the media query) draws
 * them solid, and with no overlay open nothing blurred sits over the terminal.
 *
 * Captures land in the Playwright output folder, or in PANE_GLASS_SWEEP_DIR when
 * it is set (the PR's evidence run).
 */

const SWEEP_DIR = process.env.PANE_GLASS_SWEEP_DIR;
// SAFETY: THEME_CLASSES is a closed object literal, so its keys are exactly Theme.
const THEMES = Object.keys(THEME_CLASSES) as Theme[];

const now = new Date(0).toISOString();
const project = { id: 612, name: 'pane', path: '/tmp/glass-fixture/pane', active: true, created_at: now, updated_at: now };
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
// A busy, bright backdrop so the blur is visible in the captures.
const scrollback = Array.from({ length: 40 }, (_, row) => `\u001b[1;3${(row % 6) + 1}m${'█▓▒░ spring-sale-launch '.repeat(6)}\u001b[0m`).join('\r\n');

async function openWindow(page: Page, theme: Theme, opts: { reduceTransparency?: boolean; highContrast?: boolean } = {}): Promise<void> {
  await page.addInitScript((themeId) => window.localStorage.setItem('theme', themeId), theme);
  await installElectronApiMock(page, {
    initialConfig: { theme, appearanceMode: 'fixed', reduceTransparency: opts.reduceTransparency === true, highContrast: opts.highContrast === true },
    initialProjects: [project],
    initialSessions: [session],
    initialPanels: panels,
    initialTerminalStates: { 'glass-terminal': { scrollbackBuffer: scrollback } },
    initialUiState: { expandedProjects: [project.id] },
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await expect(page.locator('[data-testid="sidebar"]').first()).toBeVisible({ timeout: 15_000 });
  const expandRepo = page.getByRole('button', { name: /^Expand project pane$/ });
  if (await expandRepo.isVisible().catch(() => false)) await expandRepo.click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  await expect(page.locator('.xterm-screen').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('status', { name: 'Loading terminal' })).toHaveCount(0);
  await page.mouse.move(4, 4);
  await page.waitForTimeout(300);
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (SWEEP_DIR) mkdirSync(SWEEP_DIR, { recursive: true });
  const file = SWEEP_DIR ? path.join(SWEEP_DIR, name) : testInfo.outputPath(name);
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

/** What a floating surface draws. */
interface Glass {
  backdropFilter: string;
  backgroundAlpha: number;
  radius: number;
  innerLines: string[];
}

function readGlass(surface: Locator): Promise<Glass> {
  return surface.evaluate((el) => {
    const style = getComputedStyle(el);
    const alphaOf = (color: string): number => {
      const slash = color.match(/\/\s*([\d.]+)\s*\)$/);
      if (slash) return Number(slash[1]);
      const rgba = color.match(/^rgba\([^)]*,\s*([\d.]+)\)$/);
      return rgba ? Number(rgba[1]) : 1;
    };
    // A line inside: a visible border on one side of a descendant that spans most of the surface's width.
    const innerLines: string[] = [];
    const width = el.getBoundingClientRect().width;
    for (const child of el.querySelectorAll('*')) {
      const box = child.getBoundingClientRect();
      if (box.width < width * 0.6) continue;
      const s = getComputedStyle(child);
      const visible = (side: string): boolean => Number.parseFloat(s.getPropertyValue(`border-${side}-width`)) > 0
        && s.getPropertyValue(`border-${side}-style`) !== 'none'
        && alphaOf(s.getPropertyValue(`border-${side}-color`)) > 0;
      // A control's own outline (a bordered button or field) runs all the way round; a divider doesn't.
      if (visible('left') || visible('right')) continue;
      for (const side of ['top', 'bottom'] as const) {
        if (visible(side)) innerLines.push(`${child.tagName.toLowerCase()}.${child.className.toString().split(' ').slice(0, 3).join('.')} ${side}`);
      }
    }
    return {
      backdropFilter: style.backdropFilter,
      backgroundAlpha: alphaOf(style.backgroundColor),
      radius: Number.parseFloat(style.borderTopLeftRadius) || 0,
      innerLines,
    };
  });
}

const cardRadius = (page: Page): Promise<number> => page.evaluate(() => {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--card-radius').trim();
  return (Number.parseFloat(value) || 0) * (value.endsWith('rem') ? 16 : 1);
});

const palette = (page: Page) => page.locator('[data-pane-part="dialog"] .pane-glass').filter({ has: page.getByRole('combobox', { name: 'Search', exact: true }) });

async function openPalette(page: Page): Promise<Locator> {
  await page.keyboard.press('ControlOrMeta+Shift+P');
  await expect(page.getByRole('combobox', { name: 'Search', exact: true })).toBeFocused();
  await page.keyboard.type('spring');
  await expect(page.getByRole('listbox', { name: 'Results' }).getByText('Top hit', { exact: true })).toBeVisible();
  return palette(page);
}

async function openAddToolMenu(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Add tool' }).first().click();
  const menu = page.locator('[role="menu"].pane-glass');
  await expect(menu).toBeVisible();
  return menu;
}

async function openAbout(page: Page): Promise<Locator> {
  await page.locator('.pane-sidebar-shell').getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'About Pane' }).click();
  const dialog = page.getByRole('dialog', { name: 'About Pane' }).locator('.pane-glass');
  await expect(dialog).toBeVisible();
  return dialog;
}

// High Legibility draws every floating surface solid, with its lines back, as High contrast does.
const SOLID_THEMES: readonly Theme[] = ['high-legibility'];

function expectGlass(glass: Glass, what: string, theme?: Theme): void {
  if (theme && SOLID_THEMES.includes(theme)) {
    expect(glass.backdropFilter, `${what} is solid`).toBe('none');
    expect(glass.backgroundAlpha, `${what} is opaque`).toBe(1);
    return;
  }
  expect(glass.backdropFilter, `${what} blurs what is behind it`).toMatch(/blur\(\d/);
  expect(glass.backgroundAlpha, `${what} is a translucent tint`).toBeLessThan(1);
  expect(glass.backgroundAlpha, `${what} is mostly opaque`).toBeGreaterThanOrEqual(0.7);
  expect(glass.innerLines, `${what} has no line inside`).toEqual([]);
}

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

for (const theme of THEMES) {
  const corners = getThemeCorners(theme);
  test(`${theme} (${corners}): the palette, a menu and a dialog are glass`, async ({ page }, testInfo) => {
    await openWindow(page, theme);
    const card = await cardRadius(page);

    const paletteSurface = await openPalette(page);
    await page.waitForTimeout(250);
    await capture(page, testInfo, `palette-${corners}-${theme}.png`);
    expectGlass(await readGlass(paletteSurface), 'the palette', theme);
    // Everything the palette had: search, type filters, top hit, result rows and key hints.
    await expect(page.getByRole('group', { name: 'Filter' }).getByRole('button')).not.toHaveCount(0);
    await expect(page.getByRole('listbox', { name: 'Results' }).getByRole('option')).not.toHaveCount(0);
    await expect(paletteSurface.getByText(/^Close\s*esc$/).first()).toBeVisible();
    if (!SOLID_THEMES.includes(theme)) {
      // Muted text (the search placeholder) takes the tertiary colour on glass, which keeps 4.5:1.
      const muted = await paletteSurface.evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.getPropertyValue('--color-text-muted').trim(), style.getPropertyValue('--color-text-tertiary').trim()];
      });
      expect(muted[0], 'muted is tertiary on glass').toBe(muted[1]);
    }
    await page.keyboard.press('Escape');
    await expect(paletteSurface).toHaveCount(0);

    const menu = await openAddToolMenu(page);
    await page.waitForTimeout(250);
    await capture(page, testInfo, `menu-${corners}-${theme}.png`);
    const menuGlass = await readGlass(menu);
    // A divider between groups is a spacer now, not a line.
    expectGlass(menuGlass, 'the Add tool menu', theme);
    if (corners === 'rounded') expect(menuGlass.radius, 'Layers corners').toBeGreaterThanOrEqual(12);
    else expect(menuGlass.radius, "the theme's own corners").toBeLessThanOrEqual(card);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    const dialog = await openAbout(page);
    await page.waitForTimeout(250);
    await capture(page, testInfo, `dialog-${corners}-${theme}.png`);
    const dialogGlass = await readGlass(dialog);
    expectGlass(dialogGlass, 'the About dialog', theme);
    if (corners === 'sharp') expect(dialogGlass.radius, "the theme's own corners").toBeLessThanOrEqual(8);
  });
}

for (const theme of ['folio', 'dusk-oled'] as const satisfies readonly Theme[]) {
  test(`${theme}: the New Pane dialog has no line inside`, async ({ page }, testInfo) => {
    await openWindow(page, theme);
    await page.getByRole('button', { name: `New pane in ${project.name}` }).click();
    const dialog = page.getByRole('dialog').locator('.pane-glass').first();
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(250);
    await capture(page, testInfo, `new-pane-${theme}.png`);
    expectGlass(await readGlass(dialog), 'the New Pane dialog', theme);
  });
}

test('the Add tool menu keeps every item', async ({ page }) => {
  await openWindow(page, 'dusk');
  const menu = await openAddToolMenu(page);
  const labels = (await menu.getByRole('menuitem').allInnerTexts()).map((text) => text.split('\n')[0].trim());
  for (const item of ['Terminal', 'Explorer', 'Browser', 'Add custom command…']) {
    expect(labels.some((label) => label.startsWith(item.replace('…', ''))), `${item} in ${labels.join(', ')}`).toBe(true);
  }
});

for (const theme of ['folio', 'dusk-oled'] as const satisfies readonly Theme[]) {
  test(`${theme}: Reduce transparency draws every floating surface solid`, async ({ page }, testInfo) => {
    await openWindow(page, theme, { reduceTransparency: true });
    await expect(page.locator('html')).toHaveClass(/\breduce-transparency\b/);
    for (const [name, open] of [['palette', openPalette], ['menu', openAddToolMenu], ['dialog', openAbout]] as const) {
      const surface = await open(page);
      await page.waitForTimeout(250);
      await capture(page, testInfo, `reduce-transparency-${name}-${theme}.png`);
      const glass = await readGlass(surface);
      expect(glass.backdropFilter, `${name}: no blur`).toBe('none');
      expect(glass.backgroundAlpha, `${name}: opaque`).toBe(1);
      await page.keyboard.press('Escape');
      await expect(surface).toHaveCount(0);
    }
  });
}

test('the system Reduce transparency setting draws them solid too', async ({ page }) => {
  await openWindow(page, 'dusk');
  // Playwright cannot emulate prefers-reduced-transparency, so check the rule is there and Chromium knows the query.
  const known = await page.evaluate(() => window.matchMedia('(prefers-reduced-transparency: reduce)').media !== 'not all');
  expect(known, 'Chromium parses prefers-reduced-transparency').toBe(true);
  const rule = await page.evaluate(() => {
    for (const sheet of Array.from(document.styleSheets)) {
      for (const cssRule of Array.from(sheet.cssRules)) {
        if (cssRule instanceof CSSMediaRule && cssRule.conditionText.includes('prefers-reduced-transparency')) return cssRule.cssText;
      }
    }
    return '';
  });
  expect(rule).toContain('.pane-glass');
  expect(rule).toMatch(/backdrop-filter: none/);
});

test('High contrast draws floating surfaces solid, with their edge and inner lines back', async ({ page }) => {
  await openWindow(page, 'dusk', { highContrast: true });
  const menu = await openAddToolMenu(page);
  const glass = await readGlass(menu);
  expect(glass.backdropFilter).toBe('none');
  expect(glass.backgroundAlpha).toBe(1);
  expect(glass.innerLines.length, 'the dividers are drawn').toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await openAbout(page);
  const scrim = await page.locator('.pane-glass-scrim').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(scrim, 'a dialog sits over the 92% scrim').toMatch(/0\.92\)$/);
});

test('with the terminal focused and no overlay open, nothing blurred overlaps it', async ({ page }) => {
  await openWindow(page, 'dusk');
  await page.locator('.xterm-screen').first().click();
  // Open and close each overlay first, so a surface that lingers after closing would be counted.
  await (await openPalette(page)).isVisible();
  await page.keyboard.press('Escape');
  await page.locator('.xterm-screen').first().click();
  const overlaps = await page.evaluate(() => {
    const terminal = document.querySelector('.xterm-screen');
    if (!terminal) throw new Error('no terminal');
    const term = terminal.getBoundingClientRect();
    let count = 0;
    for (const el of document.querySelectorAll('body *')) {
      if (terminal.contains(el) || el.contains(terminal)) continue;
      const filter = getComputedStyle(el).backdropFilter;
      if (!filter || filter === 'none') continue;
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0 && box.left < term.right && box.right > term.left && box.top < term.bottom && box.bottom > term.top) count += 1;
    }
    return count;
  });
  expect(overlaps).toBe(0);
});
