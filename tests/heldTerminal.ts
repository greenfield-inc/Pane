import { expect, type Page } from '@playwright/test';

/**
 * Keeps the next terminal loading, so a test can act while it is; the result lets it finish and waits
 * until it has. A terminal waits for the page's fonts before it draws and takes focus. Call it once the app
 * is ready and before the terminal opens.
 */
export async function holdTerminalLoading(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const ready = document.fonts.ready;
    const released = new Promise<void>(resolve => { window.addEventListener('test:terminal-may-load', () => resolve(), { once: true }); });
    Object.defineProperty(document.fonts, 'ready', { configurable: true, get: () => released.then(() => ready) });
  });
  return async () => {
    const cover = page.getByTestId('terminal-activation-mask').filter({ visible: true });
    await expect(cover).not.toHaveCount(0);
    await page.evaluate(() => { window.dispatchEvent(new Event('test:terminal-may-load')); });
    await expect(cover).toHaveCount(0);
  };
}
