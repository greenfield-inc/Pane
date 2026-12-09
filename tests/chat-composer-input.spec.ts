import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { composerValue, expectComposerValue, selectInComposer } from './chatComposerBox';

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
const input = (page: Page) => page.locator('[data-chat-composer]');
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
  await expectComposerValue(input(page), 'Plan:\n- first\n  - second\n- third\n- ');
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
  await selectInComposer(input(page), 2, 7);
  await page.keyboard.press('Enter');
  await expectComposerValue(input(page), '- \n- for editing');
  expect(await sent(page)).toEqual([]);
});

test('Shift-Tab on an unindented bullet lets focus leave the input (review F-3)', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('- only');
  await page.keyboard.press('Shift+Tab');
  await expectComposerValue(input(page), '- only');
  await expect(input(page)).not.toBeFocused();
});

test('undo takes back a continued bullet', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('- a');
  await page.keyboard.press('Enter');
  await expectComposerValue(input(page), '- a\n- ');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expectComposerValue(input(page), '- a');
});

test('undo after a send or a restored text brings back none of the old text (#1986 review)', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('helo');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('lo');
  await page.keyboard.press('Enter');
  await expect.poll(() => sent(page)).toEqual(['hello']);
  await expectComposerValue(input(page), '');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  expect(await composerValue(input(page))).toBe('');
});

test('a phone keyboard capitalizes and corrects in the input, as in a text box (#1986 review)', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await expect(input(page)).toHaveAttribute('autocapitalize', 'sentences');
  await expect(input(page)).toHaveAttribute('autocorrect', 'on');
  await expect(input(page)).toHaveAttribute('spellcheck', 'true');
});

test('the input grows to about 40% of the chat before it scrolls', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).fill(Array.from({ length: 60 }, (_, line) => `line ${line + 1}`).join('\n'));
  const chat = await page.locator('.chat-tab').evaluate(element => element.clientHeight);
  const editor = page.locator('.chat-composer-editor');
  const height = await editor.evaluate(element => element.getBoundingClientRect().height);
  expect(height).toBeGreaterThan(Math.max(192, chat * 0.4) - 2);
  expect(height).toBeLessThan(Math.max(192, chat * 0.4) + 2);
  expect(await editor.locator('.cm-scroller').evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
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

// T-198: a bullet line shows a round bullet while you type, and its wrapped lines hang under its
// text; the draft stays plain markdown.
const LONG = 'a point long enough to wrap onto a second line, even in the wide column of the desktop chat input here';
const levels = (page: Page) => page.locator('.chat-composer-editor .chat-bullet').evaluateAll(spans => spans.map(span => span.getAttribute('data-level')));

/**
 * Where each bullet line's text starts, on its first and second visual line, and where the line's
 * box starts: a hanging line starts both at the same x, right of its bullet.
 */
function hang(page: Page) {
  return page.locator('.chat-composer-editor .cm-line.chat-bullet-line').evaluateAll(lines => lines.map(line => {
    // The line's text only: not the bullet, nor the editor's zero-width buffers beside it.
    const rects = [...line.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).flatMap(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter(rect => rect.width > 0);
    });
    const tops = [...new Set(rects.map(rect => Math.round(rect.top)))];
    const startOf = (top: number) => Math.min(...rects.filter(rect => Math.round(rect.top) === top).map(rect => rect.left));
    const bullet = line.querySelector('.chat-bullet')!.getBoundingClientRect();
    return { lines: tops.length, first: startOf(tops[0]), second: tops.length > 1 ? startOf(tops[1]) : undefined, bullet: bullet.left, box: line.getBoundingClientRect().left };
  }));
}

test('typing "- " makes a bullet whose wrapped lines hang under its text, nested ones further in', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('Plan:');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('-');
  await expect(page.locator('.chat-composer-editor .chat-bullet')).toHaveCount(0);
  await page.keyboard.type(` first ${LONG}`);
  await expect.poll(() => levels(page)).toEqual(['0']);
  await page.keyboard.press('Enter');
  await page.keyboard.type(`nested ${LONG}`);
  await page.keyboard.press('Tab');
  await expect.poll(() => levels(page)).toEqual(['0', '1']);
  await expectComposerValue(input(page), `Plan:\n- first ${LONG}\n  - nested ${LONG}`);
  const [top, nested] = await hang(page);
  for (const line of [top, nested]) {
    expect(line.lines).toBeGreaterThan(1);
    // The wrapped line starts under the text, not back at the bullet or the box's edge.
    expect(Math.abs(line.second! - line.first)).toBeLessThanOrEqual(1);
    expect(line.first).toBeGreaterThan(line.bullet);
  }
  // The text sits right of its bullet, which starts at the line's edge.
  expect(top.first).toBeGreaterThan(top.box + 8);
  expect(nested.first).toBeGreaterThan(top.first + 8);
  if (shots) await page.locator('.chat-composer').screenshot({ path: path.join(shots, `bullets-${test.info().project.name}.png`) });
});

test('Backspace right after a bullet takes it back to "-", then to nothing', async ({ page }) => {
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('- ');
  await expect.poll(() => levels(page)).toEqual(['0']);
  await page.keyboard.press('Backspace');
  await expectComposerValue(input(page), '-');
  await expect(page.locator('.chat-composer-editor .chat-bullet')).toHaveCount(0);
  await expect(page.locator('.chat-composer-editor .cm-line').first()).toHaveText('-');
  await page.keyboard.press('Backspace');
  await expectComposerValue(input(page), '');
});

test('a pasted list shows bullets, copies and sends as plain markdown, and comes back with its draft', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.evaluate(() => navigator.clipboard.writeText('- one\n  - two\n- three'));
  await page.keyboard.press('ControlOrMeta+v');
  await expectComposerValue(input(page), '- one\n  - two\n- three');
  await expect.poll(() => levels(page)).toEqual(['0', '1', '0']);

  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('- one\n  - two\n- three');
  await page.keyboard.press('ControlOrMeta+ArrowDown');

  await page.evaluate(() => window.qaSwitchAway());
  await expectComposerValue(input(page), '- one\n  - two\n- three');
  await expect.poll(() => levels(page)).toEqual(['0', '1', '0']);

  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => sent(page)).toEqual(['- one\n  - two\n- three']);
  await expectComposerValue(input(page), '');
  await expect(page.locator('.chat-composer-editor .chat-bullet')).toHaveCount(0);
});

test('an input method composes on a bullet line and commits into the draft', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'composition goes through the Chrome DevTools Protocol');
  await open(page, `status=1&width=${width()}`);
  await input(page).click();
  await page.keyboard.type('- ');
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
  await expect(page.locator('.chat-composer-editor .cm-line').first()).toContainText('にほ');
  await devtools.send('Input.insertText', { text: '日本' });
  await expectComposerValue(input(page), '- 日本');
  await expect.poll(() => levels(page)).toEqual(['0']);
});

test('a draft with a list shows its bullets when the chat opens again in a production build', async ({ page }) => {
  // StrictMode runs layout effects twice, which can hide a mount that missed the editor's element.
  await open(page, `status=1&strict=0&width=${width()}`);
  await input(page).fill(`- one\n  - two, ${LONG}`);
  await page.evaluate(() => window.qaSwitchAway());
  await expectComposerValue(input(page), `- one\n  - two, ${LONG}`);
  await expect.poll(() => levels(page)).toEqual(['0', '1']);
  const [, nested] = await hang(page);
  expect(Math.abs(nested.second! - nested.first)).toBeLessThanOrEqual(1);
});

test('dictating over a list keeps its bullets, hanging, in the preview', async ({ page }) => {
  await open(page, `status=1&dictation=key&width=${width()}`);
  await input(page).fill('Steps:\n- build\n- ');
  await page.evaluate(() => window.qaDictation('listening'));
  const preview = page.getByTestId('chat-dictation-preview');
  await expect(preview.locator('.chat-bullet')).toHaveCount(2);
  await expect(preview).toContainText('run the tests again');
  expect(await composerValue(input(page))).toBe('Steps:\n- build\n- ');
  // The draft is locked while the words come: no line break, no bullet edit (#1986 review).
  await input(page).focus();
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.press('Tab');
  expect(await composerValue(input(page))).toBe('Steps:\n- build\n- ');
});
