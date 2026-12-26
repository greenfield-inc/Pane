import { expect, test, type Page } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';

// Guards the motion a screenshot cannot (glass plan, D4). Floating glass (the
// palette, menus, dialogs) fades in and out with its blur: it already shows on
// the frame after the input, and closing is shorter than opening. The sidebar
// docks: it and the content slide together and it never covers content. With
// Reduce Motion both are a 120 ms crossfade and nothing slides. Buttons
// outside the composers still do not scale or ease under the pointer.

const project = {
  id: 1,
  name: 'dcouple/pane',
  path: '/tmp/pane',
  active: true,
  created_at: new Date(0).toISOString(),
  updated_at: new Date(0).toISOString(),
};

const session = {
  id: 'motion-pane',
  name: 'motion fixture',
  prompt: 'motion fixture',
  status: 'stopped',
  createdAt: new Date(0).toISOString(),
  lastActivity: new Date(0).toISOString(),
  output: [],
  jsonMessages: [],
  isRunning: false,
  permissionMode: 'ignore',
  projectId: project.id,
  isFavorite: false,
  toolType: 'none',
  archived: false,
  worktreePath: '/tmp/pane/wt/a',
  displayOrder: 0,
};

async function openDesktop(page: Page): Promise<void> {
  await installElectronApiMock(page, {
    analyticsConsentShown: true,
    initialProjects: [project],
    initialSessions: [session],
    initialUiState: { expandedProjects: [project.id] },
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await expect(page.locator('[data-testid="sidebar"]').first()).toBeVisible({ timeout: 20_000 });
}

/** The fade on the first element matching `selector`, read as soon as it is there. */
async function glassMotion(page: Page, selector: string): Promise<{ name: string; duration: number; delay: number }> {
  const handle = await page.waitForSelector(selector, { state: 'attached' });
  return handle.evaluate((element) => {
    const style = getComputedStyle(element);
    return { name: style.animationName, duration: Number.parseFloat(style.animationDuration), delay: Number.parseFloat(style.animationDelay) };
  });
}

interface DockRecord {
  done: boolean;
  overlaps: number[];
  moving: number;
  ms: number;
  duration: number;
  crossfade: boolean;
  reflowAt: 'start' | 'end' | 'none';
  widthChanged: boolean;
}

type DockResult = Pick<DockRecord, 'overlaps' | 'moving' | 'ms' | 'duration' | 'crossfade' | 'reflowAt'>;

declare global {
  interface Window {
    paneMotionDock?: DockRecord;
  }
}

/**
 * Clicks the sidebar toggle and records every frame until the dock settles:
 * frames where the sidebar's right edge passed the content's left edge, how
 * many frames moved and for how long (from the first moving frame, so the
 * click's own latency is not counted), the slide's own duration, whether the
 * Reduce Motion crossfade ran, and whether the terminal reflow was announced
 * before (start) or after (end) the content's width changed.
 */
async function recordDock(page: Page, toggle: string): Promise<DockResult> {
  await page.evaluate(() => {
    const sidebar = document.querySelector<HTMLElement>('.pane-sidebar-slot');
    const main = document.querySelector<HTMLElement>('[data-pane-part="main"]');
    if (!sidebar || !main) throw new Error('No sidebar or main area');
    const startWidth = main.getBoundingClientRect().width;
    const record: DockRecord = { done: false, overlaps: [], moving: 0, ms: 0, duration: 0, crossfade: false, reflowAt: 'none', widthChanged: false };
    window.paneMotionDock = record;
    window.addEventListener('pane:terminal-layout-reflow', () => {
      if (record.reflowAt === 'none') record.reflowAt = record.widthChanged || record.moving > 2 ? 'end' : 'start';
    }, { once: true });
    const started = performance.now();
    let firstMove = 0;
    let lastMove = 0;
    let frame = 0;
    const tick = () => {
      frame += 1;
      const now = performance.now();
      const side = sidebar.getBoundingClientRect();
      const content = main.getBoundingClientRect();
      if (side.right > content.left + 1) record.overlaps.push(frame);
      if (Math.abs(content.width - startWidth) > 1) record.widthChanged = true;
      if (document.documentElement.hasAttribute('data-dock-crossfade')) record.crossfade = true;
      const [animation] = sidebar.getAnimations();
      if (animation) {
        if (!firstMove) {
          firstMove = now;
          record.duration = Number(animation.effect?.getTiming().duration ?? 0);
        }
        record.moving += 1;
        lastMove = now;
      }
      const quietSince = firstMove ? lastMove : started;
      if (now - quietSince < (firstMove ? 200 : 1000)) requestAnimationFrame(tick);
      else {
        record.ms = lastMove - firstMove;
        record.done = true;
      }
    };
    requestAnimationFrame(tick);
  });
  await page.getByRole('button', { name: toggle }).first().click();
  await page.waitForFunction(() => window.paneMotionDock?.done === true, undefined, { timeout: 5_000 });
  return page.evaluate(() => {
    const record = window.paneMotionDock;
    if (!record) throw new Error('No dock record');
    return { overlaps: record.overlaps, moving: record.moving, ms: record.ms, duration: record.duration, crossfade: record.crossfade, reflowAt: record.reflowAt };
  });
}

test.describe('motion', () => {
  test('Search fades in with its glass, showing on the frame after the key, and closes faster', async ({ page }) => {
    await openDesktop(page);

    await page.keyboard.press('ControlOrMeta+Shift+P');
    const input = page.getByRole('combobox', { name: 'Search' });
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();

    const opening = await glassMotion(page, '[aria-modal="true"] .pane-glass');
    expect(opening.name).toBe('pane-glass-in');
    expect(opening.duration).toBe(0.16);
    // One frame in already, so the first frame after the key is not blank.
    expect(opening.delay).toBe(-0.016);

    // The selected row is wherever the arrow keys put it, with no cross-fade trailing the keystroke.
    const rowDuration = await page.evaluate(() => {
      const row = document.querySelector('[role="option"]');
      return row ? getComputedStyle(row).transitionDuration : null;
    });
    expect(rowDuration).toBe('0s');

    await page.keyboard.press('Escape');
    const closing = await glassMotion(page, '[data-pane-part="dialog"][data-state="closed"] > .pane-glass');
    expect(closing.name).toBe('pane-glass-out');
    expect(closing.duration).toBeLessThan(opening.duration);
    await expect(page.locator('[data-pane-part="dialog"]')).toHaveCount(0);
  });

  test('a dialog fades in and out with its glass and its scrim', async ({ page }) => {
    await openDesktop(page);

    await page.getByRole('button', { name: `New pane in ${project.name}` }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect((await glassMotion(page, '[aria-modal="true"] .pane-glass')).name).toBe('pane-glass-in');
    expect((await glassMotion(page, '.pane-glass-scrim')).name).toBe('pane-glass-in');

    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    // Closing, it stays out of reach while it fades, then goes.
    expect((await glassMotion(page, '.pane-glass-scrim[data-state="closed"]')).name).toBe('pane-glass-out');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[data-pane-part="dialog"]')).toHaveCount(0);
  });

  test('a menu fades out after it closes, out of reach while it goes', async ({ page }) => {
    await openDesktop(page);

    await page.getByRole('button', { name: 'More', exact: true }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    expect(await menu.evaluate((element) => getComputedStyle(element).animationName)).toBe('pane-glass-in');

    await page.keyboard.press('Escape');
    const closing = await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>('.pane-glass[data-state="closed"]');
      return element ? { name: getComputedStyle(element).animationName, hidden: element.getAttribute('aria-hidden'), inert: element.inert } : null;
    });
    expect(closing).toEqual({ name: 'pane-glass-out', hidden: 'true', inert: true });
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.locator('.pane-glass[data-state="closed"]')).toHaveCount(0);
  });

  test('the sidebar docks: it never covers the content, closes in about 0.17 s and opens in about 0.22 s', async ({ page }) => {
    await openDesktop(page);
    const sidebar = page.locator('.pane-sidebar-slot');
    const main = page.locator('[data-pane-part="main"]');
    const openWidth = (await main.boundingBox())?.width ?? 0;

    const closing = await recordDock(page, 'Collapse sidebar');
    expect(closing.overlaps).toEqual([]);
    expect(closing.duration).toBe(170);
    expect(closing.moving).toBeGreaterThan(4);
    // Wall clock, from the first moving frame; loose, for slow CI runners.
    expect(closing.ms).toBeLessThan(800);
    // The content widened as the close started, behind the terminal's overlay.
    expect(closing.reflowAt).toBe('start');
    await expect(sidebar).toHaveCSS('width', '48px');

    const opening = await recordDock(page, 'Expand sidebar');
    expect(opening.overlaps).toEqual([]);
    expect(opening.duration).toBe(220);
    expect(opening.moving).toBeGreaterThan(4);
    expect(opening.ms).toBeLessThan(800);
    // It narrows once, at the end, behind the terminal's overlay.
    expect(opening.reflowAt).toBe('end');
    expect((await main.boundingBox())?.width).toBeCloseTo(openWidth, 0);
    expect(await sidebar.evaluate((element) => element.getAnimations().length)).toBe(0);
  });

  test('the sidebar More menu grows upward from the right edge of its trigger', async ({ page }) => {
    await openDesktop(page);

    const trigger = page.getByRole('button', { name: 'More', exact: true });
    await trigger.click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();

    // The trigger sits at the right of the sidebar footer, so the menu opens
    // upward from it: anchored by its bottom-right corner to the trigger's
    // right edge, above the trigger, and on screen.
    const { origin, left, right, bottom, width, height } = await menu.evaluate((element: HTMLElement) => {
      const box = element.getBoundingClientRect();
      return {
        origin: getComputedStyle(element).transformOrigin,
        left: box.left,
        right: box.right,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
      };
    });
    const triggerBox = await trigger.boundingBox();
    if (!triggerBox) throw new Error('More menu trigger has no box');
    const [originX, originY] = origin.split(' ').map(Number.parseFloat);
    expect(originX).toBeCloseTo(width, 0);
    expect(originY).toBeCloseTo(height, 0);
    expect(right).toBeCloseTo(triggerBox.x + triggerBox.width, 0);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(bottom).toBeLessThanOrEqual(triggerBox.y);
  });

  test('dialog buttons do not scale or ease under the pointer', async ({ page }) => {
    await openDesktop(page);

    await page.getByRole('button', { name: `New pane in ${project.name}` }).click();
    const cancel = page.getByRole('dialog').getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeVisible();

    const resting = await cancel.evaluate((element) => ({
      transform: getComputedStyle(element).transform,
      duration: getComputedStyle(element).transitionDuration,
    }));
    expect(resting.transform).toBe('none');
    expect(resting.duration).toBe('0s');

    const box = await cancel.boundingBox();
    if (!box) throw new Error('Cancel button has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      await page.waitForTimeout(150);
      expect(await cancel.evaluate((element) => getComputedStyle(element).transform)).toBe('none');
    } finally {
      await page.mouse.up();
    }
  });

  test('Reduce Motion: the sidebar crossfades without sliding, and glass fades in 120 ms', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openDesktop(page);

    await page.getByRole('button', { name: 'More', exact: true }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    expect(await menu.evaluate((element) => {
      const style = getComputedStyle(element);
      return { name: style.animationName, duration: style.animationDuration };
    })).toEqual({ name: 'pane-glass-in', duration: '0.12s' });

    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: `New pane in ${project.name}` }).click();
    const cancel = page.getByRole('dialog').getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeVisible();
    const box = await cancel.boundingBox();
    if (!box) throw new Error('Cancel button has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      expect(await cancel.evaluate((element) => getComputedStyle(element).transform)).toBe('none');
    } finally {
      await page.mouse.up();
    }
    // Releasing the press clicked Cancel.
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const dock = await recordDock(page, 'Collapse sidebar');
    expect(dock.moving).toBe(0);
    expect(dock.crossfade).toBe(true);
    expect(dock.overlaps).toEqual([]);
    await expect(page.locator('.pane-sidebar-slot')).toHaveCSS('width', '48px');
    // The production build writes 120ms as .12s.
    const crossfade = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--duration-crossfade').trim());
    expect(['120ms', '.12s']).toContain(crossfade);

  });
});
