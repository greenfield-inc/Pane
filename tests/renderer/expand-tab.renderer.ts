import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    expandTabTest: { expanded: () => string | null; showTab: (tab: string) => void };
    expandTabMarks: { removed: number; page: Element | null; webview: Element | null };
  }
}

const TITLE_BAR = 38;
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
    return { sidebar: box('sidebar'), left: box('split-left'), right: box('split-right'), scroll: document.querySelector('[data-testid="chat-scroll"]')!.scrollTop };
  });
}

async function rectOf(page: Page, selector: string) {
  return page.locator(selector).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  });
}

test.describe('expand a tab to fill the window (T-161)', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test('a browser tab expands over the window and collapses to the same layout, without remounting its page', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=split');
    const pageSelector = '[data-browser-page="b1"]';
    await expect(page.locator(`${pageSelector} webview`)).toHaveCount(1);
    await page.getByTestId('chat-scroll').evaluate((element) => { element.scrollTop = 600; });
    const before = await layout(page);
    const slot = await rectOf(page, '[data-browser-slot="b1"]');
    await markPage(page, pageSelector);

    // The toolbar's Expand: the page covers everything under the title bar.
    await page.locator(pageSelector).getByTestId('expand-tab').click();
    await expect(page.locator(pageSelector)).toHaveAttribute('data-expanded', 'true');
    expect(await rectOf(page, pageSelector)).toEqual({ left: 0, top: TITLE_BAR, width: 1400, height: 900 - TITLE_BAR });
    await expect(page.locator(pageSelector).getByTestId('expand-tab')).toHaveText('Collapse');
    // Nothing under it moved.
    expect(await layout(page)).toEqual(before);

    // Esc in Pane's own controls collapses it.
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

  test('a page in an approval expands over the window and collapses into the column, without remounting it', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=approval');
    const region = '[data-testid="expandable-region"]';
    await expect(page.locator(`${region} webview`)).toHaveCount(1);
    await page.getByTestId('chat-scroll').evaluate((element) => { element.scrollTop = 600; });
    const before = await layout(page);
    const placed = await rectOf(page, region);
    await markPage(page, region);

    await page.getByTestId('approval-tabs').getByTestId('expand-tab').click();
    await expect(page.locator(region)).toHaveAttribute('data-expanded', 'true');
    expect(await rectOf(page, region)).toEqual({ left: 0, top: TITLE_BAR, width: 1400, height: 900 - TITLE_BAR });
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

  test('a page on the Autopilot stack expands over the window and collapses in place, without remounting it', async ({ page }) => {
    await page.goto('/renderer-tests/expand-tab.html?surface=autopilot');
    const region = '[data-testid="expandable-region"]';
    await expect(page.locator(`${region} webview`)).toHaveCount(1);
    const before = await layout(page);
    const placed = await rectOf(page, region);
    await markPage(page, region);

    await page.getByTestId('autopilot-entry').getByTestId('expand-tab').click();
    await expect(page.locator(region)).toHaveAttribute('data-expanded', 'true');
    expect(await rectOf(page, region)).toEqual({ left: 0, top: TITLE_BAR, width: 1400, height: 900 - TITLE_BAR });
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
});
