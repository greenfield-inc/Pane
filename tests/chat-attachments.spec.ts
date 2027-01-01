import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// D-139: files and photos dropped onto the chat, or pasted into its composer, attach as chips:
// images as image content, other files copied to the chat's machine with their path sent.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');

async function open(page: Page, query: string) {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(`/chat-tab-composer.html?${query.includes('width=') ? '' : 'width=640&'}labels=opus&${query}`);
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
}

type Spec = { name: string; type: string; size?: number };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

/** A DataTransfer in the page holding the given files (PNGs get real image bytes). */
async function transfer(page: Page, files: Spec[]) {
  return page.evaluateHandle(({ files, png }) => {
    const data = new DataTransfer();
    for (const file of files) {
      const bytes = file.type === 'image/png' && !file.size ? Uint8Array.from(atob(png), char => char.charCodeAt(0)) : new Uint8Array(file.size ?? 16);
      data.items.add(new File([bytes], file.name, { type: file.type }));
    }
    return data;
  }, { files, png: PNG });
}

async function drop(page: Page, files: Spec[]) {
  const data = await transfer(page, files);
  const target = page.getByRole('region', { name: 'Conversation messages' });
  await target.dispatchEvent('dragenter', { dataTransfer: data });
  await target.dispatchEvent('dragover', { dataTransfer: data });
  await expect(page.getByText('Drop to attach')).toBeVisible();
  await target.dispatchEvent('drop', { dataTransfer: data });
  await expect(page.getByText('Drop to attach')).toBeHidden();
}

const chips = (page: Page) => page.locator('.chat-composer .chat-attachment');

test('dropped photos and files attach as chips, and send as an image and a path', async ({ page }) => {
  await open(page, 'files=1');
  await page.evaluate(() => window.qaPrediction('idle', 'Run the tests.'));
  const suggestion = page.getByRole('button', { name: 'Accept suggested prompt' });
  await expect(suggestion).toBeVisible();
  await drop(page, [{ name: 'screen.png', type: 'image/png' }, { name: 'notes.pdf', type: 'application/pdf' }]);
  await expect(chips(page)).toHaveCount(2);
  await expect(suggestion).toBeHidden();
  await expect(chips(page).filter({ hasText: 'notes.pdf' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.qaCopied)).toEqual(['notes.pdf']);
  await page.getByRole('textbox', { name: 'Message Claude' }).fill('Look at these');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => page.evaluate(() => window.qaSent.length)).toBe(1);
  const sent = await page.evaluate(() => window.qaSent[0]);
  expect(sent.text).toBe('Look at these\n/repo/.pane/files/notes.pdf');
  expect(sent.images).toEqual([{ mimeType: 'image/png', data: PNG }]);
});

test('Ctrl+U or Cmd+U opens the file picker from the message box', async ({ page }) => {
  await open(page, 'files=1');
  for (const key of ['Control+u', 'Meta+u']) {
    const picker = page.waitForEvent('filechooser');
    await page.getByRole('textbox', { name: 'Message Claude' }).press(key);
    await (await picker).setFiles({ name: 'drawing.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') });
    await expect(chips(page)).toHaveCount(1);
    await chips(page).getByRole('button', { name: 'Remove attachment' }).click();
    await expect(chips(page)).toHaveCount(0);
  }
});

test('Send and the whole message box stay on screen in a small window with eight attachments and a long draft', async ({ page }) => {
  await open(page, 'files=1&width=320');
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole('textbox', { name: 'Message Claude' }).fill('Review the attached images.\n'.repeat(8));
  await drop(page, Array.from({ length: 8 }, (_, index) => ({ name: `drawing-${index + 1}.png`, type: 'image/png' })));
  await expect(chips(page)).toHaveCount(8);
  await expect(page.getByRole('button', { name: 'Send message' })).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.chat-composer')).toBeInViewport({ ratio: 1 });
});

test('a chip can be removed before sending, and send waits while a file is still copying', async ({ page }) => {
  await open(page, 'files=1&holdCopies=1');
  await drop(page, [{ name: 'diagram.png', type: 'image/png' }, { name: 'log.txt', type: 'text/plain' }]);
  const copying = chips(page).filter({ hasText: 'log.txt' });
  await expect(copying).toHaveAttribute('aria-busy', 'true');
  await expect(copying).toContainText('0%');
  await page.getByRole('textbox', { name: 'Message Claude' }).fill('hi');
  await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
  await page.evaluate(() => window.qaReleaseCopies?.());
  await expect(copying).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('button', { name: 'Send message' })).toBeEnabled();
  await chips(page).filter({ hasText: 'diagram.png' }).getByRole('button', { name: 'Remove attachment' }).click();
  await expect(chips(page)).toHaveCount(1);
});

test('removing a chip while its file copies stops the copy and frees Send', async ({ page }) => {
  await open(page, 'files=1&holdCopies=1');
  await drop(page, [{ name: 'huge.mov', type: 'video/quicktime' }]);
  await expect(chips(page).filter({ hasText: 'huge.mov' })).toHaveAttribute('aria-busy', 'true');
  await page.getByRole('textbox', { name: 'Message Claude' }).fill('never mind');
  await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled();

  await chips(page).getByRole('button', { name: 'Remove attachment' }).click();

  await expect(chips(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send message' })).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a pasted image attaches as an image chip', async ({ page }) => {
  await open(page, 'files=1');
  const data = await transfer(page, [{ name: 'image.png', type: 'image/png' }]);
  // A real ClipboardEvent: Playwright's dispatchEvent does not carry clipboardData.
  await page.getByRole('textbox', { name: 'Message Claude' }).evaluate((input, clipboardData) => {
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, data);
  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page).first()).toHaveAttribute('data-kind', 'image');
  expect(await page.evaluate(() => window.qaCopied)).toEqual([]);
});

test('text over 1 MiB is refused with the reason, and a paste up to 1 MiB goes in', async ({ page }) => {
  await open(page, 'files=1');
  const paste = (length: number) => page.getByRole('textbox', { name: 'Message Claude' }).evaluate((input, length) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'x'.repeat(length));
    const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  }, length);
  expect(await paste(1024 * 1024)).toBe(false);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await paste(1024 * 1024 + 1)).toBe(true);
  await expect(page.getByRole('alert')).toContainText('Nothing was pasted: the text is larger than 1 MiB');
});

test('every refusal is shown and nothing is attached for it', async ({ page }) => {
  await open(page, 'files=1');
  await drop(page, [
    { name: 'fail.txt', type: 'text/plain' },
    { name: 'ok.png', type: 'image/png' },
  ]);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText("fail.txt was not attached: it could not be copied to the chat's machine (the host is offline).");
  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page).first()).toContainText('ok.png');
  await alert.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('without a way to copy files, a chat attaches images and says why it refuses other files', async ({ page }) => {
  await open(page, '');
  await drop(page, [{ name: 'notes.pdf', type: 'application/pdf' }, { name: 'shot.png', type: 'image/png' }]);
  await expect(page.getByRole('alert')).toContainText('notes.pdf was not attached: this chat takes PNG, JPEG, WebP or GIF images here');
  await expect(chips(page)).toHaveCount(1);
});

test("a draft's attachments stay with it when you leave the chat and come back, and sending clears them", async ({ page }) => {
  await open(page, 'files=1');
  await drop(page, [{ name: 'one.png', type: 'image/png' }, { name: 'notes.pdf', type: 'application/pdf' }]);
  const data = await transfer(page, [{ name: 'two.png', type: 'image/png' }]);
  const box = page.getByRole('textbox', { name: 'Message Claude' });
  await box.evaluate((input, clipboardData) => {
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, data);
  await box.fill('Compare these');
  await expect(chips(page)).toHaveText(['one.png', 'notes.pdf', 'two.png']);

  await page.evaluate(() => window.qaSwitchAway());
  await expect(box).toHaveValue('Compare these');
  await expect(chips(page)).toHaveText(['one.png', 'notes.pdf', 'two.png']);
  await expect(chips(page).locator('img')).toHaveCount(2);

  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => page.evaluate(() => window.qaSent.length)).toBe(1);
  const sent = await page.evaluate(() => window.qaSent[0]);
  expect(sent.text).toBe('Compare these\n/repo/.pane/files/notes.pdf');
  expect(sent.images).toEqual([{ mimeType: 'image/png', data: PNG }, { mimeType: 'image/png', data: PNG }]);
  // The file was copied to the chat's machine once, before the switch.
  expect(await page.evaluate(() => window.qaCopied)).toEqual(['notes.pdf']);

  await page.evaluate(() => window.qaSwitchAway());
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
  await expect(box).toHaveValue('');
  await expect(chips(page)).toHaveCount(0);
});

test('leaving again while a file is still copying keeps every attachment of the draft', async ({ page }) => {
  await open(page, 'files=1&holdCopies=1');
  await drop(page, [{ name: 'log.txt', type: 'text/plain' }, { name: 'shot.png', type: 'image/png' }]);
  await expect(chips(page).filter({ hasText: 'log.txt' })).toHaveAttribute('aria-busy', 'true');
  // Coming back picks up log.txt's running copy; leave before it finishes, then come back.
  await page.evaluate(() => window.qaSwitchAway());
  await page.evaluate(() => window.qaSwitchAway());
  // Both show while log.txt is still copying.
  await expect(chips(page)).toHaveText(['log.txt0%', 'shot.png']);
  await page.evaluate(() => window.qaReleaseCopies?.());
  await expect(chips(page)).toHaveText(['log.txt', 'shot.png']);
  // One copy, however often the draft came back.
  expect(await page.evaluate(() => window.qaCopied)).toEqual(['log.txt']);
});

const pictures = (page: Page) => page.locator('.chat-user .chat-picture');
const boxes = (page: Page) => pictures(page).evaluateAll(elements => elements.map(element => element.getBoundingClientRect()).map(({ x, y, width, height }) => ({ x, y, width, height })));

for (const { width, count, perRow } of [{ width: 360, count: 2, perRow: 2 }, { width: 360, count: 5, perRow: 3 }, { width: 360, count: 10, perRow: 3 }, { width: 900, count: 10, perRow: 5 }]) {
  test(`${count} sent pictures sit in rows of ${perRow} equal squares in a ${width} px chat`, async ({ page }) => {
    await open(page, `pictures=${count}&width=${width}`);
    await expect(pictures(page)).toHaveCount(count);
    const all = await boxes(page);
    for (const box of all) {
      expect(box.width).toBeCloseTo(box.height, 0);
      expect(box.width).toBeCloseTo(all[0].width, 0);
    }
    expect(all.filter(box => Math.abs(box.y - all[0].y) < 1)).toHaveLength(Math.min(count, perRow));
    // In their order, row by row.
    expect([...all].sort((a, b) => Math.round(a.y - b.y) || a.x - b.x)).toEqual(all);
  });
}

test('one sent picture is shown whole, in a bubble no wider than it', async ({ page }) => {
  await open(page, 'pictures=1&text=0');
  const [box] = await boxes(page);
  expect(box.width / box.height).toBeCloseTo(1600 / 900, 1);
  const bubble = await page.locator('.chat-user').last().boundingBox();
  expect(bubble!.width - box.width).toBeLessThanOrEqual(34);
});

test('a sent picture opens in the viewer, with the others an arrow key away', async ({ page }) => {
  await open(page, 'pictures=5');
  await pictures(page).nth(3).click();
  const position = page.getByTestId('approval-image-position');
  await expect(position).toHaveText('4 / 5');
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('5 / 5');
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('1 / 5');
  await page.keyboard.press('Escape');
  await expect(position).toBeHidden();
  await expect(pictures(page).nth(3)).toBeFocused();
});
