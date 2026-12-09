import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// T-137: bullet lists in the chat input, an input that grows to about 40% of the chat before it
// scrolls, and a dock (approval, status row, input) that floats over the conversation.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');
const shots = process.env.PANE_VERIFY_DIR;

async function open(page: Page, query: string) {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.goto(`/chat-tab-composer.html?${query}`);
  await expect(page.locator('.chat-composer')).toBeVisible();
}
const width = () => test.info().project.name === 'phone' ? 360 : 960;
const input = (page: Page) => page.locator('textarea.chat-input');
const sent = (page: Page) => page.evaluate(() => window.qaSent.map(({ text }) => text));

test('Enter continues a bullet list, Tab indents it, and Enter on an empty bullet ends it', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('Plan:');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('- first');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.keyboard.type('third');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(input(page)).toHaveValue('Plan:\n- first\n  - second\n- third\n- ');
  await expect(input(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Thanks');
  expect(await sent(page)).toEqual([]);
  // Off the list, Enter sends, as plain markdown.
  await page.keyboard.press('Enter');
  await expect.poll(() => sent(page)).toEqual(['Plan:\n- first\n  - second\n- third\nThanks']);
});

test('Enter over a selected word in a bullet continues the list and sends nothing (review F-1)', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).fill('- draft for editing');
  await input(page).evaluate((box: HTMLTextAreaElement) => { box.focus(); box.setSelectionRange(2, 7); });
  await page.keyboard.press('Enter');
  await expect(input(page)).toHaveValue('- \n- for editing');
  expect(await sent(page)).toEqual([]);
});

test('Shift-Tab on an unindented bullet lets focus leave the input (review F-3)', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('- only');
  await page.keyboard.press('Shift+Tab');
  await expect(input(page)).toHaveValue('- only');
  await expect(input(page)).not.toBeFocused();
});

test('undo takes back a continued bullet', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('- a');
  await page.keyboard.press('Enter');
  await expect(input(page)).toHaveValue('- a\n- ');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expect(input(page)).toHaveValue('- a');
});

test('the input grows to about 40% of the chat before it scrolls', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).fill(Array.from({ length: 60 }, (_, line) => `line ${line + 1}`).join('\n'));
  const chat = await page.locator('.chat-tab').evaluate(element => element.clientHeight);
  const height = await input(page).evaluate(element => element.getBoundingClientRect().height);
  expect(height).toBeGreaterThan(Math.max(192, chat * 0.4) - 2);
  expect(height).toBeLessThan(Math.max(192, chat * 0.4) + 2);
  expect(await input(page).evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
});

test('the conversation shows through the dock\'s gaps and still scrolls its last line above it', async ({ page }) => {
  await open(page, `status=1&conversation=1&long=1&permission=1&width=${width()}`);
  const footer = page.locator('.chat-composer-footer');
  expect(await footer.evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  // The conversation runs under the dock …
  const viewport = await page.locator('.chat-viewport').boundingBox();
  const dock = await footer.boundingBox();
  expect(viewport!.y + viewport!.height).toBeGreaterThan(dock!.y + dock!.height - 1);
  // … and scrolled to the end, its last turn sits fully above the dock.
  await page.locator('.chat-viewport').evaluate(element => { element.scrollTop = element.scrollHeight; });
  const last = await page.locator('.chat-column .chat-turn').last().boundingBox();
  expect(last!.y + last!.height).toBeLessThanOrEqual(dock!.y + 0.5);
  // Scrolling up shows the jump-to-latest button, and it brings the end back.
  await page.locator('.chat-viewport').evaluate(element => { element.scrollTop = 0; });
  const latest = page.getByRole('button', { name: 'Scroll to latest message' });
  await expect(latest).toBeVisible();
  await latest.click();
  await expect.poll(() => page.locator('.chat-viewport').evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThan(2);
});

// T-138 (time on hover): each finished agent turn shows its finish time at the end of its action
// row when you hover it; the latest turn keeps its time in view; your own messages keep only the tooltip.
test('an agent turn shows when it finished on hover, and the latest keeps it in view', async ({ page }) => {
  await open(page, `status=1&conversation=1&times=1&width=${width()}`);
  const turns = page.locator('.chat-column .chat-turn');
  const first = turns.first().locator('.chat-turn-time');
  const latest = turns.last().locator('.chat-turn-time');
  await expect(first).toHaveText(/\d{1,2}:\d{2}/);
  await expect(first).toHaveAttribute('title', /\d{4}/);
  await expect(turns.first().locator('.chat-user-row .chat-turn-time')).toHaveCount(0);
  await expect(latest).toHaveCSS('opacity', '1');
  if (test.info().project.name === 'phone') return; // No hover on a touch screen: times stay visible, like Copy.
  await page.mouse.move(0, 0);
  await expect(first).toHaveCSS('opacity', '0');
  await turns.first().locator('.chat-response-actions').hover();
  await expect(first).toHaveCSS('opacity', '1');
  // It sits at the row's far end, apart from Copy.
  const copy = await turns.first().getByRole('button', { name: 'Copy response' }).boundingBox();
  const time = await first.boundingBox();
  const row = await turns.first().locator('.chat-response-actions').boundingBox();
  expect(time!.x).toBeGreaterThan(copy!.x + copy!.width);
  expect(time!.x + time!.width).toBeGreaterThan(row!.x + row!.width - 2);
  if (shots) await page.screenshot({ path: `${shots}/hover-time-${test.info().project.name}.png` });
});

if (shots) for (const theme of ['light', 'dark']) {
  test(`screenshots: bullets, a tall input and the floating dock (${theme})`, async ({ page }) => {
    const project = test.info().project.name;
    await open(page, `status=1&conversation=1&long=1&permission=1&width=${width()}&theme=${theme}`);
    await page.locator('.chat-viewport').evaluate(element => { element.scrollTop = element.scrollHeight - element.clientHeight - 260; });
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${shots}/dock-approval-${theme}-${project}.png` });
    await input(page).click();
    await page.keyboard.type('Notes for the next round:');
    await page.keyboard.press('Shift+Enter');
    for (const [index, line] of ['- check the approval card', 'and the status row', 'nested point', 'back out', 'last one'].entries()) {
      if (index) await page.keyboard.press('Enter');
      await page.keyboard.type(line);
      if (index === 2) await page.keyboard.press('Tab');
      if (index === 3) await page.keyboard.press('Shift+Tab');
    }
    await page.screenshot({ path: `${shots}/bullets-${theme}-${project}.png` });
    await input(page).fill(Array.from({ length: 40 }, (_, line) => `- line ${line + 1} of a long message`).join('\n'));
    await page.screenshot({ path: `${shots}/tall-input-${theme}-${project}.png` });
  });
}

// T-198: a bullet line shows a round bullet while you type; the text stays plain markdown.
const layer = (page: Page) => page.locator('.chat-input-box > .chat-input-highlight');
const levels = (page: Page) => layer(page).locator('.chat-bullet').evaluateAll(spans => spans.map(span => span.getAttribute('data-level')));
const transparent = 'rgba(0, 0, 0, 0)';
const textColor = (page: Page) => input(page).evaluate(box => getComputedStyle(box).color);
/** The layer draws exactly the box's text, wrapped at the same points, so the box's caret and selection sit on it. */
async function drawsTheBox(page: Page) {
  const [drawn, value] = await Promise.all([layer(page).evaluate(element => element.textContent?.replace(/\u200b$/, '')), input(page).inputValue()]);
  expect(drawn).toBe(value);
  const lines = await page.evaluate(() => {
    const box = document.querySelector<HTMLTextAreaElement>('textarea.chat-input')!;
    const drawnLayer = document.querySelector<HTMLElement>('.chat-input-box > .chat-input-highlight')!;
    // The layer takes the box's height; unset it to measure its own.
    const height = drawnLayer.style.height;
    drawnLayer.style.height = 'auto';
    const measured = { layer: drawnLayer.scrollHeight, box: box.scrollHeight, width: drawnLayer.clientWidth === box.clientWidth };
    drawnLayer.style.height = height;
    return measured;
  });
  // A layer that wrapped differently would have more or fewer lines than the box.
  expect(Math.abs(lines.layer - lines.box)).toBeLessThanOrEqual(1);
  expect(lines.width).toBe(true);
  expect(await textColor(page)).toBe(transparent);
}

test('typing "- " shows a round bullet, nested levels a hollow one, and the box keeps the markdown', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('Plan:');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('-');
  await expect(layer(page)).toHaveCount(0);
  await page.keyboard.type(' first point, long enough to wrap onto a second line in a narrow column of the chat');
  await expect.poll(() => levels(page)).toEqual(['0']);
  await drawsTheBox(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('nested');
  await page.keyboard.press('Tab');
  await expect.poll(() => levels(page)).toEqual(['0', '1']);
  await expect(input(page)).toHaveValue('Plan:\n- first point, long enough to wrap onto a second line in a narrow column of the chat\n  - nested');
  await drawsTheBox(page);
  if (shots) await page.locator('.chat-composer').screenshot({ path: path.join(shots, `bullets-${test.info().project.name}.png`) });
});

test('Backspace right after a bullet takes it back to "-", then to nothing, and the box draws its own text again', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('- ');
  await expect.poll(() => levels(page)).toEqual(['0']);
  expect(await textColor(page)).toBe(transparent);
  await page.keyboard.press('Backspace');
  await expect(input(page)).toHaveValue('-');
  await expect(layer(page)).toHaveCount(0);
  expect(await textColor(page)).not.toBe(transparent);
  await page.keyboard.press('Backspace');
  await expect(input(page)).toHaveValue('');
});

test('a pasted list shows bullets, copies and sends as plain markdown, and comes back with its draft', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.evaluate(() => navigator.clipboard.writeText('- one\n  - two\n- three'));
  await page.keyboard.press('ControlOrMeta+v');
  await expect(input(page)).toHaveValue('- one\n  - two\n- three');
  await expect.poll(() => levels(page)).toEqual(['0', '1', '0']);
  await drawsTheBox(page);

  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('- one\n  - two\n- three');
  await page.keyboard.press('ControlOrMeta+ArrowDown');

  await page.evaluate(() => window.qaSwitchAway());
  await expect(input(page)).toHaveValue('- one\n  - two\n- three');
  await expect.poll(() => levels(page)).toEqual(['0', '1', '0']);

  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => sent(page)).toEqual(['- one\n  - two\n- three']);
  await expect(input(page)).toHaveValue('');
  await expect(layer(page)).toHaveCount(0);
});

test('while an input method composes on a bullet line the box draws its own text, then the bullet comes back', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'composition goes through the Chrome DevTools Protocol');
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('- ');
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
  await expect(input(page)).toHaveValue('- にほ');
  // While composing, the box draws its own text, so the input method's underline shows (#1986 review).
  await expect(page.locator('.chat-input-box')).toHaveAttribute('data-composing', '');
  expect(await textColor(page)).not.toBe(transparent);
  await devtools.send('Input.insertText', { text: '日本' });
  await expect(page.locator('.chat-input-box')).not.toHaveAttribute('data-composing');
  await expect(input(page)).toHaveValue('- 日本');
  await drawsTheBox(page);
});

test('a draft with a list shows its bullets when the chat opens again in a production build (#1986 review)', async ({ page }) => {
  // StrictMode runs layout effects twice, which would hide a layer that missed the box on mount.
  await open(page, `status=1&strict=0&width=${width()}`);
  await input(page).fill('- one\n  - two, long enough to wrap onto another line in a narrow column of the chat input');
  await page.evaluate(() => window.qaSwitchAway());
  await expect(input(page)).toHaveValue('- one\n  - two, long enough to wrap onto another line in a narrow column of the chat input');
  await expect.poll(() => levels(page)).toEqual(['0', '1']);
  // Sized to the box on mount, before any typing.
  expect(await layer(page).evaluate(element => element.style.width)).not.toBe('');
  await drawsTheBox(page);
});

test('dictating over a list keeps its bullets in the preview', async ({ page }) => {
  await open(page, `status=1&dictation=key&width=${width()}`);
  await input(page).fill('Steps:\n- build\n- ');
  await page.evaluate(() => window.qaDictation('listening'));
  const preview = page.getByTestId('chat-dictation-preview');
  await expect(preview.locator('.chat-bullet')).toHaveCount(2);
  await expect(preview).toContainText('run the tests again');
});
