import { expect, test, type Page } from '@playwright/test';
import { expectComposerValue } from './chatComposerBox';
import path from 'node:path';

// A send is called unconfirmed only once it fails to confirm: not while its answer is on the way.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');
const shots = process.env.PANE_VERIFY_DIR;

async function open(page: Page, query: string) {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto(`/chat-tab-composer.html?${query}`);
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toBeVisible();
}
const warning = (page: Page) => page.getByText('Delivery is unconfirmed.');
const shoot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}-${test.info().project.name}.png` }); };

test('a send whose answer is on the way shows no delivery warning', async ({ page }) => {
  await open(page, 'send=slow&width=640');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('hello');
  await input.press('Enter');
  await expect.poll(() => page.evaluate(() => window.qaSent.length)).toBe(1);
  // The message waits in the box, locked, until the host answers.
  await expectComposerValue(input, 'hello');
  await expect(input).not.toBeEditable();
  await shoot(page, 'delivery-01-in-flight');
  await expect(warning(page)).toHaveCount(0);
  await page.evaluate(() => window.qaReleaseSend?.());
  await expectComposerValue(input, '');
  await expect(input).toBeEditable();
  await expect(warning(page)).toHaveCount(0);
  await shoot(page, 'delivery-02-confirmed');
});

test('a send that could not be confirmed says so and offers to check or retry', async ({ page }) => {
  await open(page, 'send=lost&width=640');
  const input = page.getByRole('textbox', { name: 'Message Claude' });
  await input.fill('hello');
  await input.press('Enter');
  await expect(warning(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check delivery' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry same message' })).toBeVisible();
  await expectComposerValue(input, 'hello');
  await shoot(page, 'delivery-03-unconfirmed');
  // Checking again keeps the warning on screen while the check runs.
  await page.getByRole('button', { name: 'Check delivery' }).click();
  await expect(warning(page)).toBeVisible();
});
