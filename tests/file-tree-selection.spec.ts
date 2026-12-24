import { expect, test, type Page } from '@playwright/test';
import { bundleFixture } from './fixtures/bundle';

let fixture: string;
test.beforeAll(async () => {
  fixture = await bundleFixture('file-tree-selection');
});

const row = (page: Page, name: string) => page.getByRole('treeitem', { name, exact: true });
const selectedRows = (page: Page) => page.locator('[role=treeitem][aria-selected=true]');
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

test.beforeEach(async ({ page }) => {
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: fixture });
  await expect(row(page, 'CLAUDE.md')).toBeVisible();
});

test('a plain click on a folder or file replaces the selection', async ({ page }) => {
  await row(page, 'AGENTS.md').click();
  await expect(selectedRows(page)).toHaveText(['AGENTS.md']);
  await row(page, 'plans').click();
  await expect(selectedRows(page)).toHaveText(['plans']);
  await row(page, 'CLAUDE.md').click();
  await expect(selectedRows(page)).toHaveText(['CLAUDE.md']);
});

test('opening an HTML file outside the editor leaves only that row selected', async ({ page }) => {
  await row(page, 'AGENTS.md').click();
  await row(page, 'plans').click();
  await row(page, 'cows.html').click();
  await expect(page.getByLabel('Active editor path')).toHaveText('AGENTS.md');
  await expect(selectedRows(page)).toHaveText(['cows.html']);
});

test('cmd/ctrl-click toggles a row into the selection without opening it', async ({ page }) => {
  await row(page, 'AGENTS.md').click();
  await row(page, 'CLAUDE.md').click({ modifiers: [modifier] });
  await expect(selectedRows(page)).toHaveText(['AGENTS.md', 'CLAUDE.md']);
  await expect(page.getByLabel('Opened')).toHaveText('AGENTS.md');
  await row(page, 'CLAUDE.md').click({ modifiers: [modifier] });
  await expect(selectedRows(page)).toHaveText(['AGENTS.md']);
});

test('shift-click selects a range from the last plain click without opening files', async ({ page }) => {
  await row(page, 'plans').click();
  await expect(row(page, 'cows.html')).toBeVisible();
  await row(page, 'AGENTS.md').click({ modifiers: ['Shift'] });
  await expect(selectedRows(page)).toHaveText(['plans', 'cows.html', 'AGENTS.md']);
  await row(page, 'cows.html').click({ modifiers: ['Shift'] });
  await expect(selectedRows(page)).toHaveText(['plans', 'cows.html']);
  await expect(page.getByLabel('Opened')).toHaveText('');
});

test('right-click selects only an unselected row and keeps a selection it is part of', async ({ page }) => {
  const confirms: string[] = [];
  page.on('dialog', dialog => { confirms.push(dialog.message()); void dialog.dismiss(); });

  await row(page, 'AGENTS.md').click();
  await row(page, 'CLAUDE.md').click({ button: 'right' });
  await expect(selectedRows(page)).toHaveText(['CLAUDE.md']);
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await expect.poll(() => confirms).toEqual(['Move file "CLAUDE.md" to trash?']);

  await row(page, 'AGENTS.md').click();
  await row(page, 'CLAUDE.md').click({ modifiers: [modifier] });
  await row(page, 'AGENTS.md').click({ button: 'right' });
  await expect(selectedRows(page)).toHaveText(['AGENTS.md', 'CLAUDE.md']);
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await expect.poll(() => confirms).toEqual(['Move file "CLAUDE.md" to trash?', 'Move 2 items to trash?']);
});

test('search finds files in folders never opened, by letters in order, with their folder', async ({ page }, testInfo) => {
  await expect(row(page, 'cows.html')).toHaveCount(0);
  await page.getByTitle(/^Search files/).click();
  await page.getByPlaceholder('Search files...').fill('plan cws');
  const result = page.getByTitle('plans/cows.html');
  await expect(result).toBeVisible();
  await expect(result).toHaveText('cows.htmlplans');
  await page.screenshot({ path: testInfo.outputPath('file-search-nested.png') });
  await result.click();
  await expect(page.getByLabel('Opened')).toHaveText('plans/cows.html');
});

test('search still finds a gitignored file in a folder the tree has read', async ({ page }) => {
  await page.getByTitle(/^Search files/).click();
  await page.getByPlaceholder('Search files...').fill('env');
  await page.getByTitle('.env', { exact: true }).click();
  await expect(page.getByLabel('Opened')).toHaveText('.env');
});

test('a file moved to the trash leaves the search results', async ({ page }) => {
  page.on('dialog', dialog => { void dialog.accept(); });
  await page.getByTitle(/^Search files/).click();
  await page.getByPlaceholder('Search files...').fill('claude');
  await page.getByTitle('CLAUDE.md', { exact: true }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await expect(page.getByText('No matching files')).toBeVisible();
});

test('on Windows, a file moved to the trash leaves the results though the tree read its folder', async ({ page }) => {
  await page.evaluate(() => { Object.defineProperty(navigator, 'platform', { get: () => 'Win32' }); });
  page.on('dialog', dialog => { void dialog.accept(); });
  await row(page, 'api').click();
  await row(page, 'deep').click();
  await expect(row(page, 'notes.txt')).toBeVisible();
  await page.getByTitle(/^Search files/).click();
  await page.getByPlaceholder('Search files...').fill('notes');
  await page.getByTitle('api/deep/notes.txt').click({ button: 'right' });
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await expect(page.getByText('No matching files')).toBeVisible();
});

test('search results follow the tree when it is refreshed', async ({ page }) => {
  await page.getByTitle(/^Search files/).click();
  await page.getByPlaceholder('Search files...').fill('env');
  await expect(page.getByTitle('.env', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'An agent writes .env.local' }).click();
  await page.getByTitle('Refresh all').click();
  await expect(page.getByTitle('.env.local', { exact: true })).toBeVisible();
});
