import { expect, test, type Page } from '@playwright/test';

import type { TerminalCommand, TerminalPageEvent } from '../native/src/features/terminal/bridge';
import { terminalHtml } from '../native/src/features/terminal/terminalHtml.generated';

/** The phone's terminal: the built page its web view loads, driven by the messages the app sends it. */
interface PhonePage {
  screenText: string;
  ReactNativeWebView: { postMessage(message: string): void };
  paneTerminal: { receive(command: TerminalCommand): void };
}

async function openTerminal(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.route('**/phone-terminal', route => route.fulfill({ contentType: 'text/html', body: terminalHtml }));
  await page.addInitScript(() => {
    // SAFETY: the web view gives its page this object; the page posts the rows on screen through it.
    const phone = window as typeof window & PhonePage;
    phone.ReactNativeWebView = { postMessage: message => {
      // SAFETY: the page posts only TerminalPageEvents.
      const event = JSON.parse(message) as TerminalPageEvent;
      if (event.type === 'screen') phone.screenText = event.text;
    } };
  });
  await page.goto('/phone-terminal');
}

const send = (page: Page, command: TerminalCommand) => page.evaluate(sent => {
  // SAFETY: the built page defines paneTerminal as it loads.
  (window as typeof window & PhonePage).paneTerminal.receive(sent);
}, command);

/** The first and last rows on screen, as the page tells screen readers. */
const rows = (page: Page) => page.evaluate(() => {
  // SAFETY: set by the init script, from the page's own reports.
  const text = (window as typeof window & PhonePage).screenText ?? '';
  return [text.split('\n')[0], text.split('\n').at(-1)];
});
const lines = (word: string, count: number) => Array.from({ length: count }, (_, line) => `${word} ${line + 1}`).join('\r\n');

test('a phone terminal scrolled up stays on the same rows when the app returns and reads the screen again', async ({ page }) => {
  await openTerminal(page);
  await send(page, { type: 'reset', data: lines('line', 400) });
  await expect.poll(async () => (await rows(page))[1]).toBe('line 400');
  await send(page, { type: 'scroll', lines: -120 });
  await expect.poll(async () => (await rows(page))[1]).toBe('line 280');
  const reading = await rows(page);

  // The computer's screen has 50 more lines now, and the program goes on writing.
  await send(page, { type: 'reset', data: lines('line', 450) });
  await send(page, { type: 'write', data: '\r\none more\r\nand another' });
  // The page reports a screen only when it changed, so scroll one row to have it say where it is.
  await send(page, { type: 'scroll', lines: 1 });
  await expect.poll(async () => (await rows(page))[1]).toBe('line 281');
  await send(page, { type: 'scroll', lines: -1 });
  await expect.poll(() => rows(page)).toEqual(reading);
});

test('a phone terminal whose rows are gone stays as far from the bottom, and one at the bottom stays there', async ({ page }) => {
  await openTerminal(page);
  await send(page, { type: 'reset', data: lines('line', 400) });
  await send(page, { type: 'scroll', lines: -120 });
  await expect.poll(async () => (await rows(page))[1]).toBe('line 280');
  await send(page, { type: 'reset', data: lines('other', 300) });
  await expect.poll(async () => (await rows(page))[1]).toBe('other 180');

  await send(page, { type: 'scrollToBottom' });
  await expect.poll(async () => (await rows(page))[1]).toBe('other 300');
  await send(page, { type: 'reset', data: lines('line', 450) });
  await expect.poll(async () => (await rows(page))[1]).toBe('line 450');
});
