import { expect, test } from '@playwright/test';
import type { BrowserInput } from '../../shared/types/browserStream';

declare global {
  interface Window { pairedInput: BrowserInput[] }
}

test('an agent-opened tab shows the host before a browser call and takes input at the new size', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 800 });
  await page.goto('/renderer-tests/paired-browser.html');
  await expect(page.getByText('Live from studio-mac')).toBeVisible();
  await expect(page.locator('webview')).toHaveCount(0);
  await page.getByRole('button', { name: 'Take over' }).click();
  await expect(page.getByText("You're driving")).toBeVisible();
  const canvas = page.locator('canvas');
  const room = await page.getByTestId('browser-stream').boundingBox();
  expect(room?.width).toBe(640);
  await expect.poll(() => canvas.boundingBox()).toEqual(room);
  expect(await page.evaluate(() => window.pairedInput)).toEqual([]);
  await canvas.click();
  await page.keyboard.type('a');
  await expect.poll(() => page.evaluate(() => window.pairedInput)).toMatchObject([
    { kind: 'mouse', action: 'down', x: 320 },
    { kind: 'mouse', action: 'up', x: 320 },
    { kind: 'key', key: 'a' },
  ]);
  await page.getByRole('button', { name: 'Back to my copy' }).click();
  await expect(page.getByText(/Sign-ins here stay.*studio-mac/)).toBeVisible();
  await page.getByRole('button', { name: 'View live' }).click();
  await expect(page.getByText('Live from studio-mac')).toBeVisible();
});

test('a host without streaming names the computer that needs the sign-in', async ({ page }) => {
  await page.goto('/renderer-tests/paired-browser.html?older');
  await expect(page.getByRole('status').filter({ hasText: /older Pane.*Sign in on studio-mac/ })).toBeVisible();
  await expect(page.locator('webview')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Take over' })).toHaveCount(0);
});

test('a failed host lookup leaves the sign-in URL unopened', async ({ page }) => {
  await page.goto('/renderer-tests/paired-browser.html?unknown');
  await expect(page.getByText(/Reconnect to open it/)).toBeVisible();
  await expect(page.locator('webview')).toHaveCount(0);
});

test('a wrapped passkey notice leaves takeover reachable in a narrow split', async ({ page }) => {
  await page.setViewportSize({ width: 240, height: 730 });
  await page.goto('/renderer-tests/paired-browser.html?passkey');
  await expect(page.getByText(/asked for a passkey/)).toBeVisible();
  await page.getByRole('button', { name: 'Take over' }).click();
  await expect(page.getByRole('button', { name: 'Hand to agent' })).toBeInViewport({ ratio: 1 });
});
