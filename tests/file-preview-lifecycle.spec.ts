import { expect, test } from '@playwright/test';
import path from 'node:path';
import { bundleFixture } from './fixtures/bundle';

let fixture: string;
test.beforeAll(async () => {
  fixture = await bundleFixture('file-preview-lifecycle');
});
test.beforeEach(async ({ page }) => {
  await page.route('https://preview.test/**', route => route.fulfill({ status: 200, body: '', contentType: 'video/mp4' }));
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: fixture });
  await expect(page.getByLabel('Pending grants')).toHaveText('1');
});

test('releases a late capability when the preview unmounts before IPC resolves', async ({ page }) => {
  await page.getByRole('button', { name: 'Unmount preview' }).click();
  await page.getByRole('button', { name: 'Resolve grant' }).click();
  await expect(page.getByLabel('Released grants')).toHaveText('["https://preview.test/grant-1"]');
  await expect(page.locator('video')).toHaveCount(0);
});

test('keeps a remounted preview independent from its predecessors pending grant', async ({ page }) => {
  await page.getByRole('button', { name: 'Unmount preview' }).click();
  await page.getByRole('button', { name: 'Mount preview', exact: true }).click();
  await expect(page.getByLabel('Pending grants')).toHaveText('2');
  await page.getByRole('button', { name: 'Resolve grant' }).click();
  await expect(page.getByLabel('Released grants')).toHaveText('["https://preview.test/grant-1"]');
  await expect(page.getByText('Loading media…')).toBeVisible();
  await page.getByRole('button', { name: 'Resolve grant' }).click();
  await expect(page.getByLabel('Pending grants')).toHaveText('0');
  await expect(page.getByText('Loading media…')).toHaveCount(0);
  await page.getByRole('button', { name: 'Unmount preview' }).click();
  await expect(page.getByLabel('Released grants')).toHaveText('["https://preview.test/grant-1","https://preview.test/grant-2"]');
});

test('an open preview follows its file as it is rewritten, and keeps the last text while a read fails', async ({ page }) => {
  let answer = { status: 200, body: 'item,price\nmug,12' };
  let reads = 0;
  await page.route('https://preview.test/**', route => { reads += 1; return route.fulfill({ ...answer, contentType: 'text/csv', headers: { 'Access-Control-Allow-Origin': '*' } }); });
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: await bundleFixture('document-preview') });
  const cells = page.getByRole('cell');
  await expect(cells).toHaveText(['mug', '12']);
  const rewrite = () => page.evaluate(() => window.dispatchEvent(new Event('file-changed')));

  answer = { status: 404, body: '' };
  await rewrite();
  await expect.poll(() => reads).toBe(2);
  await expect(cells).toHaveText(['mug', '12']);

  answer = { status: 200, body: 'item,price\nmug,14' };
  await rewrite();
  await expect(cells).toHaveText(['mug', '14']);
});

test('a preview stays where it was read to after a look at another tab', async ({ page }) => {
  const rows = Array.from({ length: 200 }, (_, row) => `item ${row},${row}`);
  await page.route('https://preview.test/**', route => route.fulfill({ status: 200, body: `item,price\n${rows.join('\n')}`, contentType: 'text/csv', headers: { 'Access-Control-Allow-Origin': '*' } }));
  // Through Vite, with the app's stylesheet: without it nothing in the preview scrolls.
  const preview = path.resolve('tests/fixtures/document-preview.tsx');
  await page.route('**/document-preview.html', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module">import "/src/index.css";</script><script type="module" src="/@fs/${preview}"></script></body></html>` }));
  await page.goto('/document-preview.html');
  const row = page.getByRole('cell', { name: 'item 120', exact: true });
  await row.scrollIntoViewIfNeeded();
  await expect(page.getByRole('cell', { name: 'item 0', exact: true })).not.toBeInViewport();
  await page.getByRole('button', { name: 'Another tab' }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to the preview' }).click();
  await expect(row).toBeInViewport();
});
