import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window { approvalPolishTest: { commands: () => Array<{ type: string; id?: string; answer?: { picks?: string[]; text?: string } }>; invokes: () => Array<{ channel: string; args: unknown[]; machineId?: string }>; finishCopies: () => void; error: () => { title: string; error?: string } | null } }
}

const commands = (page: Page) => page.evaluate(() => window.approvalPolishTest.commands());
const invokes = (page: Page) => page.evaluate(() => window.approvalPolishTest.invokes());
/** Opens one of the card's files, listed in its Files tab. */
const openFile = async (page: Page, name: string) => {
  await page.getByRole('tab', { name: /^Files/ }).click();
  await page.getByTestId('approval-reference').filter({ hasText: name }).click();
};
const box = (page: Page) => page.getByTestId('approval-reply-box');
const paste = (page: Page, name: string) => box(page).evaluate((element, fileName) => {
  const data = new DataTransfer();
  data.items.add(new File(['png bytes'], fileName, { type: 'image/png' }));
  element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}, name);

/** What a paste of text does, with the files the clipboard also held; whether the browser still puts the text in. */
const pasteWith = (page: Page, text: string, files: Array<{ name: string; type: string }>) => box(page).evaluate((element, [words, held]) => {
  const data = new DataTransfer();
  if (words) data.setData('text/plain', words);
  for (const { name, type } of held) data.items.add(new File(['bytes'], name, { type }));
  return element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}, [text, files] as const);

test.describe('the approval reply box is the chat composer (T-152)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/renderer-tests/approval-polish.html');
    await expect(page.getByTestId('approval-title')).toContainText('Q-30');
  });

  test('bullet lists continue on Enter, indent on Tab, and end on an empty bullet', async ({ page }) => {
    await box(page).click();
    await page.keyboard.type('- first');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second');
    await page.keyboard.press('Tab');
    await expect(box(page)).toHaveValue('- first\n  - second');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(box(page)).toHaveValue('- first\n  - second\n');
  });

  test('grows with what is typed', async ({ page }) => {
    const before = await box(page).evaluate((element) => element.clientHeight);
    await box(page).fill('one\ntwo\nthree\nfour\nfive');
    await expect.poll(() => box(page).evaluate((element) => element.clientHeight)).toBeGreaterThan(before * 3);
  });

  test('a pasted file attaches, is copied to the asking Pane, and its path goes with the reply', async ({ page }) => {
    await box(page).fill('Use this screenshot');
    await box(page).evaluate((element) => {
      const data = new DataTransfer();
      data.items.add(new File(['png bytes'], 'shot.png', { type: 'image/png' }));
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(page.getByTestId('approval-attachment')).toHaveText(/shot\.png/);
    await expect(page.getByTestId('approval-attachment')).toHaveAttribute('aria-busy', 'false');
    const start = (await invokes(page)).find((call) => call.channel === 'terminal:upload-start');
    expect(start).toMatchObject({ machineId: 'local', args: [{ sessionId: 'pane-approvals', fileName: 'shot.png', keepName: true }] });
    await page.getByTestId('approval-send').click();
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q30', answer: { picks: [''], text: 'Use this screenshot\n/Users/you/repos/app/worktrees/approvals/.pane/uploads/shot.png' }, version: 1 }]);
  });

  test('an approval from another machine takes files: the + shows, and a pasted image is copied to the asking Pane on that machine', async ({ page }) => {
    await page.goto('/renderer-tests/approval-polish.html?remote');
    await expect(page.getByTestId('approval-attach')).toBeVisible();
    await box(page).fill('A more normal example');
    await paste(page, 'shot.png');
    await expect(page.getByTestId('approval-attachment')).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByTestId('approval-attachment')).toHaveAttribute('data-kind', 'image');
    // The chat composer's preview: the image itself, once its object URL is made.
    await expect(page.getByTestId('approval-attachment').locator('img.chat-attachment-preview')).toBeVisible();
    await expect(page.getByTestId('approval-attach-problems')).toHaveCount(0);
    const start = (await invokes(page)).find((call) => call.channel === 'terminal:upload-start');
    expect(start).toMatchObject({ machineId: 'studio-mac', args: [{ sessionId: 'pane-approvals', fileName: 'shot.png', keepName: true }] });
    await page.getByTestId('approval-send').click();
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q30', answer: { picks: [''], text: 'A more normal example\n/Users/you/repos/app/worktrees/approvals/.pane/uploads/shot.png' }, version: 1 }]);
  });

  test('a copy that finishes while a file is open is attached on coming back to Decide (F-1)', async ({ page }) => {
    await page.goto('/renderer-tests/approval-polish.html?slowcopy');
    await box(page).fill('See attached');
    await paste(page, 'shot.png');
    await expect(page.getByTestId('approval-attachment')).toHaveAttribute('aria-busy', 'true');
    await openFile(page, 'plan.md');
    await page.evaluate(() => window.approvalPolishTest.finishCopies());
    await page.getByRole('tab', { name: 'Decide' }).click();
    await expect(page.getByTestId('approval-attachment')).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByTestId('approval-send')).toBeEnabled();
    await page.getByTestId('approval-send').click();
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q30', answer: { picks: [''], text: 'See attached\n/Users/you/repos/app/worktrees/approvals/.pane/uploads/shot.png' }, version: 1 }]);
  });

  test('a dropped file attaches; the + button opens the file picker', async ({ page }) => {
    const data = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['notes'], 'notes.md', { type: 'text/markdown' }));
      return transfer;
    });
    const target = page.getByTestId('approval-qa');
    await target.dispatchEvent('dragenter', { dataTransfer: data });
    await expect(page.getByText('Drop to attach')).toBeVisible();
    await target.dispatchEvent('drop', { dataTransfer: data });
    await expect(page.getByText('Drop to attach')).toHaveCount(0);
    await expect(page.getByTestId('approval-attachment')).toHaveText(/notes\.md/);
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('approval-attach').click();
    expect((await chooser).isMultiple()).toBe(true);
  });

  test('a paste of text with a picture of it keeps the text; a screenshot or a copied file attaches', async ({ page }) => {
    const attached = page.getByTestId('approval-attachment');
    expect(await pasteWith(page, 'Price\tStock\n12\t4', [{ name: 'image.png', type: 'image/png' }])).toBe(true);
    await expect(attached).toHaveCount(0);
    expect(await pasteWith(page, '', [{ name: 'image.png', type: 'image/png' }])).toBe(false);
    await expect(attached).toHaveCount(1);
    expect(await pasteWith(page, 'gift card.png', [{ name: 'gift card.png', type: 'image/png' }])).toBe(false);
    await expect(attached).toHaveCount(2);
    expect(await pasteWith(page, 'plan.pdf', [{ name: 'plan.pdf', type: 'application/pdf' }])).toBe(false);
    await expect(attached).toHaveCount(3);
  });

  test('a removed attachment does not go with the reply', async ({ page }) => {
    await box(page).evaluate((element) => {
      const data = new DataTransfer();
      data.items.add(new File(['x'], 'drop-me.txt', { type: 'text/plain' }));
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.getByRole('button', { name: 'Remove drop-me.txt' }).click();
    await expect(page.getByTestId('approval-attachment')).toHaveCount(0);
    await box(page).fill('no files');
    await page.getByTestId('approval-send').click();
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q30', answer: { picks: [''], text: 'no files' }, version: 1 }]);
  });
});

test.describe('right-click on an approval’s file (T-153)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/renderer-tests/approval-polish.html');
  });

  test('a page tab: Copy URL, Refresh, Open in browser, Open in a Pane tab', async ({ page }) => {
    await openFile(page, 'PR #1800');
    await page.getByTestId('approval-reference').filter({ hasText: 'PR #1800' }).click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'PR #1800 actions' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Copy URL', 'Refresh', 'Open in browser', 'Open in a Pane tab']);
    await menu.getByRole('menuitem', { name: 'Open in a Pane tab' }).click();
    expect((await invokes(page)).find((call) => call.channel === 'runpane:panels:open')?.args[0]).toEqual({ paneId: 'pane-approvals', url: 'https://github.com/greenfield-inc/Pane/pull/1800', placement: 'split', source: 'user' });
  });

  test('a file tab: Copy path, Reveal, Open in a Pane tab', async ({ page }) => {
    await openFile(page, 'plan.md');
    await page.getByTestId('approval-reference').filter({ hasText: 'plan.md' }).click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'plan.md actions' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Copy path', /^(Reveal in Finder|Show in Explorer|Show in folder)$/, 'Open in a Pane tab']);
    await menu.getByRole('menuitem', { name: /Reveal in Finder|Show in/ }).click();
    expect((await invokes(page)).find((call) => call.channel === 'app:showItemInFolder')?.args).toEqual(['/Users/you/repos/app/worktrees/approvals/plan.md', 'pane-approvals']);
  });

  test('a Reveal that fails says why, though main answered rather than threw (F-3)', async ({ page }) => {
    await page.goto('/renderer-tests/approval-polish.html?revealfails');
    await openFile(page, 'plan.md');
    await page.getByTestId('approval-reference').filter({ hasText: 'plan.md' }).click({ button: 'right' });
    await page.getByRole('menu', { name: 'plan.md actions' }).getByRole('menuitem', { name: /Reveal in Finder|Show in/ }).click();
    await expect.poll(() => page.evaluate(() => window.approvalPolishTest.error())).toMatchObject({ title: 'Could not show the file', error: 'plan.md is no longer at that path.' });
  });
});

test('a to-do review card: the summary as its subtitle, and every file counted in Files (T-154)', async ({ page }) => {
  await page.goto('/renderer-tests/approval-polish.html?card=review');
  await expect(page.locator('[data-review-part="headline"]')).toHaveText(/^Switching to another Mac’s chat Sessions is now instant/);
  await expect(page.locator('[data-review-part="try"]')).toHaveText(/^Try it: on build 13/);
  await expect(page.locator('[data-review-part="accept"]')).toHaveText(/^Accept means: the last three PRs merge in order/);
  await expect(page.getByRole('tab', { name: /^Files\s*89$/ })).toBeVisible();
  await page.getByRole('tab', { name: /^Files/ }).click();
  await expect(page.getByTestId('approval-reference')).toHaveCount(5);
  await expect(page.getByTestId('approval-references-more')).toHaveText('+84 more');
});

test.describe('after the last approval (T-156)', () => {
  test('Send goes straight back to where you were, with a toast saying what went to whom', async ({ page }) => {
    await page.goto('/renderer-tests/approval-polish.html?surface=session');
    await page.getByRole('radio', { name: /Write it/ }).click();
    await page.getByTestId('approval-send').click();
    await expect(page.getByTestId('approval-column')).toHaveCount(0);
    await expect(page.getByText('All caught up')).toHaveCount(0);
    await expect(page.getByTestId('file-tab')).toBeVisible();
    const toast = page.getByTestId('approval-sent-toast');
    await expect(toast).toHaveText(/Sent “Write it” to Session: Omni Chat \+ MMS/);
    // It fades out on its own.
    await expect(toast).toHaveCount(0, { timeout: 8000 });
  });

  test('Undo on the toast takes the answer back and shows the approval again', async ({ page }) => {
    await page.goto('/renderer-tests/approval-polish.html?surface=session');
    await page.getByRole('radio', { name: /Write it/ }).click();
    await page.getByTestId('approval-send').click();
    await page.getByTestId('approval-sent-toast-undo').click();
    await expect(page.getByTestId('approval-sent-toast')).toHaveCount(0);
    await expect(page.getByTestId('approval-title')).toHaveText('Q-41: Write the scrolling explainer as an HTML page?');
    expect((await commands(page)).map((command) => command.type)).toEqual(['answer', 'undo']);
  });
});
