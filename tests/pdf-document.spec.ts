import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// A PDF linked from an approval or attached to a to-do draws in Pane's own viewer (pdf.js) on the
// screens that get its bytes, and any other file that isn't text is a card: never bytes as text.
const fixture = path.resolve('tests/fixtures/pdf-document.tsx');
// PANE_QA_SHOTS=<folder> also saves a screenshot of each view there.
const shots = process.env.PANE_QA_SHOTS;
const SIZES = [
  { name: '360', viewport: { width: 360, height: 780 } },
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
];

async function open(page: Page, query: string) {
  await page.route('**/pdf-document.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto(`/pdf-document.html?${query}`);
}

async function shoot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

/** Whether the page's canvas holds ink: some pixel that isn't white paper. */
const hasInk = (page: Page, index: number) => page.getByTestId('pdf-doc-page').nth(index).locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
  const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data ?? new Uint8ClampedArray();
  for (let index = 0; index < pixels.length; index += 4) if (pixels[index] < 200 && pixels[index + 3] > 0) return true;
  return false;
});

for (const size of SIZES) {
  test.describe(`at ${size.name}`, () => {
    test.use({ viewport: size.viewport });

    for (const theme of ['light', 'dark']) {
      test(`a PDF draws both pages from its bytes, ${theme}`, async ({ page }) => {
        // The first PDF makes Vite prepare pdf.js, which can reload the page once.
        test.slow();
        await open(page, `view=pdf&share=1&theme=${theme}`);
        const viewer = page.getByTestId('pdf-doc');
        await expect(viewer).toBeVisible({ timeout: 30_000 });
        await expect(viewer.getByTestId('pdf-doc-pages')).toHaveText('Page 1 of 2');
        const pages = viewer.getByTestId('pdf-doc-page');
        await expect(pages).toHaveCount(2);
        await expect(pages.nth(0)).toHaveAttribute('data-drawn', 'true');
        await expect(pages.nth(1)).toHaveAttribute('data-drawn', 'true');
        for (const index of [0, 1]) {
          const canvas = await pages.nth(index).locator('canvas').evaluate((element: HTMLCanvasElement) => ({ width: element.width, height: element.height, shown: element.getBoundingClientRect().width }));
          expect(canvas.width).toBeGreaterThan(0);
          expect(canvas.height).toBeGreaterThan(0);
          // Crisp: at least a canvas pixel per screen pixel, and no wider than the screen at "fit".
          expect(canvas.width).toBeGreaterThanOrEqual(Math.floor(canvas.shown));
          expect(canvas.shown).toBeLessThanOrEqual(size.viewport.width);
          expect(await hasInk(page, index)).toBe(true);
        }
        // Nothing sticks out sideways at "fit".
        expect(await page.getByTestId('pdf-doc-pages-scroll').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        await shoot(page, `web-pdf-${size.name}${theme === 'dark' ? '-dark' : ''}`);
      });
    }

    test('zoom redraws wider and scrolls sideways; fit comes back; the page number follows the scroll', async ({ page }) => {
      test.slow();
      await open(page, 'view=pdf');
      const viewer = page.getByTestId('pdf-doc');
      await expect(viewer).toBeVisible({ timeout: 30_000 });
      const first = viewer.getByTestId('pdf-doc-page').first();
      await expect(first).toHaveAttribute('data-drawn', 'true');
      const fit = (await first.boundingBox())?.width ?? 0;
      await expect(viewer.getByRole('button', { name: 'Fit to width' })).toBeDisabled();
      await viewer.getByRole('button', { name: 'Zoom in' }).click();
      await viewer.getByTestId('pdf-doc-zoom-in').click();
      await expect(first).toHaveAttribute('data-drawn', 'true');
      await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeGreaterThan(fit * 1.4);
      const scroll = page.getByTestId('pdf-doc-pages-scroll');
      expect(await scroll.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
      expect(await first.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBeGreaterThan(fit * 1.4);
      await viewer.getByTestId('pdf-doc-zoom-out').click();
      await viewer.getByTestId('pdf-doc-fit').click();
      await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeCloseTo(fit, 0);
      await scroll.evaluate((element) => element.scrollTo(0, element.scrollHeight));
      await expect(viewer.getByTestId('pdf-doc-pages')).toHaveText('Page 2 of 2');
      // No Share where the browser has no share sheet for files; Download saves the PDF under its own name.
      await expect(viewer.getByTestId('pdf-doc-share')).toHaveCount(0);
      await viewer.getByRole('button', { name: 'Download q3-report.pdf' }).click();
      await expect.poll(() => page.evaluate(() => window.qaDownloads)).toEqual(['q3-report.pdf']);
    });

    test('a PDF pdf.js cannot read is a file card that still downloads, never text', async ({ page }) => {
      test.slow();
      await open(page, 'view=bad');
      const card = page.getByTestId('file-card');
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card.getByTestId('file-card-line')).toHaveText("Pane couldn't read q3-report.pdf. It may be damaged or locked with a password. Download it to open it in another app.");
      await expect(page.getByText('%PDF')).toHaveCount(0);
      await card.getByTestId('file-card-download').click();
      await expect.poll(() => page.evaluate(() => window.qaDownloads)).toEqual(['q3-report.pdf']);
    });

    for (const theme of ['light', 'dark']) {
      test(`file cards: type and size, Download and Share, and one line when a file can't come, ${theme}`, async ({ page }) => {
        await open(page, `view=cards&share=1&theme=${theme}`);
        const cards = page.getByTestId('file-card');
        await expect(cards).toHaveCount(4);
        await expect(cards.nth(0).getByTestId('file-card-details')).toHaveText('Zip archive · 3 MB');
        // Over 8 MiB: nothing to tap, and where to open it.
        await expect(cards.nth(1).getByTestId('file-card-line')).toHaveText('report.zip is 14 MB, more than Pane sends to another screen (8 MB). Open it on Parsas-MacBook-Pro.');
        await expect(cards.nth(1).getByRole('button')).toHaveCount(0);
        await expect(cards.nth(3).getByTestId('file-card-open')).toHaveText('Open with the system app');
        for (const button of await page.getByRole('button').all()) expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
        // No card is wider than the screen.
        for (const card of await cards.all()) expect(((await card.boundingBox())?.x ?? 0) + ((await card.boundingBox())?.width ?? 0)).toBeLessThanOrEqual(size.viewport.width);

        await cards.nth(0).getByTestId('file-card-download').click();
        await expect.poll(() => page.evaluate(() => window.qaDownloads)).toEqual(['build-2026-12-05.zip']);
        await cards.nth(0).getByTestId('file-card-share').click();
        await expect.poll(() => page.evaluate(() => window.qaShares)).toEqual(['build-2026-12-05.zip application/zip 4']);
        // A read that fails is one line on the card.
        await cards.nth(2).getByTestId('file-card-download').click();
        await expect(cards.nth(2).getByTestId('file-card-line')).toHaveText("Couldn't read budget.xlsx from Parsas-MacBook-Pro. Check the connection, then try again.");
        await shoot(page, `web-file-card-${size.name}${theme === 'dark' ? '-dark' : ''}`);
      });
    }
  });
}
