import { expect, test, type Page } from '@playwright/test';
import type { JsonObject } from '../shared/validation/boundaryDecoder';
import { gotoApp } from './electronApiMock';
import { notifyFixture } from './fixtures/notifySnapshot';
import { dismissStartupDialogs, installSessionsFixture, paneFixture, sessionFixture } from './orchestrationSessionsFixture';
import { collapseSidebar } from './sidebarCompactFixture';

// The main screens at a small phone, a phone and a tablet width: the page never scrolls sideways,
// and every button is on screen with its words whole.
const WIDTHS = [320, 390, 768];

const at = '2026-12-16T12:00:00.000Z';
const panel = (id: string, type: string, title: string, position: number, customState: JsonObject) => ({
  id, sessionId: 'pane-auth', type, title, state: { isActive: type === 'chat', hasBeenViewed: true, customState },
  metadata: { createdAt: at, lastActiveAt: at, position },
});

async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  // Without its slide the sidebar is at rest as soon as it opens or closes.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installSessionsFixture(page,
    [sessionFixture('session-launch', 'Launch', 'Goal.', 'Context.', at, [{ paneId: 'pane-auth', panelIds: [], attachedAt: at }])],
    [paneFixture('pane-auth', 'auth-refactor')],
    {
      notifySnapshot: notifyFixture(),
      initialPanels: [
        panel('dock', 'terminal', 'Terminal', 0, { isInitialized: false }),
        panel('chat', 'chat', 'Claude', 1, { agent: 'claude', launch: { kind: 'new' }, cwd: '/tmp/pane-auth', status: 'idle' }),
      ],
    });
  await gotoApp(page);
  await dismissStartupDialogs(page);
}

/** What is wrong with the width of the page, and of the buttons in `scope`. */
function widthFaults(page: Page, scope: string) {
  return page.evaluate(selector => {
    const faults: string[] = [];
    const sideways = document.documentElement.scrollWidth - window.innerWidth;
    if (sideways > 0) faults.push(`the page scrolls ${sideways}px sideways`);
    for (const button of document.querySelectorAll<HTMLElement>(`${selector} :is(button, [role="button"], [role="tab"], [role="radio"])`)) {
      // A panel with no room for itself waits inert: nobody can reach its buttons.
      if (!button.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || button.closest('[inert]')) continue;
      const box = button.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const name = `"${(button.getAttribute('aria-label') ?? button.textContent ?? '').trim()}"`;
      // A wide table scrolls sideways inside its own box, so its buttons can start past the edge.
      if (!button.closest('table') && (box.left < -0.5 || box.right > window.innerWidth + 0.5)) {
        faults.push(`${name} spans ${Math.round(box.left)} to ${Math.round(box.right)} in a ${window.innerWidth}px window`);
      }
      const texts = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      for (let text = texts.nextNode(); text; text = texts.nextNode()) {
        const holder = text.parentElement;
        // Text shortened with an ellipsis is cut on purpose, and text for screen readers alone is a 1px box.
        if (!holder?.checkVisibility() || !text.textContent?.trim() || holder.offsetWidth === 1 || holder.closest('.truncate') || getComputedStyle(holder).textOverflow === 'ellipsis') continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        const words = range.getBoundingClientRect();
        if (words.left < box.left - 1 || words.right > box.right + 1 || words.top < box.top - 1 || words.bottom > box.bottom + 1) {
          faults.push(`${name} is too small for its text "${text.textContent.trim()}"`);
        }
      }
    }
    return faults;
  }, scope);
}

const expectFits = (page: Page, screen: string, scope = 'body') =>
  expect.poll(() => widthFaults(page, scope), { message: screen }).toEqual([]);

for (const width of WIDTHS) {
  test.describe(`at ${width}px`, () => {
    test.beforeEach(async ({ page }) => { await open(page, width); });

    test('the sidebar fits', async ({ page }) => {
      await expect(page.getByTestId('new-orchestration-session')).toBeVisible();
      // Only its own buttons: on a phone width the open sidebar leaves the page beside it no room.
      await expectFits(page, 'sidebar', '[data-testid="sidebar"]');
      await collapseSidebar(page);
      await expectFits(page, 'collapsed sidebar and home');
    });

    test('approvals fit', async ({ page }) => {
      await page.getByTestId('approvals-nav').click();
      await collapseSidebar(page);
      const column = page.getByTestId('approval-column');
      // One of each: options to pick from, an approval, and a question to answer in words.
      for (const title of ['Which session store should the refactor use?', 'Apply migration 0042 to staging?', 'What should the 2.5 release headline say?']) {
        await page.getByTestId('approvals-row').filter({ hasText: title }).click();
        await expect(column.getByTestId('approval-title')).toHaveText(title);
        await expect(column.getByTestId('approval-send')).toBeVisible();
        await expectFits(page, title);
      }
    });

    test('the chat composer fits', async ({ page }) => {
      await page.getByRole('button', { name: 'Expand project Pane fixtures', exact: true }).click();
      await page.getByRole('button', { name: 'auth-refactor', exact: true }).click();
      await collapseSidebar(page);
      await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
      await expectFits(page, 'chat');
    });

    test('a Session fits, with its details open too', async ({ page }) => {
      await page.getByTestId('orchestration-session-session-launch').click();
      await collapseSidebar(page);
      await expect(page.getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
      await expectFits(page, 'Session');
      await page.getByRole('button', { name: 'Show details', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Refresh Session overview' })).toBeVisible();
      await expectFits(page, 'Session details');
    });

    test('every settings page fits', async ({ page }) => {
      await collapseSidebar(page);
      await page.getByRole('button', { name: 'Settings' }).first().click();
      // A list beside the page, or a menu above it where the list has no room.
      const menu = page.getByRole('combobox', { name: 'Settings category' });
      const list = page.getByRole('navigation', { name: 'Settings categories' });
      await expect(menu.or(list)).toBeVisible();
      const inMenu = await menu.isVisible();
      if (inMenu) await menu.click();
      const names = await (inMenu ? page.getByRole('option') : list.getByRole('button')).allTextContents();
      expect(names).toContain('Appearance');
      if (inMenu) await page.keyboard.press('Escape');
      for (const name of names) {
        if (inMenu) await menu.click();
        await (inMenu ? page.getByRole('option', { name, exact: true }) : list.getByRole('button', { name, exact: true })).click();
        await expect(page.getByRole('listbox')).toBeHidden();
        await expectFits(page, `${name} settings`);
      }
    });
  });
}

test("a narrow Session's details give way to an approval, and stand beside the chat once there is room", async ({ page }) => {
  await open(page, 390);
  await page.getByTestId('orchestration-session-session-launch').click();
  await collapseSidebar(page);
  const details = page.getByTestId('session-overview');
  const showDetails = page.getByRole('button', { name: 'Show details', exact: true });
  await showDetails.click();
  await expect(details).toBeVisible();

  await page.getByTestId('session-approvals-button').click();
  await expect(page.getByTestId('approval-column').getByRole('radio', { name: /Keep Redis/ })).toBeVisible();
  await expect(details).toBeHidden();
  await page.getByRole('radio', { name: /Keep Redis/ }).click();

  await showDetails.click();
  await expect(details).toBeVisible();
  await expect(page.getByTestId('approval-column')).toHaveCount(0);

  await page.setViewportSize({ width: 1200, height: 844 });
  await expect(page.getByRole('button', { name: /^Restore/ })).toHaveCount(0);
  await expect(details).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand terminal' })).toBeEnabled();
  await page.getByRole('button', { name: 'Expand terminal' }).click();
  await expect(page.getByRole('button', { name: 'Collapse terminal' })).toBeVisible();
});
