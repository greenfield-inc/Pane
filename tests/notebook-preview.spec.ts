import { expect, test } from '@playwright/test';
import { bundleFixture } from './fixtures/bundle';

/** A notebook's outputs are drawn in Pane's own page, whose window reaches every Pane command. */

let fixture: string;
test.beforeAll(async () => { fixture = await bundleFixture('notebook-preview'); });
test.beforeEach(async ({ page }) => {
  await page.setContent('<button id="pane">Pane</button><div id="root"></div>');
  await page.addStyleTag({ path: 'frontend/src/styles/notebook-preview.css' });
  await page.addScriptTag({ content: fixture });
});

test('an HTML output holds nothing that takes the window elsewhere or restyles Pane, and keeps its table', async ({ page }) => {
  await page.evaluate(() => window.drawOutput({
    'text/html': `<style>#pane { display: none }</style>
      <form action="https://docs.example/"><input name="q"><button>Run</button></form>
      <img usemap="#m"><map name="m"><area href="https://docs.example/" shape="default"></map>
      <table><tbody><tr><td>42</td></tr></tbody></table>`,
  }));
  const output = page.locator('.nb-output-html');
  await expect(output.locator('td')).toHaveText('42');
  await expect(output.locator('form, area, style')).toHaveCount(0);
  await expect(page.locator('#pane')).toBeVisible();
});

test('an SVG output keeps its inline colors and loses its stylesheet', async ({ page }) => {
  await page.evaluate(() => window.drawOutput({
    'image/svg+xml': '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><style>#pane { display: none }</style><path style="fill: rgb(31, 119, 180)" d="M0 0h20v20z"/></svg>',
  }));
  const output = page.locator('.nb-output-image');
  await expect(output.locator('path')).toHaveCSS('fill', 'rgb(31, 119, 180)');
  await expect(output.locator('style')).toHaveCount(0);
  await expect(page.locator('#pane')).toBeVisible();
});

test('an output that covers the window stays inside its cell', async ({ page }) => {
  await page.evaluate(() => window.drawOutput({ 'text/html': '<div style="position: fixed; inset: 0; z-index: 9999">Sign in to Pane</div><p>below</p>' }));
  await expect(page.locator('.nb-output-html p')).toBeVisible();
  await page.locator('#pane').click({ timeout: 2_000 });
});
