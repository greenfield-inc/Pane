import { expect, test, type Page } from '@playwright/test';
import { gotoApp, installElectronApiMock } from './electronApiMock';

const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Add New Repository' });
const openDialog = (page: Page) => page.getByTestId('new-project').click();
/** Lets a held answer arrive, and React draw whatever it changed. */
const release = (page: Page, name: string) => page.evaluate(async (event) => {
  window.dispatchEvent(new Event(event));
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}, name);

for (const answer of ['a branch', 'an error']) {
  test(`branch detection keeps the answer for the current path when an older path gets ${answer} late`, async ({ page }) => {
    await installElectronApiMock(page);
    await gotoApp(page);
    await page.evaluate((fails) => {
      window.electronAPI.projects.detectBranch = async (path) => {
        if (path !== '/tmp/old') return { success: true, data: 'current-branch' };
        await new Promise<void>(resolve => window.addEventListener('answer-old-path', () => resolve(), { once: true }));
        if (fails) throw new Error('Old path not found');
        return { success: true, data: 'old-branch' };
      };
    }, answer === 'an error');
    await openDialog(page);
    const path = dialogOf(page).getByPlaceholder('/path/to/your/repository');
    await path.fill('/tmp/old');
    await path.fill('/tmp/current');
    await expect(dialogOf(page).getByText('current-branch', { exact: true })).toBeVisible();
    await release(page, 'answer-old-path');
    await expect(dialogOf(page).getByText('current-branch', { exact: true })).toBeVisible();
  });
}

test('a double click on Create adds the project once', async ({ page }) => {
  await installElectronApiMock(page);
  await gotoApp(page);
  await page.evaluate(() => {
    const create = window.electronAPI.projects.create;
    let calls = 0;
    window.electronAPI.projects.create = async (request) => {
      document.body.dataset.createCalls = String(++calls);
      await new Promise<void>(resolve => window.addEventListener('finish-create', () => resolve(), { once: true }));
      return create(request);
    };
  });
  await openDialog(page);
  await dialogOf(page).getByPlaceholder('Enter project name').fill('Twice clicked');
  await dialogOf(page).getByPlaceholder('/path/to/your/repository').fill('/tmp/twice');
  await dialogOf(page).getByRole('button', { name: 'Create', exact: true }).dblclick();
  await expect(page.locator('body')).toHaveAttribute('data-create-calls', '1');
  await expect(dialogOf(page).getByRole('button', { name: 'Creating...' })).toBeDisabled();
  await release(page, 'finish-create');
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(page.getByTestId('sidebar').getByText('Twice clicked')).toHaveCount(1);
});

test('a project that finishes adding after its dialog closed leaves the next dialog open', async ({ page }) => {
  await installElectronApiMock(page);
  await gotoApp(page);
  await page.evaluate(() => {
    const create = window.electronAPI.projects.create;
    window.electronAPI.projects.create = async (request) => {
      await new Promise<void>(resolve => window.addEventListener('finish-create', () => resolve(), { once: true }));
      return create(request);
    };
  });
  await openDialog(page);
  await dialogOf(page).getByPlaceholder('Enter project name').fill('First repository');
  await dialogOf(page).getByPlaceholder('/path/to/your/repository').fill('/tmp/first');
  await dialogOf(page).getByRole('button', { name: 'Create', exact: true }).click();
  await dialogOf(page).getByRole('button', { name: 'Cancel', exact: true }).click();

  await openDialog(page);
  await dialogOf(page).getByPlaceholder('Enter project name').fill('Second repository');
  await release(page, 'finish-create');
  await expect(page.getByTestId('sidebar').getByText('First repository')).toBeVisible();
  await expect(dialogOf(page).getByPlaceholder('Enter project name')).toHaveValue('Second repository');
});
