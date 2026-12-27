import { expect, test, type Page } from '@playwright/test';
import type { ApprovalTalkTest } from '../../frontend/renderer-tests/approval-comments';

declare global {
  interface Window { approvalTalkTest: ApprovalTalkTest }
}

// Files sent with a comment, on the real Approvals screen: chips under its words, pictures full screen.
const sent = (name: string) => `/home/mara/.pane/files/pane-1_1766850000000_ab12cd/${name}`;
const chips = (page: Page) => page.getByTestId('comment-file');
const chip = (page: Page, name: string) => chips(page).filter({ hasText: name });
const viewer = (page: Page) => page.getByTestId('approval-image-viewer');

async function open(page: Page, text: string, next = {}) {
  await page.goto('/renderer-tests/approval-comments.html');
  await page.getByTestId('approvals-row').filter({ hasText: /Two looks/ }).click();
  // Pictures of three widths, so the test can tell which one is up.
  await page.evaluate(({ dir }) => {
    const picture = (width: number) => {
      const canvas = Object.assign(document.createElement('canvas'), { width, height: 60 });
      canvas.getContext('2d')!.fillRect(0, 0, width, 60);
      return { kind: 'image' as const, dataUrl: canvas.toDataURL('image/png') };
    };
    window.approvalTalkTest.pictures({
      [`${dir}one.png`]: picture(101), [`${dir}two.png`]: picture(102), [`${dir}three.png`]: picture(103),
      [`${dir}gone.png`]: { kind: 'missing', message: 'gone.png was deleted.', deleted: true },
      [`${dir}away.png`]: { error: 'studio-mac did not answer.' },
      [`${dir}older.png`]: { error: 'Error invoking remote method \'machines:read\': Error [ERR_HOST_OUTDATED]: studio-mac runs an older Pane.' },
    });
  }, { dir: sent('') });
  await page.evaluate(({ words, more }) => window.approvalTalkTest.say('looks', { text: words, state: 'delivered' }, more), { words: text, more: next });
}
const shownWidth = (page: Page) => viewer(page).getByTestId('approval-image-shown').evaluate((img: HTMLImageElement) => img.naturalWidth);

test('a comment shows its words and a chip per file, never a path', async ({ page }) => {
  await open(page, `Like these two.\n${sent('one.png')}\n${sent('brief.pdf')}`);
  await expect(page.getByTestId('approval-said')).toContainText('Like these two.');
  await expect(chips(page)).toHaveCount(2);
  await expect(chip(page, 'one.png').locator('img')).toBeVisible();
  await expect(page.getByTestId('approval-said')).not.toContainText('/home/mara');
  // Pane has nothing to open a PDF from a comment with, so its chip isn't a button.
  await expect(chip(page, 'brief.pdf')).toHaveJSProperty('tagName', 'SPAN');
  expect(await page.evaluate(() => window.approvalTalkTest.reads())).toEqual([['notify:comment-image', 'looks', sent('one.png'), { small: true }]]);
});

test('click opens a picture full screen, the arrows walk that comment’s pictures, Esc gives focus back', async ({ page }) => {
  await open(page, `${sent('one.png')}\n${sent('gone.png')}\n${sent('brief.pdf')}\n${sent('two.png')}\n${sent('three.png')}`);
  await expect(chip(page, 'three.png').locator('img')).toBeVisible();
  await chip(page, 'two.png').click();
  await expect(viewer(page)).toBeVisible();
  await expect.poll(() => shownWidth(page)).toBe(102);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => shownWidth(page)).toBe(103);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => shownWidth(page)).toBe(101);
  await page.keyboard.press('Escape');
  await expect(viewer(page)).toHaveCount(0);
  await expect(chip(page, 'two.png')).toBeFocused();
  // Enter on the chip opens it too, and doesn't submit the approval.
  await page.keyboard.press('Enter');
  await expect.poll(() => shownWidth(page)).toBe(102);
  expect(await page.evaluate(() => window.approvalTalkTest.commands())).toEqual([]);
});

test('a picture that can’t be shown keeps its chip and says why', async ({ page }) => {
  await open(page, `${sent('gone.png')}\n${sent('away.png')}\n${sent('older.png')}`, { machine: 'studio-mac' });
  await expect(chip(page, 'gone.png')).toContainText('Deleted');
  await expect(chip(page, 'away.png')).toContainText('studio-mac is offline');
  await expect(chip(page, 'older.png')).toHaveText('older.png');
  await expect(page.locator('button[data-testid="comment-file"]')).toHaveCount(0);
});

test('a comment the agent answered, with no words, is only its chips', async ({ page }) => {
  await open(page, sent('one.png'));
  await page.evaluate((text) => {
    window.approvalTalkTest.say('looks', { text: 'Two across fits better.', by: 'Claude' });
    window.approvalTalkTest.change('looks', { version: 2, revision: { at: Date.now(), by: 'Claude', asked: text, replied: text, whatChanged: ['Two across fits better.'] } });
  }, sent('one.png'));
  await expect(chip(page, 'one.png').first().locator('img')).toBeVisible();
  await expect(page.getByTestId('approval-said').locator('p').filter({ hasNotText: /^You/ })).toHaveCount(0);
});

test('a finished approval shows the files sent with its answer, and the lines that quote it show no path', async ({ page }) => {
  await open(page, 'Earlier words');
  const answer = `Plain color · List — "Like these\n${sent('one.png')}\n${sent('two.png')}"`;
  await page.evaluate((text) => window.approvalTalkTest.change('looks', { state: 'answered', resolvedAt: Date.now(), answerSummary: text, answeredBy: { by: 'you' }, delivered: { via: 'tab', at: Date.now() } }), answer);
  await page.getByRole('tab', { name: /Done today/ }).click();
  const row = page.getByTestId('approvals-row').filter({ hasText: /Two looks/ });
  await expect(row.getByTestId('approvals-row-receipt')).toHaveText('→ Plain color · List — "Like these" · Answered by you');
  await row.click();
  const card = page.locator('[data-notify-view="answered"]');
  await expect(card.getByTestId('notify-receipt')).toContainText('Plain color · List — "Like these" · Answered by you');
  await expect(card.getByTestId('comment-file')).toHaveText(['one.png', 'two.png']);
  await expect(chip(page, 'two.png').locator('img')).toBeVisible();
  await chip(page, 'one.png').click();
  await expect.poll(() => shownWidth(page)).toBe(101);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => shownWidth(page)).toBe(102);
  await page.keyboard.press('Escape');
  await expect(chip(page, 'one.png')).toBeFocused();
  // An answer that is only a file is quoted by the file's name.
  await page.evaluate((text) => window.approvalTalkTest.change('looks', { answerSummary: text, reply: { id: 'r1', text, at: Date.now(), state: 'answer' } }), sent('one.png'));
  await expect(card.getByTestId('notify-receipt')).toContainText('one.png · Answered by you');
  await expect(page.getByTestId('approval-reply-line')).toHaveText('Taken as your answer: “one.png”');
  await expect(chips(page)).toHaveCount(1);
  await expect(page.locator('body')).not.toContainText('/home/mara');
});

test('a comment on its way shows its picture before its computer could be asked for it', async ({ page }) => {
  await open(page, 'Earlier words', { source: { name: 'Session: Checkout redesign', agent: 'Claude', panelId: 'orch', paneId: 'sp' } });
  await page.evaluate(() => window.approvalTalkTest.hold());
  await page.locator('input[type="file"]').setInputFiles({ name: 'sent.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64') });
  const box = page.getByTestId('approval-reply-box');
  await expect(box).toBeEnabled();
  await box.fill('This one');
  await box.press('Enter');
  const said = page.getByTestId('approval-said').filter({ hasText: 'This one' });
  await expect(said.getByTestId('comment-file').locator('img')).toBeVisible();
  await expect(page.getByTestId('approval-talk-status')).toContainText('Sending');
  await said.getByTestId('comment-file').click();
  await expect.poll(() => shownWidth(page)).toBe(1);
  expect(await page.evaluate(() => window.approvalTalkTest.reads())).toEqual([]);
});
