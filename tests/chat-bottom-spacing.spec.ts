import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import type { NotifyItem, NotifyTalkStatus } from '../shared/types/notify';

declare global {
  interface Window { qaApproval: (id: string, next: Partial<NotifyItem>) => void }
}

// D-365: the bottom of a chat is tight. The Working row sits about a message gap below your latest
// message and a small gap above the composer, and the latest message stays fully above the composer.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');

async function open(page: Page, query: string) {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto(`/chat-tab-composer.html?${query}`);
  await expect(page.locator('.chat-composer')).toBeVisible();
}
const width = () => test.info().project.name === 'phone' ? 360 : 960;
type Box = { top: number; bottom: number };
const box = (page: Page, selector: string) => page.locator(selector).last().evaluate((element): Box => {
  const rect = element.getBoundingClientRect();
  return { top: rect.top, bottom: rect.bottom };
});
/** The last thing in the conversation (its latest turn), scrolled to the bottom. */
async function lastRow(page: Page) {
  await page.locator('.chat-viewport').evaluate(viewport => { viewport.scrollTop = viewport.scrollHeight; });
  return box(page, '.chat-column .chat-turn');
}

test('the Working row sits a small gap above the composer, and your message a message gap above it', async ({ page }) => {
  await open(page, `status=1&working=1&conversation=1&pending=1&long=1&width=${width()}`);
  await lastRow(page);
  const working = await box(page, '.chat-fold-row[data-running=true]');
  const composer = await box(page, '.chat-composer');
  const user = await box(page, '.chat-turn:last-child .chat-user-row');
  expect(composer.top - working.bottom, 'Working row to composer').toBeLessThanOrEqual(25);
  expect(working.top - user.bottom, 'your message to the Working row').toBeLessThanOrEqual(24);
});

for (const query of ['working=1', 'working=1&queue=2', 'permission=1', '']) {
  test(`the latest message stays fully above the composer (${query || 'idle'})`, async ({ page }) => {
    await open(page, `status=1&conversation=1&long=1&${query}&width=${width()}`);
    const last = await lastRow(page);
    // The conversation runs on under the dock (T-137); scrolled to the end, its last row clears it.
    const footer = await box(page, '.chat-composer-footer');
    expect(last.bottom).toBeLessThanOrEqual(footer.top + 0.5);
    // Not a large empty band either.
    expect(footer.top - last.bottom, 'last row to the footer').toBeLessThanOrEqual(20);
  });
}

test('a line for an approval that waits on its agent takes its room above the box, and the chat stays at its end', async ({ page }) => {
  await open(page, `status=1&working=1&conversation=1&long=1&approvals=1&width=${width()}`);
  await expect(page.getByTestId('session-approval-card')).toBeVisible();
  const input = page.locator('.chat-composer textarea');
  await input.fill('Half a thought');
  await input.press('ArrowLeft');
  await lastRow(page);
  const say = (minutes: number, kind: NotifyTalkStatus['kind']) => page.evaluate(([age, status]) => {
    window.qaApproval('Q-20', { talk: [{ id: 't', text: 'Why?', at: Date.now() - Number(age) * 60_000 - 40_000, state: 'delivered' }], talkStatus: { kind: status } });
  }, [minutes, kind] as const);
  const atEnd = () => page.locator('.chat-viewport').evaluate(view => view.scrollHeight - view.scrollTop - view.clientHeight);
  const line = page.getByTestId('session-approval-status');

  await say(4, 'working');
  await expect(page.getByTestId('session-approval-card')).toHaveCount(0);
  await expect(line).toContainText('Waiting on Claude · Q-20 · 4m');
  // Nothing in it moves, so it never reads as the chat's own Working.
  expect(await line.locator('svg').evaluateAll(marks => marks.map(mark => getComputedStyle(mark).animationName))).toEqual(['none']);
  await expect.poll(atEnd).toBeLessThanOrEqual(1);
  const last = await box(page, '.chat-column .chat-turn');
  expect(last.bottom).toBeLessThanOrEqual((await box(page, '.chat-composer-footer')).top + 0.5);

  await say(26, 'working');
  await expect(line).toContainText('No answer yet · Q-20 · 26m');
  await expect(line).toHaveAttribute('data-tone', 'warning');

  // It stopped: the card is back, taller than the line, and nothing else moved.
  await say(26, 'stopped');
  await expect(page.getByTestId('session-approval-card-note')).toContainText('Claude stopped');
  await expect(line).toHaveCount(0);
  await expect.poll(atEnd).toBeLessThanOrEqual(1);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Half a thought');
  expect(await input.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe('Half a thought'.length - 1);
});
