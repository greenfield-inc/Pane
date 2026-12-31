import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window { notifyKeysTest: { commands: () => Array<{ type: string; id?: string; answer?: { answer?: string; choice?: string; text?: string } }> } }
}

// D-653: 1–9 pick and ⌘↩ (Ctrl+↩) sends. No J/K highlight, no ⇧↩ recommended pick, no two-step Enter.
const commands = (page: Page) => page.evaluate(() => window.notifyKeysTest.commands().filter((command) => command.type === 'answer'));

test.describe('the strip card', () => {
  test('1–9 pick, ⌘↩ sends, and the hint says so', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=strip');
    // The card's keys work while the pointer is on it.
    await page.getByTestId('notify-card').hover();
    await expect(page.getByTestId('notify-choice-keys')).toContainText(/1\s*–\s*9 picks · .+ sends · 2 is recommended/);
    await expect(page.locator('[data-highlighted]')).toHaveCount(0);
    await page.keyboard.press('1');
    await expect(page.locator('[aria-pressed="true"]')).toContainText('Postgres table');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    expect(JSON.stringify((await commands(page))[0])).toContain('Postgres table');
  });

  test('J, K, ⇧↩ and ↩ pick nothing and send nothing', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=strip');
    await page.getByTestId('notify-card').hover();
    for (const key of ['j', 'k', 'Shift+Enter', 'Enter']) await page.keyboard.press(key);
    await expect(page.locator('[aria-pressed="true"]')).toHaveCount(0);
    await page.waitForTimeout(200);
    expect(await commands(page)).toEqual([]);
  });

  test('with details shown, a pick and a note go together on ⌘↩, and the note keeps its keys', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=strip&details');
    const card = page.getByTestId('notify-card');
    await card.hover();
    await page.keyboard.press('2');
    const note = page.getByPlaceholder('Reply, or ask about it');
    await note.click();
    await page.keyboard.type('jk 1');
    await expect(note).toHaveValue('jk 1');
    await expect(page.locator('[aria-pressed="true"]')).toContainText('Redis');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    const sent = JSON.stringify((await commands(page))[0]);
    expect(sent).toContain('Redis');
    expect(sent).toContain('jk 1');
  });
});

for (const surface of ['strip&details', 'round']) {
  test(`a merge picked with a question is submitted for an answer first, not sent as a yes (${surface})`, async ({ page }) => {
    await page.goto(`/renderer-tests/notify-keys.html?comments&surface=${surface}`);
    await page.getByTestId(surface === 'round' ? 'notify-round' : 'notify-card').hover();
    await page.keyboard.press('1');
    if (surface === 'round') await page.getByRole('button', { name: /Note/ }).click();
    const note = page.getByRole('textbox');
    await note.click();
    await page.keyboard.type('Is CI green?');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => page.evaluate(() => window.notifyKeysTest.commands())).toEqual([{ type: 'comment', id: 'q21', text: 'Is CI green?', picks: ['Merge'], submit: true, version: 1 }]);
    await expect(note).toHaveValue('');
    // The card on screen is still the one before the words, with its pick.
    await page.keyboard.press('ControlOrMeta+Enter');
    expect(await page.evaluate(() => window.notifyKeysTest.commands())).toHaveLength(1);
  });
}

test.describe('Answer all', () => {
  test('opens with nothing picked and no highlight; ↓ or a digit picks, ⌘↩ sends', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=round');
    const round = page.getByTestId('notify-round');
    await expect(round.getByRole('option', { selected: true })).toHaveCount(0);
    await expect(round.locator('[data-highlighted]')).toHaveCount(0);
    await expect(page.getByTestId('notify-round-jk')).toHaveCount(0);
    for (const key of ['j', 'k', 'Shift+Enter', 'Enter']) await page.keyboard.press(key);
    await expect(round.getByRole('option', { selected: true })).toHaveCount(0);
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('1');
    await expect(round.getByRole('option', { selected: true })).toContainText('Postgres table');
    await page.keyboard.press('ArrowDown');
    await expect(round.getByRole('option', { selected: true })).toContainText('Redis');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    expect(JSON.stringify((await commands(page))[0])).toContain('Redis');
  });

  test('a note goes as a reply on its own, with no choice', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=round');
    await expect(page.getByTestId('notify-round')).toBeVisible();
    await page.keyboard.press('Tab');
    const note = page.getByLabel('Note');
    await expect(note).toBeFocused();
    await page.keyboard.type('why not Postgres?');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    const sent = JSON.stringify((await commands(page))[0]);
    expect(sent).toContain('why not Postgres?');
    expect(sent).not.toContain('Redis');
  });

  test('Enter on the focused Close button closes, and sends no choice', async ({ page }) => {
    await page.goto('/renderer-tests/notify-keys.html?surface=round');
    const round = page.getByTestId('notify-round');
    await round.getByRole('button', { name: 'Close', exact: true }).first().focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    expect(await commands(page)).toEqual([]);
  });
});

for (const surface of ['strip', 'round']) {
  test(`a card with several questions on the ${surface} names the recommended options and picks none of them`, async ({ page }) => {
    await page.goto(`/renderer-tests/notify-keys.html?surface=${surface}&several`);
    const picks = page.getByTestId('notify-question-picks');
    await expect(picks).toContainText('Redis is recommended');
    await expect(picks).not.toContainText('⇧');
    if (surface === 'strip') await page.getByTestId('notify-card').hover();
    for (const key of ['Shift+Enter', 'Enter']) await page.keyboard.press(key);
    await page.waitForTimeout(200);
    expect(await commands(page)).toEqual([]);
  });
}
