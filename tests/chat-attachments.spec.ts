import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// D-139: files and photos dropped onto the chat, or pasted into its composer, attach as chips:
// images as image content, other files copied to the chat's machine with their path sent.
const fixture = path.resolve('tests/fixtures/chat-tab-composer.tsx');

async function open(page: Page, query: string) {
  await page.route('**/chat-tab-composer.html*', route => route.fulfill({ contentType: 'text/html', body: `<html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/@vite/client"></script><script type="module" src="/@fs/${fixture}"></script></body></html>` }));
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(`/chat-tab-composer.html?width=640&labels=opus&${query}`);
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
  await drop(page, [{ name: 'screen.png', type: 'image/png' }, { name: 'notes.pdf', type: 'application/pdf' }]);
  await expect(chips(page)).toHaveCount(2);
  await expect(chips(page).filter({ hasText: 'notes.pdf' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.qaCopied)).toEqual(['notes.pdf']);
  await page.getByRole('textbox', { name: 'Message Claude' }).fill('Look at these');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => page.evaluate(() => window.qaSent.length)).toBe(1);
  const sent = await page.evaluate(() => window.qaSent[0]);
  expect(sent.text).toBe('Look at these\n/repo/.pane/files/notes.pdf');
  expect(sent.images).toEqual([{ mimeType: 'image/png', data: PNG }]);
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

// T-200: New Session hands a first message with files to the new Session's chat, which attaches
// them as dropped ones and sends the message by itself once every copy has landed.
test('a first message handed over with files waits for every copy, then sends once with its image and path', async ({ page }) => {
  await open(page, 'files=1&holdCopies=1');
  await page.evaluate(() => window.qaHandOver('Read the spec and look at the screen', [{ name: 'screen.png', type: 'image/png' }, { name: 'spec.pdf', type: 'application/pdf' }]));
  await expect(chips(page)).toHaveCount(2);
  await expect(chips(page).filter({ hasText: 'spec.pdf' })).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toHaveValue('Read the spec and look at the screen');
  // Still copying: nothing goes, however long that takes.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.qaSent.length)).toBe(0);
  await page.evaluate(() => window.qaReleaseCopies?.());
  await expect.poll(() => page.evaluate(() => window.qaSent.length)).toBe(1);
  const sent = await page.evaluate(() => window.qaSent[0]);
  expect(sent.text).toBe('Read the spec and look at the screen\n/repo/.pane/files/spec.pdf');
  expect(sent.images).toHaveLength(1);
  expect(sent.images?.[0].mimeType).toBe('image/png');
  await expect(chips(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.qaSent.length)).toBe(1);
});

// The desktop app's development build mounts the chat twice (StrictMode), as a redraw does: a
// first message waiting for it still goes, once, with its files (T-200 QA).
test('a first message handed over with files before its chat shows still sends once', async ({ page }) => {
  await open(page, 'files=1&holdCopies=1');
  await page.evaluate(() => window.qaHandOverAway('Read the spec', [{ name: 'spec.pdf', type: 'application/pdf' }]));
  await expect(chips(page)).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toHaveValue('Read the spec');
  await page.evaluate(() => window.qaReleaseCopies?.());
  await expect.poll(() => page.evaluate(() => window.qaSent.length)).toBe(1);
  expect((await page.evaluate(() => window.qaSent[0])).text).toBe('Read the spec\n/repo/.pane/files/spec.pdf');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.qaSent.length)).toBe(1);
  await expect(page.getByTestId('chat-draft-note')).toHaveCount(0);
});

test('a handed-over first message whose file could not be copied stays unsent, with why', async ({ page }) => {
  await open(page, 'files=1');
  await page.evaluate(() => window.qaHandOver('Summarize these', [{ name: 'fail.csv', type: 'text/csv' }, { name: 'ok.txt', type: 'text/plain' }]));
  await expect(page.locator('.chat-attach-alert')).toContainText("fail.csv was not attached: it could not be copied to the chat's machine (the host is offline).");
  await expect(page.getByTestId('chat-draft-note')).toContainText('Not sent: fail.csv could not be attached. Your message waits here with the rest');
  await expect(chips(page)).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'Message Claude' })).toHaveValue('Summarize these');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.qaSent.length)).toBe(0);
  // The person sends it as it is now.
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => page.evaluate(() => window.qaSent.length)).toBe(1);
  expect(await page.evaluate(() => window.qaSent[0].text)).toBe('Summarize these\n/repo/.pane/files/ok.txt');
});

// Copies that outlast the send window wait quietly: the chat re-renders when they land, not in a loop meanwhile (T-202 review).
test('a handed-over message whose copies outlast its send window does not re-render the chat while it waits', async ({ page }) => {
  await open(page, 'files=1&holdCopies=1');
  await page.evaluate(() => window.qaHandOver('Read the spec', [{ name: 'spec.pdf', type: 'application/pdf' }], Date.now() + 200));
  await expect(chips(page).filter({ hasText: 'spec.pdf' })).toHaveAttribute('aria-busy', 'true');
  await page.waitForTimeout(500);
  const before = await page.evaluate(() => window.qaCommits);
  await page.waitForTimeout(1000);
  const during = await page.evaluate(() => window.qaCommits) - before;
  expect(during, 'chat commits in one second while the copy is held').toBeLessThan(10);
  expect(await page.evaluate(() => window.qaSent.length)).toBe(0);
});

// A chat that shows another tab without remounting never sends the first tab's waiting message there (T-202 review).
test('a handed-over message never goes to another tab the same chat shows next', async ({ page }) => {
  await open(page, 'files=1&holdCopies=1');
  await page.evaluate(() => window.qaHandOver('For the first tab', [{ name: 'spec.pdf', type: 'application/pdf' }]));
  await expect(chips(page).filter({ hasText: 'spec.pdf' })).toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => window.qaShowPanel('other-tab'));
  await page.evaluate(() => window.qaReleaseCopies?.());
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => window.qaSentTo)).not.toContain('other-tab');
});

test('a file dropped beside a handed-over one does not stand in for it when that one is removed', async ({ page }) => {
  await open(page, 'files=1&holdCopies=1');
  await page.evaluate(() => window.qaHandOver('Check these', [{ name: 'big.zip', type: 'application/zip' }]));
  await expect(chips(page).filter({ hasText: 'big.zip' })).toHaveAttribute('aria-busy', 'true');
  await drop(page, [{ name: 'extra.txt', type: 'text/plain' }]);
  await chips(page).filter({ hasText: 'big.zip' }).getByRole('button', { name: 'Remove attachment' }).click();
  await page.evaluate(() => window.qaReleaseCopies?.());
  await expect(page.getByTestId('chat-draft-note')).toContainText('Not sent');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.qaSent.length)).toBe(0);
});

// A chat redrawn while its handed files copy keeps the message unsent and says why (T-202 review).
test('a chat redrawn while its handed-over files copy shows why the message waits', async ({ page }) => {
  await open(page, 'files=1&holdCopies=1');
  await page.evaluate(() => window.qaHandOver('Read the spec', [{ name: 'spec.pdf', type: 'application/pdf' }]));
  await expect(chips(page).filter({ hasText: 'spec.pdf' })).toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => window.qaRedraw());
  await expect(page.getByTestId('chat-draft-note')).toContainText('the chat was redrawn before it could send');
  await page.evaluate(() => window.qaReleaseCopies?.());
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.qaSent.length)).toBe(0);
});

test('removing a handed-over file while it copies leaves the message unsent, to send as it is', async ({ page }) => {
  await open(page, 'files=1&holdCopies=1');
  await page.evaluate(() => window.qaHandOver('Check this', [{ name: 'big.zip', type: 'application/zip' }]));
  await expect(chips(page).filter({ hasText: 'big.zip' })).toHaveAttribute('aria-busy', 'true');
  await chips(page).getByRole('button', { name: 'Remove attachment' }).click();
  await expect(page.getByTestId('chat-draft-note')).toContainText('Not sent: a file was removed before it was attached.');
  await page.evaluate(() => window.qaReleaseCopies?.());
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.qaSent.length)).toBe(0);
});
