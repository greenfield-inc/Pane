import { expect, test, type Page } from '@playwright/test';
import type { NotifyCommand, NotifySnapshot } from '../shared/types/notify';
import { installElectronApiMock } from './electronApiMock';
import { notifyFixture } from './fixtures/notifySnapshot';

// The approvals shelf (D-49): notify.html?view=shelf over a mocked queue.
interface ShelfMock {
  getNotifyCommands(): NotifyCommand[];
  getNotifyShelfCalls(): string[];
  openShelfCard(open: { id?: string }): void;
  emitNotifySnapshot(snapshot: NotifySnapshot): void;
}
type MockWindow = typeof window & { __paneTestElectronMock: ShelfMock };

function shelfSnapshot(): NotifySnapshot {
  return { ...notifyFixture(), stripSurface: 'window' };
}

/** The shelf takes the mouse one way on macOS and Windows and another on Linux X11; `navigator.platform` says which. */
async function openShelf(page: Page, platform = 'MacIntel') {
  await page.addInitScript((value) => Object.defineProperty(navigator, 'platform', { get: () => value }), platform);
  await installElectronApiMock(page, { notifySnapshot: shelfSnapshot() });
  await page.goto('/notify.html?view=shelf');
  await expect(page.getByTestId('notify-shelf')).toBeVisible({ timeout: 30_000 });
}

// SAFETY: installElectronApiMock installs these test-only controls on the page before it loads.
const commands = (page: Page) => page.evaluate(() => (window as MockWindow).__paneTestElectronMock.getNotifyCommands());
// SAFETY: as above.
const shelfCalls = (page: Page) => page.evaluate(() => (window as MockWindow).__paneTestElectronMock.getNotifyShelfCalls());

test.describe('The approvals shelf', () => {
  test('shows every waiting approval, takes no keyboard on its own, and takes the mouse only over its parts', async ({ page }) => {
    await openShelf(page);
    const shelf = page.getByRole('region', { name: 'Approvals' });
    await expect(shelf.getByRole('button', { name: /3 waiting/ })).toBeVisible();
    for (const headline of [/^Which session store/, /^Apply migration 0042/, /^What should the 2\.5 release/]) {
      await expect(shelf.getByRole('button', { name: headline })).toBeVisible();
    }
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.mouse.move(5, 5);
    await shelf.getByRole('button', { name: /^Apply migration 0042/ }).hover();
    await page.mouse.move(5, 5, { steps: 3 });
    await expect.poll(() => shelfCalls(page)).toEqual(['mouse-on', 'mouse-off']);
  });

  test('on Linux it shapes the window to its parts instead of toggling the mouse', async ({ page }) => {
    await openShelf(page, 'Linux x86_64');
    await expect.poll(() => shelfCalls(page)).toContain('hit-areas');
    await page.getByRole('button', { name: /^Apply migration 0042/ }).hover();
    await page.mouse.move(5, 5, { steps: 3 });
    expect(await shelfCalls(page)).not.toContain('mouse-on');
  });

  test('the shortcut opens the next card, a letter or number key and Enter answer it, and Esc gives the keyboard back', async ({ page }) => {
    await openShelf(page);
    // SAFETY: installElectronApiMock installs this test-only control on the page before it loads.
    await page.evaluate(() => (window as MockWindow).__paneTestElectronMock.openShelfCard({}));
    const card = page.getByRole('dialog', { name: /^Which session store/ });
    await expect(card).toBeVisible();
    await expect(card.getByRole('radio', { checked: true })).toHaveCount(0);

    await page.keyboard.press('c');
    await expect(card.getByRole('radio', { name: 'C: Stateless JWT' })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('2');
    await expect(card.getByRole('radio', { name: 'B: Keep Redis' })).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByTestId('shelf-send')).toHaveText(/Go with B/);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: ['Keep Redis'] }, version: 1 }]);

    await page.keyboard.press('Escape');
    await expect.poll(() => shelfCalls(page)).toContain('release');
  });

  test('Enter on a focused button acts on that button; only Send sends', async ({ page }) => {
    await openShelf(page);
    // SAFETY: installElectronApiMock installs this test-only control on the page before it loads.
    await page.evaluate(() => (window as MockWindow).__paneTestElectronMock.openShelfCard({}));
    const card = page.getByRole('dialog', { name: /^Which session store/ });
    await expect(card).toBeVisible();
    await page.keyboard.press('b');
    await card.getByRole('button', { name: 'Details' }).focus();
    await page.keyboard.press('Enter');
    await expect(card.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Enter');
    await expect(card.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-expanded', 'false');
    await card.getByRole('button', { name: 'None of these' }).focus();
    await page.keyboard.press('Enter');
    await expect(card.getByRole('radio', { checked: true })).toHaveCount(0);
    expect(await commands(page)).toEqual([]);

    // None of these put the keyboard in its text field, where B is a letter: pick with the mouse.
    await card.getByRole('radio', { name: 'B: Keep Redis' }).click();
    await card.getByTestId('shelf-send').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: ['Keep Redis'] }, version: 1 }]);
  });

  test('a card that opens under a still pointer takes the mouse at once', async ({ page }) => {
    await openShelf(page);
    const viewport = page.viewportSize()!;
    // Empty space above the shelf, where the card will open.
    await page.mouse.move(viewport.width / 2, viewport.height - 200);
    expect(await shelfCalls(page)).not.toContain('mouse-on');
    // SAFETY: installElectronApiMock installs this test-only control on the page before it loads.
    await page.evaluate(() => (window as MockWindow).__paneTestElectronMock.openShelfCard({}));
    await expect(page.getByRole('dialog', { name: /^Which session store/ })).toBeVisible();
    await expect.poll(() => shelfCalls(page)).toContain('mouse-on');
  });

  test('an open card answered elsewhere closes and gives the keyboard back', async ({ page }) => {
    await openShelf(page);
    // SAFETY: installElectronApiMock installs this test-only control on the page before it loads.
    await page.evaluate(() => (window as MockWindow).__paneTestElectronMock.openShelfCard({}));
    await expect(page.getByRole('dialog', { name: /^Which session store/ })).toBeVisible();
    const answered = shelfSnapshot();
    answered.items = answered.items.map((item) => (item.id === 'q-options' ? { ...item, state: 'answered' } : item));
    answered.queue = answered.queue.filter((id) => id !== 'q-options');
    // SAFETY: as above.
    await page.evaluate((next) => (window as MockWindow).__paneTestElectronMock.emitNotifySnapshot(next), answered);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => shelfCalls(page)).toContain('release');
  });

  test('a click on a thumbnail opens its card out of it with its keys; Later puts it back unanswered', async ({ page }) => {
    await openShelf(page);
    await page.getByRole('button', { name: /^What should the 2\.5 release/ }).click();
    await expect(page.getByRole('dialog', { name: /^What should the 2\.5 release/ })).toBeVisible();
    await expect.poll(() => shelfCalls(page)).toContain('focus');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.getByRole('button', { name: /^Which session store/ }).click();
    await expect(page.getByRole('dialog', { name: /^Which session store/ })).toBeVisible();
    await page.keyboard.press('3');
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: ['Stateless JWT'] }, version: 1 }]);
  });

  test('Undo opens the card again with the pick it was sent with', async ({ page }) => {
    await openShelf(page);
    // SAFETY: installElectronApiMock installs this test-only control on the page before it loads.
    await page.evaluate(() => (window as MockWindow).__paneTestElectronMock.openShelfCard({}));
    const card = page.getByRole('dialog', { name: /^Which session store/ });
    await expect(card).toBeVisible();
    await page.keyboard.press('b');
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: ['Keep Redis'] }, version: 1 }]);
    // Main marks it sent, then, after Undo, waiting again: the snapshot comes after the undo is accepted.
    const sent = shelfSnapshot();
    sent.items = sent.items.map((item) => (item.id === 'q-options' ? { ...item, state: 'sent' } : item));
    sent.queue = sent.queue.filter((id) => id !== 'q-options');
    // SAFETY: as above.
    await page.evaluate((next) => (window as MockWindow).__paneTestElectronMock.emitNotifySnapshot(next), sent);
    // The folded card's own Undo, during its hold.
    await page.getByTestId('shelf-card').getByRole('button', { name: 'Undo' }).click();
    await page.waitForTimeout(200);
    // SAFETY: as above.
    await page.evaluate((next) => (window as MockWindow).__paneTestElectronMock.emitNotifySnapshot(next), shelfSnapshot());
    await expect(card).toBeVisible();
    await expect(card.getByRole('radio', { name: 'B: Keep Redis' })).toHaveAttribute('aria-checked', 'true');
  });

  test('Y and Enter approve an approval card', async ({ page }) => {
    await openShelf(page);
    await page.getByRole('button', { name: /^Apply migration 0042/ }).click();
    const card = page.getByRole('dialog', { name: /^Apply migration 0042/ });
    await page.keyboard.press('y');
    await expect(card.getByTestId('shelf-send')).toHaveText(/Approve/);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-approve', answer: { picks: ['Approve'] }, version: 1 }]);
  });
});
