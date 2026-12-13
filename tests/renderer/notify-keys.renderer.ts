import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window { notifyKeysTest: { commands: () => Array<{ type: string; id?: string; answer?: { answer?: string; choice?: string; text?: string } }> } }
}

const commands = (page: Page) => page.evaluate(() => window.notifyKeysTest.commands().filter((command) => command.type === 'answer'));
const highlighted = (page: Page) => page.locator('[data-highlighted="true"]');

test.describe('the strip card (T-113)', () => {
  test('J/K move the highlight from the recommended choice, stop at the ends, and Enter picks it, then sends it', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=strip');
    const card = page.getByTestId('notify-card');
    // The card's keys work while the pointer is on it.
    await card.hover();
    await expect(highlighted(page)).toContainText('Redis');
    await expect(page.getByTestId('notify-choice-keys')).toContainText(/J\s*K move · ↩ picks, then sends · 2 is recommended/);
    await page.keyboard.press('j');
    await expect(highlighted(page)).toContainText('In memory');
    await page.keyboard.press('j');
    await expect(highlighted(page)).toContainText('In memory');
    for (let at = 0; at < 3; at += 1) await page.keyboard.press('k');
    await expect(highlighted(page)).toContainText('Postgres table');
    await expect(highlighted(page)).toHaveAttribute('aria-current', 'true');
    await page.keyboard.press('Enter');
    await expect(page.locator('[aria-pressed="true"]')).toContainText('Postgres table');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    expect(JSON.stringify((await commands(page))[0])).toContain('Postgres table');
  });

  test('with details shown, J/K and Enter work the same, and the note field keeps its keys', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=strip&details');
    await page.getByTestId('notify-card').hover();
    await expect(highlighted(page)).toContainText('Redis');
    await page.keyboard.press('k');
    await expect(highlighted(page)).toContainText('Postgres table');
    // Nothing is picked by J/K (D-385).
    await expect(page.locator('[aria-pressed="true"]')).toHaveCount(0);
    const note = page.getByPlaceholder('Reply, or ask about it');
    await note.click();
    await page.keyboard.type('jk');
    await expect(note).toHaveValue('jk');
    await expect(highlighted(page)).toContainText('Postgres table');
  });

  // Review follow-up: a note goes with the person's own pick, not where J/K left the highlight.
  test('with a pick and a note, Enter never sends a highlight J/K moved to: it picks it first', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=strip&details');
    const card = page.getByTestId('notify-card');
    await card.hover();
    await expect(highlighted(page)).toContainText('Redis');
    await page.keyboard.press('1');
    await expect(page.locator('[aria-pressed="true"]')).toContainText('Postgres table');
    await page.keyboard.press('j');
    await expect(highlighted(page)).not.toContainText('Postgres table');
    await page.getByPlaceholder('Reply, or ask about it').fill('after the migration');
    await page.mouse.click(1, 1);
    await card.hover();
    await page.keyboard.press('Enter');
    await expect(page.locator('[aria-pressed="true"]')).toContainText('Redis');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    const sent = JSON.stringify((await commands(page))[0]);
    expect(sent).toContain('Redis');
    expect(sent).toContain('after the migration');
  });

  test('⇧↩ picks the recommended choice, not the highlight, and sends nothing until Enter', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=strip');
    await page.getByTestId('notify-card').hover();
    await page.keyboard.press('j');
    await expect(highlighted(page)).toContainText('In memory');
    await page.keyboard.press('Shift+Enter');
    await expect(page.locator('[aria-pressed="true"]')).toContainText('Redis');
    await page.keyboard.press('Shift+Enter');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    expect(JSON.stringify((await commands(page))[0])).toContain('Redis');
  });

  test('⌘ or Ctrl with J/K does nothing of theirs', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=strip');
    await page.getByTestId('notify-card').hover();
    await page.keyboard.press('Control+j');
    await page.keyboard.press('Meta+j');
    await expect(highlighted(page)).toContainText('Redis');
  });
});

test.describe('Answer all (T-113)', () => {
  test('J/K move the highlight, stop at the ends, and Enter picks it, then sends it', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=round');
    const round = page.getByTestId('notify-round');
    await expect(round.locator('[data-highlighted="true"]')).toContainText('Redis');
    await expect(round.getByRole('option', { selected: true })).toHaveCount(0);
    await expect(page.getByTestId('notify-round-jk')).toBeVisible();
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    await expect(round.locator('[data-highlighted="true"]')).toContainText('In memory');
    await page.keyboard.press('k');
    await page.keyboard.press('k');
    await page.keyboard.press('k');
    await expect(round.locator('[data-highlighted="true"]')).toContainText('Postgres table');
    await page.keyboard.press('Enter');
    await expect(round.getByRole('option', { selected: true })).toContainText('Postgres table');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    expect(JSON.stringify((await commands(page))[0])).toContain('Postgres table');
  });

  test('Enter with no J/K picks the recommended choice, and the next Enter sends it', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=round');
    await expect(page.getByTestId('notify-round')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option', { selected: true })).toContainText('Redis');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    expect(JSON.stringify((await commands(page))[0])).toContain('Redis');
  });

  test('⇧↩ picks the recommended choice, not the highlight, and sends nothing until Enter', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=round');
    await expect(page.getByTestId('notify-round')).toBeVisible();
    await page.keyboard.press('j');
    await page.keyboard.press('Shift+Enter');
    await expect(page.getByRole('option', { selected: true })).toContainText('Redis');
    await page.keyboard.press('Shift+Enter');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    expect(JSON.stringify((await commands(page))[0])).toContain('Redis');
  });

  test('J/K typed in the note are the note\'s', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=round');
    await expect(page.getByTestId('notify-round')).toBeVisible();
    await page.keyboard.press('Tab');
    const note = page.getByLabel('Note');
    await expect(note).toBeFocused();
    await page.keyboard.type('jk');
    await expect(note).toHaveValue('jk');
    await expect(page.getByTestId('notify-round').locator('[data-highlighted="true"]')).toContainText('Redis');
  });

  // Review F-1: a held Enter acts once, and Enter in an empty note sends no default.
  test('a held Enter picks and never sends, and Enter in an empty note sends nothing', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=round');
    await expect(page.getByTestId('notify-round')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Note')).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Note')).toHaveCount(0);
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.waitForTimeout(200);
    await expect(page.getByRole('option', { selected: true })).toContainText('Redis');
    expect(await commands(page)).toEqual([]);
  });

  // Review F-1 follow-up: Enter on a focused control is that control's, never an answer.
  test('Enter on the focused Close button closes, and sends no choice', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=round');
    const round = page.getByTestId('notify-round');
    await expect(round.locator('[data-highlighted="true"]')).toContainText('Redis');
    await round.getByRole('button', { name: 'Close', exact: true }).first().focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    expect(await commands(page)).toEqual([]);
  });

  // Review F-2: J/K move a highlight, not a pick, so a note typed after them goes as a reply alone.
  test('a note typed after J/K goes as a reply on its own, with no choice', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=round');
    const round = page.getByTestId('notify-round');
    await expect(round.locator('[data-highlighted="true"]')).toContainText('Redis');
    await page.keyboard.press('j');
    await expect(round.locator('[data-highlighted="true"]')).toContainText('In memory');
    await expect(round.getByRole('option', { selected: true })).toHaveCount(0);
    await page.keyboard.press('Tab');
    await page.keyboard.type('why not Postgres?');
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    const sent = JSON.stringify((await commands(page))[0]);
    expect(sent).toContain('why not Postgres?');
    expect(sent).not.toContain('In memory');
  });
});

for (const surface of ['strip', 'round']) {
  test(`a card with several questions shows on the ${surface} what ⇧↩ picked, and only Enter sends it`, async ({ page }) => {
    await page.goto(`/renderer-tests/notify-keys.html?surface=${surface}&several`);
    const picks = page.getByTestId('notify-question-picks');
    await expect(picks).toContainText('Redis is recommended');
    if (surface === 'strip') await page.getByTestId('notify-card').hover();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+Enter');
    await expect(picks.getByText('Redis', { exact: true })).toBeVisible();
    await expect(picks.getByText('After a day', { exact: true })).toBeVisible();
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    expect(JSON.stringify((await commands(page))[0])).toContain('["Redis","After a day"]');
  });
}
