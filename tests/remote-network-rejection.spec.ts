import { expect, test } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';

async function rejectUnhandled(page: import('@playwright/test').Page, message: string) {
  await page.evaluate((message) => {
    void Promise.reject(new Error(message));
  }, message);
  // Let the unhandledrejection event fire.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
}

test('losing the remote host after sleep does not raise the crash dialog', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await installElectronApiMock(page);
  await gotoApp(page);
  await expect(page.getByRole('button', { name: 'Collapse sidebar', exact: true })).toBeVisible();

  await rejectUnhandled(page, "Error invoking remote method 'daemon:invoke': Error: connect ENETUNREACH 100.115.240.77:443");
  expect(dialogs).toEqual([]);

  await rejectUnhandled(page, 'Something else broke');
  // A native dialog brings a hidden or background Pane window over other apps; the error shows inside Pane.
  expect(dialogs).toEqual([]);
  await expect(page.getByText('Something else broke')).toBeVisible();
});
