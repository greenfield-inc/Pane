import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    expandTabTest: { expanded: () => string | null; showTab: (tab: string) => void; setSlot: (state: 'active' | 'inactive' | 'closed') => void; collapse: () => void; menuExpand: (select: boolean) => void; sidebarWidth: (side: 'left' | 'right', width: number) => void; maximize: (region: 'sidebar' | 'right-panel' | null) => void; maximizeAside: (on: boolean) => void; showRightSidebar: (on: boolean) => void; mountBrowserSplit: () => void; menuExpandDisabled: () => boolean; mountStageChild: () => void };
    expandTabMarks: { removed: number; page: Element | null; webview: Element | null };
  }
}

const TITLE_BAR = 38;
const LEFT_SIDEBAR = 240;
const RIGHT_SIDEBAR = 260;
/** The main content: between the two sidebars, under the title bar. */
const MAIN = { left: LEFT_SIDEBAR, top: TITLE_BAR, width: 1400 - LEFT_SIDEBAR - RIGHT_SIDEBAR, height: 900 - TITLE_BAR };
const EXPAND_KEY = 'ControlOrMeta+Shift+Enter';

/** Marks the page and its <webview>, and counts every webview removed from the document from now on. */
async function markPage(page: Page, pageSelector: string) {
  await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const marks = { removed: 0, page: root, webview: root?.querySelector('webview') ?? null };
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (node instanceof Element && (node.tagName === 'WEBVIEW' || node.querySelector('webview'))) marks.removed += 1;
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
    window.expandTabMarks = marks;
  }, pageSelector);
}

/** The same page and webview elements as when marked, and none removed: the page never reloaded. */
async function expectSamePage(page: Page, pageSelector: string) {
  const same = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const marks = window.expandTabMarks;
    return { page: root === marks.page, webview: marks.webview !== null && root?.querySelector('webview') === marks.webview, removed: marks.removed };
  }, pageSelector);
  expect(same).toEqual({ page: true, webview: true, removed: 0 });
}

async function layout(page: Page) {
  return page.evaluate(() => {
    const box = (testId: string) => {
      const rect = document.querySelector(`[data-testid="${testId}"]`)!.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    };
    return { sidebar: box('sidebar'), left: box('split-left'), right: box('split-right'), details: box('right-sidebar'), scroll: document.querySelector('[data-testid="chat-scroll"]')!.scrollTop };
  });
}

async function rectOf(page: Page, selector: string) {
  return page.locator(selector).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  });
}

test.describe('expand a tab to fill the main content (T-161)', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test('a browser tab expands over the main content and collapses to the same layout, without remounting its page', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=split');
    const pageSelector = '[data-browser-page="b1"]';
    await expect(page.locator(`${pageSelector} webview`)).toHaveCount(1);
    await page.getByTestId('chat-scroll').evaluate((element) => { element.scrollTop = 600; });
    const before = await layout(page);
    const slot = await rectOf(page, '[data-browser-slot="b1"]');
    await markPage(page, pageSelector);

    // The toolbar's Expand: the page covers both splits, not the sidebars.
    await page.locator(pageSelector).getByTestId('expand-tab').click();
    await expect(page.locator(pageSelector)).toHaveAttribute('data-expanded', 'true');
    expect(await rectOf(page, pageSelector)).toEqual(MAIN);
    await expect(page.locator(pageSelector).getByTestId('expand-tab')).toHaveText('Collapse');
    // Nothing under it moved.
    expect(await layout(page)).toEqual(before);

    // Esc in Pane's own controls collapses it, though a list box sits on screen (the Diff tab's file
    // list is one): only a list box something opened keeps Esc (F-1).
    await expect(page.getByTestId('persistent-listbox')).toBeVisible();
    await page.locator(pageSelector).getByTestId('expand-tab').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator(pageSelector)).not.toHaveAttribute('data-expanded', 'true');
    expect(await rectOf(page, pageSelector)).toEqual(slot);
    expect(await layout(page)).toEqual(before);

    // The shortcut expands the tab and toggles it back.
    await page.locator(pageSelector).getByTestId('expand-tab').focus();
    await page.keyboard.press(EXPAND_KEY);
    await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).toBe('browser:b1');
    await page.keyboard.press(EXPAND_KEY);
    await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).toBeNull();
    expect(await rectOf(page, pageSelector)).toEqual(slot);
    expect(await layout(page)).toEqual(before);

    await expectSamePage(page, pageSelector);
  });

  test('a page in an approval expands over the main content and collapses into the column, without remounting it', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=approval');
    const region = '[data-testid="expandable-region"]';
    await expect(page.locator(`${region} webview`)).toHaveCount(1);
    await page.getByTestId('chat-scroll').evaluate((element) => { element.scrollTop = 600; });
    const before = await layout(page);
    const placed = await rectOf(page, region);
    await markPage(page, region);

    await page.getByTestId('approval-tabs').getByTestId('expand-tab').click();
    await expect(page.locator(region)).toHaveAttribute('data-expanded', 'true');
    expect(await rectOf(page, region)).toEqual(MAIN);
    // Its bar names the page and keeps Collapse in view; nothing covers the page.
    await expect(page.getByTestId('expanded-bar')).toContainText('Web prototype');
    const center = await page.evaluate(() => { const element = document.elementFromPoint(700, 500); return element?.closest('[data-testid="expandable-region"]') !== null; });
    expect(center).toBe(true);
    expect(await layout(page)).toEqual(before);

    // Esc collapses it and never also closes the approval column underneath.
    await page.getByTestId('expanded-bar').getByTestId('expand-tab').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator(region)).toHaveAttribute('data-expanded', 'false');
    await expect(page.getByTestId('approval-column')).toBeVisible();
    expect(await rectOf(page, region)).toEqual(placed);
    expect(await layout(page)).toEqual(before);
    // No ancestor is left lifted.
    await expect(page.locator('[data-expand-ancestor]')).toHaveCount(0);

    await expectSamePage(page, region);
  });

  test('a page on the Autopilot stack expands over the main content and collapses in place, without remounting it', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=autopilot');
    const region = '[data-testid="expandable-region"]';
    await expect(page.locator(`${region} webview`)).toHaveCount(1);
    const before = await layout(page);
    const placed = await rectOf(page, region);
    await markPage(page, region);

    await page.getByTestId('autopilot-entry').getByTestId('expand-tab').click();
    await expect(page.locator(region)).toHaveAttribute('data-expanded', 'true');
    expect(await rectOf(page, region)).toEqual(MAIN);
    const covered = await page.evaluate(() => document.elementFromPoint(700, 500)?.closest('[data-testid="expandable-region"]') !== null);
    expect(covered).toBe(true);

    await page.keyboard.press(EXPAND_KEY);
    await expect(page.locator(region)).toHaveAttribute('data-expanded', 'false');
    expect(await rectOf(page, region)).toEqual(placed);
    expect(await layout(page)).toEqual(before);
    await expectSamePage(page, region);
  });

  test('an expanded page whose tab is left (an agent or a key switches it) collapses, so the next page starts in place', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=approval');
    await page.getByTestId('approval-tabs').getByTestId('expand-tab').click();
    await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).not.toBeNull();
    await page.evaluate(() => window.expandTabTest.showTab('qa'));
    await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).toBeNull();
    await expect(page.locator('[data-expand-ancestor]')).toHaveCount(0);
    await expect(page.getByTestId('approval-tabs').getByTestId('expand-tab')).toHaveCount(0);
  });

  const expanded = (page: Page) => page.evaluate(() => window.expandTabTest.expanded());

  test('F-5: an expanded browser tab collapses when its split shows another tab, or the tab closes', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=split');
    const pageSelector = '[data-browser-page="b1"]';
    await expect(page.locator(`${pageSelector} webview`)).toHaveCount(1);
    const slot = await rectOf(page, '[data-browser-slot="b1"]');
    for (const away of ['inactive', 'closed'] as const) {
      await page.evaluate(() => window.expandTabTest.setSlot('active'));
      await page.locator(pageSelector).getByTestId('expand-tab').click();
      await expect.poll(() => expanded(page)).toBe('browser:b1');
      await page.evaluate((state) => window.expandTabTest.setSlot(state), away);
      await expect.poll(() => expanded(page)).toBeNull();
      // A closed tab's page leaves the layer here (no agent holds it); one switched away stays, hidden.
      if (away === 'inactive') await expect(page.locator(pageSelector)).not.toHaveAttribute('data-expanded', 'true');
      else await expect(page.locator(`${pageSelector}[data-expanded="true"]`)).toHaveCount(0);
    }
    // Shown again, it is back in its place, not expanded.
    await page.evaluate(() => window.expandTabTest.setSlot('active'));
    await expect.poll(() => rectOf(page, pageSelector)).toEqual(slot);
  });

  test('F-5: the tab menu\'s Expand on a tab not in view shows it, then expands it; with nothing showing it, it gives up', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=split&inactive');
    const pageSelector = '[data-browser-page="b1"]';
    // The menu shows the tab first: it comes into view expanded and stays so.
    await page.evaluate(() => window.expandTabTest.menuExpand(true));
    await expect(page.locator(pageSelector)).toHaveAttribute('data-expanded', 'true');
    await page.waitForTimeout(1500);
    expect(await expanded(page)).toBe('browser:b1');
    await page.keyboard.press(EXPAND_KEY);
    await expect.poll(() => expanded(page)).toBeNull();
    // Expanded while its tab stays out of view: after a moment it collapses instead of waiting forever.
    await page.evaluate(() => window.expandTabTest.setSlot('inactive'));
    await page.evaluate(() => window.expandTabTest.menuExpand(false));
    await expect.poll(() => expanded(page)).toBe('browser:b1');
    await expect.poll(() => expanded(page), { timeout: 3000 }).toBeNull();
  });

  test('F-5: a to-do\'s attached page expands over the main content and collapses in place, without remounting it', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=todo');
    const region = '[data-testid="todo-split-attachment"] [data-testid="expandable-region"]';
    await expect(page.locator(`${region} webview`)).toHaveCount(1);
    const before = await layout(page);
    const placed = await rectOf(page, region);
    await markPage(page, region);
    await page.getByTestId('todo-split-filebar').getByTestId('expand-tab').click();
    await expect(page.locator(region)).toHaveAttribute('data-expanded', 'true');
    expect(await rectOf(page, region)).toEqual(MAIN);
    await page.keyboard.press(EXPAND_KEY);
    await expect(page.locator(region)).toHaveAttribute('data-expanded', 'false');
    expect(await rectOf(page, region)).toEqual(placed);
    expect(await layout(page)).toEqual(before);
    await expectSamePage(page, region);
  });

  test('F-3: a text document keeps its scroll: what the bigger size moved goes back on collapse', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=autopilot&doc=text');
    const doc = page.getByTestId('autopilot-text-doc');
    await expect(doc).toBeVisible();
    // Near the end, where a taller box can't stay.
    const before = await doc.evaluate((element) => { element.scrollTop = element.scrollHeight; return element.scrollTop; });
    expect(before).toBeGreaterThan(0);
    await page.getByTestId('autopilot-entry').getByTestId('expand-tab').click();
    await expect(page.getByTestId('expandable-region')).toHaveAttribute('data-expanded', 'true');
    await page.waitForTimeout(100);
    expect(await doc.evaluate((element) => element.scrollTop)).toBeLessThan(before);
    await page.keyboard.press(EXPAND_KEY);
    await expect(page.getByTestId('expandable-region')).toHaveAttribute('data-expanded', 'false');
    expect(await doc.evaluate((element) => element.scrollTop)).toBe(before);

    // Scrolled while expanded: it stays where the person left it.
    await page.getByTestId('autopilot-entry').getByTestId('expand-tab').click();
    await expect(page.getByTestId('expandable-region')).toHaveAttribute('data-expanded', 'true');
    await page.waitForTimeout(100);
    await doc.evaluate((element) => { element.scrollTop = 40; });
    await page.keyboard.press(EXPAND_KEY);
    await expect(page.getByTestId('expandable-region')).toHaveAttribute('data-expanded', 'false');
    expect(await doc.evaluate((element) => element.scrollTop)).toBe(40);
  });

  test('F-4: in an expanded Explainer, the page\'s own frame still takes Esc and the Expand key', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=approval');
    await page.evaluate(() => window.expandTabTest.showTab('summary'));
    const frame = page.frameLocator('[data-testid="approval-summary-frame"]');
    await expect(frame.getByText('Explainer line 1:')).toBeVisible();
    const region = page.getByTestId('expandable-region');
    // The Expand key from inside the frame expands it.
    await frame.getByText('Explainer line 3:').click();
    await page.keyboard.press(EXPAND_KEY);
    await expect(region).toHaveAttribute('data-expanded', 'true');
    // Esc from inside the frame collapses it.
    await frame.getByText('Explainer line 3:').click();
    await page.keyboard.press('Escape');
    await expect(region).toHaveAttribute('data-expanded', 'false');
    // Its scroll, read through the frame, is kept too (F-3).
    const scroller = page.locator('[data-testid="approval-summary-frame"]');
    const before = await scroller.evaluate((element) => {
      // SAFETY: the locator is the Explainer's <iframe>, whose srcdoc page is same-origin.
      const root = (element as HTMLIFrameElement).contentDocument!.scrollingElement!;
      root.scrollTop = root.scrollHeight;
      return root.scrollTop;
    });
    await page.getByTestId('approval-tabs').getByTestId('expand-tab').click();
    await expect(region).toHaveAttribute('data-expanded', 'true');
    await page.waitForTimeout(100);
    await page.getByTestId('expanded-bar').getByTestId('expand-tab').click();
    await expect(region).toHaveAttribute('data-expanded', 'false');
    // SAFETY: as above, the Explainer's same-origin <iframe>.
    expect(await scroller.evaluate((element) => (element as HTMLIFrameElement).contentDocument!.scrollingElement!.scrollTop)).toBe(before);
  });

  test('F-6: while expanded the layout underneath is inert; collapsing puts focus back on Expand', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=approval');
    const expand = page.getByTestId('approval-tabs').getByTestId('expand-tab');
    await expand.click();
    const region = page.getByTestId('expandable-region');
    await expect(region).toHaveAttribute('data-expanded', 'true');
    await expect(region).toHaveAttribute('role', 'region');
    await expect(region).toHaveAttribute('aria-label', 'Web prototype, expanded');
    const inert = () => page.evaluate(() => ['split-left', 'approval-tabs', 'sidebar', 'right-sidebar'].map((id) => document.querySelector(`[data-testid="${id}"]`)!.closest('[inert]') !== null));
    // The splits it covers are inert; both sidebars stay live.
    expect(await inert()).toEqual([true, true, false, false]);
    // The title bar stays live.
    expect(await page.evaluate(() => document.querySelector('[data-testid="window-title-bar"]')!.closest('[inert]') === null)).toBe(true);
    // The bar's Collapse goes away as it collapses: focus returns to the Expand that opened it.
    await page.getByTestId('expanded-bar').getByTestId('expand-tab').click();
    await expect(region).toHaveAttribute('data-expanded', 'false');
    await expect(expand).toBeFocused();
    expect(await inert()).toEqual([false, false, false, false]);
  });

  const inert = (page: Page, selector: string) => page.evaluate((target) => document.querySelector(target)!.closest('[inert]') !== null, selector);

  test('G-1: an inert React set while a page was expanded survives the collapse', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=approval&slot');
    const browserPage = '[data-browser-page="b1"]';
    await expect(page.locator(`${browserPage} webview`)).toHaveCount(1);
    await expect(page.locator(browserPage)).not.toHaveAttribute('inert', '');
    await page.getByTestId('approval-tabs').getByTestId('expand-tab').click();
    await expect(page.getByTestId('expandable-region')).toHaveAttribute('data-expanded', 'true');
    // Covered by the expanded page: Pane made it inert.
    await expect(page.locator(browserPage)).toHaveAttribute('inert', '');
    // In one tick, its tab goes out of view (React makes it inert) and the page collapses.
    await page.evaluate(() => { window.expandTabTest.setSlot('inactive'); window.expandTabTest.collapse(); });
    await expect.poll(() => expanded(page)).toBeNull();
    await expect(page.getByTestId('expandable-region')).toHaveAttribute('data-expanded', 'false');
    // Hidden, so still inert: the collapse gave back only what Pane set.
    await expect(page.locator(browserPage)).toHaveAttribute('inert', '');
    // Shown again, React makes it live.
    await page.evaluate(() => window.expandTabTest.setSlot('active'));
    await expect(page.locator(browserPage)).not.toHaveAttribute('inert', '');
  });

  test('G-2: while a browser tab is drawn expanded, the layout under it is inert; live again after', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=split');
    const pageSelector = '[data-browser-page="b1"]';
    await expect(page.locator(`${pageSelector} webview`)).toHaveCount(1);
    await page.locator(pageSelector).getByTestId('expand-tab').click();
    await expect(page.locator(pageSelector)).toHaveAttribute('data-expanded', 'true');
    await expect(page.locator(pageSelector)).toHaveAttribute('role', 'region');
    expect([await inert(page, '[data-testid="split-left"]'), await inert(page, pageSelector)]).toEqual([true, false]);
    // Both sidebars stay live beside it.
    expect([await inert(page, '[data-testid="sidebar"]'), await inert(page, '[data-testid="right-sidebar"]')]).toEqual([false, false]);
    expect(await inert(page, '[data-testid="window-title-bar"]')).toBe(false);
    await page.locator(pageSelector).getByTestId('expand-tab').click();
    await expect(page.locator(pageSelector)).not.toHaveAttribute('data-expanded', 'true');
    expect([await inert(page, '[data-testid="sidebar"]'), await inert(page, '[data-testid="split-left"]')]).toEqual([false, false]);
  });

  /** What is drawn at the middle of a test id's box. */
  const atMiddle = (page: Page, testId: string) => page.evaluate((id) => {
    const rect = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
    return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.closest(`[data-testid="${id}"]`) !== null;
  }, testId);

  for (const surface of ['split', 'approval'] as const) {
    test(`M-501: expanded (${surface}), both sidebars stay usable, and dragging or hiding them keeps it filling the main content`, async ({ page }) => {
      await page.goto(`/renderer-tests/expand-tab.html?surface=${surface}`);
      const target = surface === 'split' ? '[data-browser-page="b1"]' : '[data-testid="expandable-region"]';
      await expect(page.locator(`${target} webview`)).toHaveCount(1);
      const placed = await rectOf(page, target);
      await markPage(page, target);
      await (surface === 'split' ? page.locator(target).getByTestId('expand-tab') : page.getByTestId('approval-tabs').getByTestId('expand-tab')).click();
      await expect(page.locator(target)).toHaveAttribute('data-expanded', 'true');
      expect(await rectOf(page, target)).toEqual(MAIN);
      // It covers both splits, and neither sidebar.
      expect(await atMiddle(page, 'sidebar')).toBe(true);
      expect(await atMiddle(page, 'right-sidebar')).toBe(true);
      await page.getByTestId('right-sidebar').getByRole('button', { name: 'Refresh' }).click();

      await page.evaluate(() => window.expandTabTest.sidebarWidth('left', 320));
      await expect.poll(() => rectOf(page, target)).toEqual({ ...MAIN, left: 320, width: 1400 - 320 - RIGHT_SIDEBAR });
      await page.evaluate(() => window.expandTabTest.sidebarWidth('right', 180));
      await expect.poll(() => rectOf(page, target)).toEqual({ ...MAIN, left: 320, width: 1400 - 320 - 180 });
      await page.evaluate(() => window.expandTabTest.sidebarWidth('right', 0));
      await expect.poll(() => rectOf(page, target)).toEqual({ ...MAIN, left: 320, width: 1400 - 320 });
      await page.evaluate(() => { window.expandTabTest.sidebarWidth('left', 240); window.expandTabTest.sidebarWidth('right', 260); });
      await expect.poll(() => rectOf(page, target)).toEqual(MAIN);
      expect(await page.evaluate(() => window.expandTabTest.expanded())).not.toBeNull();

      await page.keyboard.press(EXPAND_KEY);
      await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).toBeNull();
      await expect.poll(() => rectOf(page, target)).toEqual(placed);
      await expect(page.locator('[data-expand-kept]')).toHaveCount(0);
      await expectSamePage(page, target);
    });

    test(`K-1: maximizing the right panel or the left sidebar while expanded (${surface}) collapses the tab, so the maximized region is on top`, async ({ page }) => {
      await page.goto(`/renderer-tests/expand-tab.html?surface=${surface}`);
      const target = surface === 'split' ? '[data-browser-page="b1"]' : '[data-testid="expandable-region"]';
      await expect(page.locator(`${target} webview`)).toHaveCount(1);
      await markPage(page, target);
      const expand = () => (surface === 'split' ? page.locator(target).getByTestId('expand-tab') : page.getByTestId('approval-tabs').getByTestId('expand-tab')).click();
      await expand();
      await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).not.toBeNull();
      // Focus in the live right sidebar, then maximize it (⌘K ⌘M acts on the focused region).
      await page.getByTestId('right-sidebar').getByRole('button', { name: 'Refresh' }).focus();
      await page.evaluate(() => window.expandTabTest.maximize('right-panel'));
      await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).toBeNull();
      await expect(page.locator(target)).not.toHaveAttribute('data-expanded', 'true');
      // The maximized panel covers the main content, and nothing is drawn over it.
      expect(await page.evaluate(() => document.elementFromPoint(700, 500)?.closest('[data-testid="right-sidebar"]') !== null)).toBe(true);
      await page.evaluate(() => window.expandTabTest.maximize(null));
      // The left sidebar, too.
      await expand();
      await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).not.toBeNull();
      await page.evaluate(() => window.expandTabTest.maximize('sidebar'));
      await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).toBeNull();
      await page.evaluate(() => window.expandTabTest.maximize(null));
      // And the Session sidebar, maximized with its own state.
      await expand();
      await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).not.toBeNull();
      await page.evaluate(() => window.expandTabTest.maximizeAside(true));
      await expect.poll(() => page.evaluate(() => window.expandTabTest.expanded())).toBeNull();
      await expectSamePage(page, target);
    });

    test(`K-3: with a sidebar or panel maximized, the Expand key (and the tab menu) leave the covered tab alone (${surface})`, async ({ page }) => {
      await page.goto(`/renderer-tests/expand-tab.html?surface=${surface}`);
      const target = surface === 'split' ? '[data-browser-page="b1"]' : '[data-testid="expandable-region"]';
      await expect(page.locator(`${target} webview`)).toHaveCount(1);
      // The tab is the one last used, so the key would pick it.
      await (surface === 'split' ? page.locator(target).getByTestId('expand-tab') : page.getByTestId('approval-tabs').getByTestId('expand-tab')).focus();
      const maximizes: Array<[string, () => void, () => void]> = [
        ['right-panel', () => window.expandTabTest.maximize('right-panel'), () => window.expandTabTest.maximize(null)],
        ['sidebar', () => window.expandTabTest.maximize('sidebar'), () => window.expandTabTest.maximize(null)],
        ['Session sidebar', () => window.expandTabTest.maximizeAside(true), () => window.expandTabTest.maximizeAside(false)],
      ];
      for (const [, maximize, restore] of maximizes) {
        await page.evaluate(maximize);
        await expect.poll(() => inert(page, '[data-testid="split-right"]')).toBe(true);
        await page.getByTestId('right-sidebar').getByRole('button', { name: 'Refresh' }).focus();
        await page.keyboard.press(EXPAND_KEY);
        if (surface === 'split') expect(await page.evaluate(() => window.expandTabTest.menuExpandDisabled())).toBe(true);
        // Given time to expand, it didn't.
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => window.expandTabTest.expanded())).toBeNull();
        await expect(page.locator(target)).not.toHaveAttribute('data-expanded', 'true');
        await page.evaluate(restore);
        await expect.poll(() => inert(page, '[data-testid="split-right"]')).toBe(false);
      }
      // Restored, the same key expands it.
      if (surface === 'split') expect(await page.evaluate(() => window.expandTabTest.menuExpandDisabled())).toBe(false);
      await page.keyboard.press(EXPAND_KEY);
      await expect(page.locator(target)).toHaveAttribute('data-expanded', 'true');
    });
  }

  test('K-2: a split mounted in the main content while a tab is expanded is inert under it, and live again after', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=split');
    const pageSelector = '[data-browser-page="b1"]';
    await expect(page.locator(`${pageSelector} webview`)).toHaveCount(1);
    await page.locator(pageSelector).getByTestId('expand-tab').click();
    await expect(page.locator(pageSelector)).toHaveAttribute('data-expanded', 'true');
    await page.evaluate(() => window.expandTabTest.mountStageChild());
    await expect.poll(() => inert(page, '[data-testid="late-split"]')).toBe(true);
    // A sidebar mounted again while expanded stays live, and the tab stops at its edge.
    await page.evaluate(() => window.expandTabTest.showRightSidebar(false));
    await expect(page.getByTestId('right-sidebar')).toHaveCount(0);
    await expect.poll(() => rectOf(page, pageSelector)).toEqual({ ...MAIN, width: 1400 - LEFT_SIDEBAR });
    await page.evaluate(() => window.expandTabTest.showRightSidebar(true));
    await expect.poll(() => rectOf(page, pageSelector)).toEqual(MAIN);
    expect(await inert(page, '[data-testid="right-sidebar"]')).toBe(false);
    await page.getByTestId('right-sidebar').getByRole('button', { name: 'Refresh' }).click();
    // A split with a browser tab mounted while expanded: its page, drawn from the app-level layer, is covered too.
    await page.evaluate(() => window.expandTabTest.mountBrowserSplit());
    await expect(page.locator('[data-browser-page="b2"] webview')).toHaveCount(1);
    await expect.poll(() => inert(page, '[data-browser-page="b2"]')).toBe(true);
    await page.locator(pageSelector).getByTestId('expand-tab').click();
    await expect(page.locator(pageSelector)).not.toHaveAttribute('data-expanded', 'true');
    expect(await inert(page, '[data-testid="late-split"]')).toBe(false);
    await expect.poll(() => inert(page, '[data-browser-page="b2"]')).toBe(false);
  });

  test('G-4: Esc typed in a field of an expanded Explainer stays with the field', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=approval');
    await page.evaluate(() => window.expandTabTest.showTab('summary'));
    const frame = page.frameLocator('[data-testid="approval-summary-frame"]');
    await page.getByTestId('approval-tabs').getByTestId('expand-tab').click();
    const region = page.getByTestId('expandable-region');
    await expect(region).toHaveAttribute('data-expanded', 'true');
    await frame.getByLabel('Explainer note').click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await expect(region).toHaveAttribute('data-expanded', 'true');
    // Outside the field, Esc collapses.
    await frame.getByText('Explainer line 3:').click();
    await page.keyboard.press('Escape');
    await expect(region).toHaveAttribute('data-expanded', 'false');
  });

  test('G-5: a non-modal Pane dialog holding focus keeps Esc; closed, Esc collapses', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=approval');
    await page.getByTestId('approval-tabs').getByTestId('expand-tab').click();
    const region = page.getByTestId('expandable-region');
    await expect(region).toHaveAttribute('data-expanded', 'true');
    // A popover editor, as Pane draws one in a portal: a dialog without aria-modal.
    await page.evaluate(() => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.id = 'g5-dialog';
      dialog.innerHTML = '<button type="button">Rename</button>';
      document.body.append(dialog);
      dialog.querySelector('button')!.focus();
    });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await expect(region).toHaveAttribute('data-expanded', 'true');
    await page.evaluate(() => document.getElementById('g5-dialog')!.remove());
    await page.getByTestId('expanded-bar').getByTestId('expand-tab').focus();
    await page.keyboard.press('Escape');
    await expect(region).toHaveAttribute('data-expanded', 'false');
  });
});
