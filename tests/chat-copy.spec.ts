import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// D-140: a chat's text can be selected and copied, each message has a copy button,
// the conversation copies as Markdown with speakers, and code blocks copy alone.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');

async function open(page: Page) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto('/chat-tab-composer.html?width=720&labels=opus&conversation=1');
  await expect(page.getByText('Thanks, fix it please.')).toBeVisible();
}

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

// Chat writes LF. On Windows, Chromium converts each line break to CRLF in the clipboard.
const onClipboard = (text: string) => process.platform === 'win32' ? text.replaceAll('\n', '\r\n') : text;

test('message text can be selected by dragging across several messages', async ({ page }) => {
  await open(page);
  const from = await page.getByText('Why does pnpm test fail?').boundingBox();
  const to = await page.getByText('Done: the import now points at').boundingBox();
  if (!from || !to) throw new Error('Messages are not on screen');
  await page.mouse.move(from.x + 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  expect(selected).toContain('pnpm test fail?');
  expect(selected).toContain('Thanks, fix it please.');
  expect(selected).toContain('suite passes');
});

test('each message copies as Markdown, and its icon confirms', async ({ page }) => {
  await open(page);
  const message = page.getByRole('button', { name: 'Copy message' }).first();
  await page.getByText('Why does pnpm test fail?').hover();
  await expect(message).toBeVisible();
  await message.click();
  await expect(message).toHaveAttribute('data-state', 'copied');
  expect(await clipboard(page)).toBe('Why does pnpm test fail?');

  const response = page.getByRole('button', { name: 'Copy response' }).first();
  await response.click();
  await expect(response).toHaveAttribute('data-state', 'copied');
  // D-182: the agent's text only, without its activity lines.
  expect(await clipboard(page)).toBe(onClipboard('The `a.test.ts` suite imports a file that moved. Change the import:\n\n```ts\nimport { a } from "./lib/a";\n```'));
});

test('the whole conversation copies with speaker labels', async ({ page }) => {
  await open(page);
  // Nothing sits above the conversation: Copy conversation is in the tab's menu, and /clear clears.
  await expect(page.getByRole('button', { name: /Copy conversation|^Clear$/ })).toHaveCount(0);
  await page.evaluate(() => window.qaCopyConversation());
  const conversation = await clipboard(page);
  expect(conversation.startsWith(onClipboard('**You:**\n\nWhy does pnpm test fail?\n\n**Claude:**\n\n'))).toBe(true);
  expect(conversation).toContain('- Ran `pnpm test` (failed)');
  expect(conversation).not.toContain('FAIL src/a.test.ts');
  expect(conversation).toContain(onClipboard('**You:**\n\nThanks, fix it please.\n\n**Claude:**\n\nDone: the import now points at `./lib/a`, and the suite passes.'));
});

test('a code block keeps its own copy button, for the code alone', async ({ page }) => {
  await open(page);
  await page.locator('.chat-code').hover();
  const code = page.getByRole('button', { name: 'Copy code' });
  await code.click();
  await expect(code).toHaveAttribute('data-state', 'copied');
  expect(await clipboard(page)).toBe('import { a } from "./lib/a";');
});
