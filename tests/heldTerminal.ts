import { expect, type Page } from '@playwright/test';

/** How often a terminal logged `step` of its activation, for any terminal on the page. */
function activationSteps(page: Page, step: string): Promise<number> {
  return page.evaluate(text => {
    // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
    const mock = (window as typeof window & { __paneTestElectronMock: { getConsoleLogCalls: () => unknown[] } }).__paneTestElectronMock;
    return mock.getConsoleLogCalls().filter(call => JSON.stringify(call).includes(text)).length;
  }, `[TerminalPanel] ${step}`);
}

/**
 * Keeps terminals loading, so a test can act while one is; the result lets them finish and waits until one
 * has. A terminal waits for the page's fonts, then draws and takes focus, and 300 ms later logs its second
 * refresh. Call it once the app is ready and before the terminal opens.
 */
export async function holdTerminalLoading(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const ready = document.fonts.ready;
    const released = new Promise<void>(resolve => { window.addEventListener('test:terminal-may-load', () => resolve(), { once: true }); });
    Object.defineProperty(document.fonts, 'ready', { configurable: true, get: () => released.then(() => ready) });
  });
  const before = await activationSteps(page, 'Delayed activation refresh');
  return async () => {
    expect(await activationSteps(page, 'Delayed activation refresh'), 'the terminal is still loading').toBe(before);
    await page.evaluate(() => { window.dispatchEvent(new Event('test:terminal-may-load')); });
    await expect.poll(() => activationSteps(page, 'Delayed activation refresh'), { message: 'the terminal finishes loading' }).toBeGreaterThan(before);
  };
}
