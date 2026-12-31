import { expect, test, type Page } from '@playwright/test';
import { buildSync } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guestColorSchemeScript } from '../frontend/src/components/documents/guestColorScheme';
import { pageInTheme } from '../main/src/services/pageAssets/theme';

/**
 * Dark scroll bars, checkboxes and fields for a local page with dark rules and no `color-scheme`, in
 * plain Chromium: the browser tabs' own preload with Electron stubbed, and the script an approval's
 * page gets. dark-local-pages.spec.ts checks both in the app.
 */

const PRELOAD = buildSync({ entryPoints: [path.resolve('main/src/browserPagePreload.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false }).outputFiles[0].text;
const ELECTRON = '() => ({ contextBridge: { executeInMainWorld() {} }, ipcRenderer: { invoke: async () => false, send() {} }, webFrame: {} })';

const DARK = '@media (prefers-color-scheme: dark){body{background:#111;color:#eee}}';
const folder = mkdtempSync(path.join(tmpdir(), 'pane-local-page-'));

/** Shows `head` as a local page and answers how to read the scheme the browser's own parts use. */
async function show(page: Page, head: string): Promise<() => Promise<string>> {
  const file = path.join(folder, `${test.info().testId}.html`);
  // The script reads it before the page has painted.
  writeFileSync(file, `<!doctype html><html><head>${head}</head><body><p id="part" style="color:CanvasText">Plan</p><script>window.first = getComputedStyle(part).color</script></body></html>`);
  await page.goto(pathToFileURL(file).href);
  return () => page.evaluate(() => (getComputedStyle(document.getElementById('part')!).color === 'rgb(255, 255, 255)' ? 'dark' : 'light'));
}

const KEPT = [
  ['its own CSS', `<style>:root{color-scheme:light}${DARK}</style>`, 'light'],
  ['its own CSS on the body', `<style>body{color-scheme:light}${DARK}</style>`, 'light'],
  ['its own CSS in a dark rule', `<style>${DARK}@media (prefers-color-scheme: dark){:root{color-scheme:dark}}</style>`, 'dark'],
  ['its own meta', `<meta name="Color-Scheme" content="light"><style>${DARK}</style>`, 'light'],
  ['its own meta after its styles', `<style>${DARK}</style><meta name="color-scheme" content="light">`, 'light'],
  ['no dark rule', '<style>body{background:#fff}@media (min-width:0){p{margin:0}}</style>', 'light'],
  ['no styles', '', 'light'],
] as const;

test.describe('in a browser tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(`(() => { const require = ${ELECTRON}; ${PRELOAD} })()`);
    await page.emulateMedia({ colorScheme: 'dark' });
  });

  for (const [name, head] of [
    ['a style element', `<style>${DARK}</style>`],
    ['a nested rule', '<style>@layer base{@supports (color:red){@media screen and (prefers-color-scheme:dark){body{color:#eee}}}}</style>'],
    ['a media attribute', '<style media="(prefers-color-scheme: dark)">body{color:#eee}</style>'],
  ] as const) {
    test(`a page with dark rules in ${name} follows the theme, from its first paint`, async ({ page }) => {
      const scheme = await show(page, head);
      expect(await scheme()).toBe('dark');
      expect(await page.evaluate('window.first')).toBe('rgb(255, 255, 255)');
      await page.emulateMedia({ colorScheme: 'light' });
      expect(await scheme()).toBe('light');
      await page.emulateMedia({ colorScheme: 'dark' });
      expect(await scheme()).toBe('dark');
    });
  }

  for (const [name, head, kept] of KEPT) {
    test(`a page with ${name} is unchanged`, async ({ page }) => {
      expect(await (await show(page, head))()).toBe(kept);
    });
  }

  test('a web site is unchanged', async ({ page }) => {
    await page.route('https://site.example/', route => route.fulfill({ contentType: 'text/html', body: `<style>${DARK}</style>` }));
    await page.goto('https://site.example/');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('normal');
  });
});

test.describe('in an approval', () => {
  // The system is light throughout: the page follows Pane.
  test.beforeEach(({ page }) => page.emulateMedia({ colorScheme: 'light' }));

  test('a linked page with dark rules follows Pane, and changes with it', async ({ page }) => {
    const scheme = await show(page, `<style>${DARK}</style>`);
    for (const theme of ['dark', 'light', 'dark'] as const) {
      await page.evaluate(guestColorSchemeScript(theme));
      expect(await scheme()).toBe(theme);
    }
  });

  test('an Explainer, its rules settled for the theme, follows Pane', async ({ page }) => {
    for (const theme of ['dark', 'light'] as const) {
      const scheme = await show(page, pageInTheme(`<style>${DARK}</style>`, theme));
      await page.evaluate(guestColorSchemeScript(theme));
      expect(await scheme()).toBe(theme);
    }
  });

  for (const [name, head] of KEPT.filter(([, , kept]) => kept === 'light')) {
    test(`a page with ${name} is unchanged`, async ({ page }) => {
      const scheme = await show(page, head);
      for (const theme of ['dark', 'light', 'dark'] as const) await page.evaluate(guestColorSchemeScript(theme));
      expect(await scheme()).toBe('light');
    });
  }
});
