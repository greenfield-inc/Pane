import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window { approvalKeysTest: { commands: () => Array<{ type: string; id?: string; answer?: { picks?: string[]; text?: string } }>; run: (id: string) => void; view: () => string } }
}

// The chip names the key as the platform writes it: ⇧↩ on macOS, Shift+Enter elsewhere.
const RECOMMENDED_PICKS = /^Recommended · (⇧↩|Shift\+Enter) picks$/;
const commands = (page: Page) => page.evaluate(() => window.approvalKeysTest.commands());
const question = (page: Page, at: number) => page.getByTestId('approval-question').nth(at);
const option = (page: Page, at: number, label: string) => question(page, at).getByRole('radio', { name: label });
/** Both recommended options are picked, and nothing was sent (D-13). */
async function expectRecommendedPicked(page: Page) {
  await expect(option(page, 0, '⌘/ everywhere Recommended')).toHaveAttribute('aria-checked', 'true');
  await expect(option(page, 1, 'Yes, a small dot Recommended')).toHaveAttribute('aria-checked', 'true');
  expect(await commands(page)).toEqual([]);
}

test.describe('the approval column (D-381)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/renderer-tests/approval-keys.html?surface=column');
    await expect(page.getByTestId('approval-pager')).toHaveText('1 of 2');
  });

  test('each question is one Tab stop: ↑↓ move and pick, Tab goes to the next question, then the reply box', async ({ page }) => {
    // Nothing is picked at first (D-385), so the first option is the group's one stop.
    await expect(question(page, 0).getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(option(page, 0, '⌘/ everywhere Recommended')).toHaveAttribute('tabindex', '0');
    await expect(option(page, 0, 'Both')).toHaveAttribute('tabindex', '-1');
    await option(page, 0, '⌘/ everywhere Recommended').focus();
    await page.keyboard.press('ArrowDown');
    await expect(option(page, 0, '? outside text fields only')).toBeFocused();
    await expect(option(page, 0, '? outside text fields only')).toHaveAttribute('aria-checked', 'true');
    await expect(option(page, 0, '⌘/ everywhere Recommended')).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    // Wraps from the first to the last.
    await expect(option(page, 0, 'Both')).toBeFocused();
    await expect(option(page, 0, 'Both')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Tab');
    await expect(option(page, 1, 'Yes, a small dot Recommended')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('approval-reply-box')).toBeFocused();
  });

  test('Space picks the focused option and never clears it', async ({ page }) => {
    const picked = option(page, 1, 'Yes, a small dot Recommended');
    await picked.focus();
    await page.keyboard.press('Space');
    await expect(picked).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    await expect(option(page, 1, 'No marker')).toHaveAttribute('aria-checked', 'true');
    await expect(picked).toHaveAttribute('aria-checked', 'false');
  });

  test('← → on a focused option stay in the approval; with no option focused they page', async ({ page }) => {
    await option(page, 0, '⌘/ everywhere Recommended').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('approval-pager')).toHaveText('1 of 2');
    await expect(option(page, 0, '⌘/ everywhere Recommended')).toBeFocused();
    await page.getByTestId('approval-title').click();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('approval-pager')).toHaveText('2 of 2');
  });

  test('⌘↩ sends from an option, with the picks', async ({ page }) => {
    await option(page, 0, 'Both').focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab');
    await expect(option(page, 1, 'Yes, a small dot Recommended')).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q12', answer: { picks: ['Both', 'Yes, a small dot'] }, version: 1 }]);
  });

  test('⌘↩ sends once from the reply box, with the words', async ({ page }) => {
    await page.getByTestId('approval-reply-box').fill('only if undoable');
    await page.getByTestId('approval-reply-box').press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    expect((await commands(page))[0].answer?.text).toBe('only if undoable');
  });

  test('typing in the reply box and the chat composer changes nothing else; ⌘↩ in the composer is the composer\'s', async ({ page }) => {
    const box = page.getByTestId('approval-reply-box');
    await box.click();
    await page.keyboard.type('j k 1 r g');
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']) await page.keyboard.press(key);
    await expect(box).toHaveValue('j k 1 r g ');
    await expect(page.getByTestId('approval-pager')).toHaveText('1 of 2');
    await expect(question(page, 0).getByRole('radio', { checked: true })).toHaveCount(0);
    const composer = page.getByLabel('Chat composer');
    await composer.click();
    await page.keyboard.type('j k 1 r g');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(composer).toHaveValue('j k 1 r g');
    await expect(page.getByTestId('approval-pager')).toHaveText('1 of 2');
    expect(await commands(page)).toEqual([]);
  });

  test('⇧↩ picks the recommended option of each question when nothing is picked, as the chip says, and ↩ sends them (T-88)', async ({ page }) => {
    await expect(question(page, 0).getByTestId('approval-recommended')).toHaveText(RECOMMENDED_PICKS);
    // Nothing is preselected (D-385): the key is the person's choice.
    await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
    await option(page, 1, 'No marker').focus();
    await page.keyboard.press('Shift+Enter');
    await expectRecommendedPicked(page);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q12', answer: { picks: ['⌘/ everywhere', 'Yes, a small dot'] }, version: 1 }]);
  });

  test('⇧↩ does nothing special once the person picked: ⌘↩ sends their pick (T-88)', async ({ page }) => {
    await option(page, 0, 'Both').focus();
    await page.keyboard.press('Space');
    await expect(question(page, 0).getByTestId('approval-recommended')).toHaveText('Recommended');
    await page.keyboard.press('Shift+Enter');
    // Not clicked by it either: the pick stays.
    await expect(option(page, 0, 'Both')).toHaveAttribute('aria-checked', 'true');
    await page.waitForTimeout(200);
    expect(await commands(page)).toEqual([]);
  });

  test('⇧↩ never fires while typing, in the reply box or the chat composer, nor with words saved in the box (T-88)', async ({ page }) => {
    const box = page.getByTestId('approval-reply-box');
    await box.click();
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('x');
    await expect(box).toHaveValue('\nx');
    await page.getByLabel('Chat composer').click();
    await page.keyboard.press('Shift+Enter');
    // Back on an option, the words in the box are the person's own answer: ⇧↩ leaves them be.
    await option(page, 0, 'Both').focus();
    await page.keyboard.press('Shift+Enter');
    await expect(box).toHaveValue('\nx');
    await page.waitForTimeout(200);
    expect(await commands(page)).toEqual([]);
  });

  test('⇧↩ during an input method\'s composition sends nothing (T-88)', async ({ page }) => {
    await option(page, 0, 'Both').focus();
    await page.evaluate(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, isComposing: true, bubbles: true, cancelable: true })));
    await page.waitForTimeout(200);
    expect(await commands(page)).toEqual([]);
  });

  test('⇧↩ from the card itself, its Decide tab or its pager picks as the chip says (T-88)', async ({ page }) => {
    await expect(question(page, 0).getByTestId('approval-recommended')).toHaveText(RECOMMENDED_PICKS);
    await page.getByRole('tab', { name: 'Decide' }).focus();
    await page.keyboard.press('Shift+Enter');
    await expectRecommendedPicked(page);
  });

  test('⇧↩ from the card region itself picks (T-88)', async ({ page }) => {
    await page.getByTestId('approval-column').focus();
    await page.keyboard.press('Shift+Enter');
    await expectRecommendedPicked(page);
  });

  test('⇧↩ does nothing while the Close form is open, from its reason or its buttons; the chip drops the key (T-88)', async ({ page }) => {
    await page.getByTestId('approval-close-item').click();
    await expect(question(page, 0).getByTestId('approval-recommended')).toHaveText('Recommended');
    await page.keyboard.type('superseded');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Shift+Enter');
    await page.waitForTimeout(200);
    expect((await commands(page)).filter((command) => command.type === 'answer')).toEqual([]);
  });

  test('J/K move the highlight within the focused question, stop at the ends, and pick nothing (T-113)', async ({ page }) => {
    // The highlight starts on the recommended option, the group's one Tab stop.
    const first = option(page, 0, '⌘/ everywhere Recommended');
    await expect(first).toHaveAttribute('data-highlighted', 'true');
    await expect(first).toHaveAttribute('tabindex', '0');
    await page.getByTestId('approval-title').click();
    await page.keyboard.press('j');
    await expect(option(page, 0, '? outside text fields only')).toBeFocused();
    await expect(option(page, 0, '? outside text fields only')).toHaveAttribute('data-highlighted', 'true');
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    // Stops at the last.
    await expect(option(page, 0, 'Both')).toBeFocused();
    await page.keyboard.press('k');
    await page.keyboard.press('k');
    await page.keyboard.press('k');
    // Stops at the first.
    await expect(first).toBeFocused();
    await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
    // Tab moves to the next question, where J/K are its own.
    await page.keyboard.press('Tab');
    await expect(option(page, 1, 'Yes, a small dot Recommended')).toBeFocused();
    await page.keyboard.press('j');
    await expect(option(page, 1, 'No marker')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(first).toBeFocused();
    expect(await commands(page)).toEqual([]);
  });

  test('Enter picks the option with focus, and sends only once every question has a pick (D-13)', async ({ page }) => {
    await option(page, 0, '⌘/ everywhere Recommended').focus();
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    // Question 2 has no pick yet, and its highlighted option never stands in for one.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    await expect(option(page, 0, '? outside text fields only')).toHaveAttribute('aria-checked', 'true');
    await expect(option(page, 1, 'No marker')).toHaveAttribute('aria-checked', 'true');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q12', answer: { picks: ['? outside text fields only', 'No marker'] }, version: 1 }]);
  });

  // Review F-2: a highlight isn't a pick, so it never joins a typed reply.
  test('with a reply typed, Enter on an option picks it, and the next sends the words and only the person\'s own picks (T-113)', async ({ page }) => {
    await page.getByTestId('approval-reply-box').fill('only if undoable');
    await option(page, 0, '⌘/ everywhere Recommended').focus();
    await page.keyboard.press('Enter');
    await expect(option(page, 0, '⌘/ everywhere Recommended')).toHaveAttribute('aria-checked', 'true');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    const [sent] = await commands(page);
    expect(sent.answer?.text).toBe('only if undoable');
    expect((sent.answer?.picks ?? []).filter(Boolean)).toEqual(['⌘/ everywhere']);
  });

  test('J/K and Enter with ⌘ or Ctrl held do nothing of theirs (T-113)', async ({ page }) => {
    await option(page, 0, '⌘/ everywhere Recommended').focus();
    await page.keyboard.press('Control+j');
    await page.keyboard.press('Alt+k');
    await expect(option(page, 0, '⌘/ everywhere Recommended')).toBeFocused();
    await page.keyboard.press('Alt+Enter');
    await page.waitForTimeout(200);
    expect(await commands(page)).toEqual([]);
  });

  test('the hint names J, K and ↩ (T-113)', async ({ page }) => {
    await expect(page.getByTestId('approval-reply-hint')).toContainText('J K move, ↩ picks, then sends');
  });

  test('the palette\'s Next and Previous Approval page the approval shown', async ({ page }) => {
    await page.getByLabel('Chat composer').click();
    await page.evaluate(() => window.approvalKeysTest.run('next-approval'));
    await expect(page.getByTestId('approval-pager')).toHaveText('2 of 2');
    await page.evaluate(() => window.approvalKeysTest.run('previous-approval'));
    await expect(page.getByTestId('approval-pager')).toHaveText('1 of 2');
  });

  test('Send and the pager name their keys in tooltips', async ({ page }) => {
    await page.getByTestId('approval-send').hover();
    await expect(page.getByTestId('approval-key-tip').filter({ hasText: 'Send' })).toBeVisible();
    await expect(page.getByTestId('approval-key-tip').filter({ hasText: 'Send' })).toContainText(/↩|Enter/);
    await page.getByRole('button', { name: 'Next approval' }).hover();
    await expect(page.getByTestId('approval-key-tip').filter({ hasText: 'Next approval' })).toContainText('→');
  });
});

test.describe('the Approvals screen (D-381)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto('/renderer-tests/approval-keys.html?surface=screen');
    await expect(page.getByTestId('approvals-row')).toHaveCount(3);
  });

  const row = (page: Page, at: number) => page.getByTestId('approvals-row').nth(at);

  test('the list is one Tab stop; ↑↓ move and the approval follows; ↩ goes in, Esc comes back', async ({ page }) => {
    await expect(row(page, 0)).toHaveAttribute('tabindex', '0');
    await expect(row(page, 1)).toHaveAttribute('tabindex', '-1');
    await row(page, 0).focus();
    await page.keyboard.press('ArrowDown');
    await expect(row(page, 1)).toBeFocused();
    await expect(row(page, 1)).toHaveAttribute('aria-current', 'true');
    const id = await row(page, 1).getAttribute('data-item-id');
    await expect(page.getByTestId('approvals-beside').getByTestId('approval-column')).toHaveAttribute('data-item-id', id ?? '');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('approvals-beside').getByRole('radio').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(row(page, 1)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(row(page, 0)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('approvals-beside').getByRole('radio').first()).toBeFocused();
  });

  test('with the list focused, the tab keys switch Waiting and Done today; in the approval they walk its tabs', async ({ page }) => {
    await row(page, 0).focus();
    await page.keyboard.press('ControlOrMeta+Alt+BracketRight');
    await expect(page.getByRole('tab', { name: /Done today/ })).toHaveAttribute('aria-selected', 'true');
    // Focus stays in the list, on the Done today list's row.
    await expect(row(page, 0)).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Alt+BracketLeft');
    await expect(page.getByRole('tab', { name: /Waiting/ })).toHaveAttribute('aria-selected', 'true');
    await expect(row(page, 0)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('approvals-beside').getByRole('radio').first()).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Alt+BracketRight');
    await expect(page.getByRole('tab', { name: 'Explainer' })).toHaveAttribute('aria-selected', 'true');
    // Focus moves to the tab shown, out of the Explainer's frame, so the next tab key still reaches Pane.
    await expect(page.getByRole('tab', { name: 'Explainer' })).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Alt+BracketLeft');
    await expect(page.getByRole('tab', { name: 'Decide' })).toHaveAttribute('aria-selected', 'true');
  });

  test('Group by is a Tab stop with an arrow-key menu', async ({ page }) => {
    await page.getByTestId('approvals-sort').focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menu', { name: 'Group by' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu', { name: 'Group by' })).toHaveCount(0);
  });

  test('the palette\'s Group By opens the menu; ⇧⌘A closes Approvals', async ({ page }) => {
    await page.evaluate(() => window.approvalKeysTest.run('approvals-group-by'));
    await expect(page.getByRole('menu', { name: 'Group by' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu', { name: 'Group by' })).toHaveCount(0);
    expect(await page.evaluate(() => window.approvalKeysTest.view())).toBe('notify');
    await row(page, 0).focus();
    await page.keyboard.press('ControlOrMeta+Shift+KeyA');
    await expect.poll(() => page.evaluate(() => window.approvalKeysTest.view())).not.toBe('notify');
  });

  test('typing in the reply box takes no list keys', async ({ page }) => {
    const box = page.getByTestId('approval-reply-box');
    await box.click();
    await page.keyboard.type('j k 1 r g');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(box).toHaveValue('j k 1 r g');
    await expect(box).toBeFocused();
    await expect(row(page, 0)).toHaveAttribute('aria-current', 'true');
  });
});

test.describe('a Session chat\'s approval key (D-381)', () => {
  /** ⌥⌘A on macOS; Ctrl+K, then Ctrl+A elsewhere (Ctrl+Alt+A is AltGr on many layouts). */
  async function openSessionApprovalKey(page: Page) {
    if (await page.evaluate(() => navigator.platform.toUpperCase().includes('MAC'))) {
      await page.keyboard.press('Meta+Alt+KeyA');
      return;
    }
    await page.keyboard.press('Control+KeyK');
    await page.keyboard.press('Control+KeyA');
  }

  test('opens the Session\'s approval on its first question, and pressed again goes back to the chat with the draft kept', async ({ page }) => {
    await page.goto('/renderer-tests/approval-keys.html?surface=session');
    const composer = page.getByLabel('Chat composer');
    await composer.click();
    await page.keyboard.type('a half-written reply');
    await expect(page.getByTestId('approval-column')).toHaveCount(0);

    await openSessionApprovalKey(page);
    const column = page.getByTestId('approval-column');
    await expect(column).toBeVisible();
    // The newest waiting approval opens (T-88), with focus on its first question's option.
    await expect(page.getByTestId('approval-title')).toHaveText('Q-12: Which key opens the keyboard shortcut sheet?');
    await expect(column.getByRole('radio').first()).toBeFocused();

    await openSessionApprovalKey(page);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue('a half-written reply');
    // The approval stays open beside the chat; the key only moved focus.
    await expect(column).toBeVisible();

    // And once more: back into the open approval.
    await openSessionApprovalKey(page);
    await expect(column.getByRole('radio').first()).toBeFocused();
  });

  test('with nothing waiting in the Session, says so and leaves focus in the chat', async ({ page }) => {
    await page.goto('/renderer-tests/approval-keys.html?surface=session&waiting=none');
    const composer = page.getByLabel('Chat composer');
    await composer.click();
    await page.keyboard.type('draft');
    await openSessionApprovalKey(page);
    await expect(page.getByTestId('key-hint')).toHaveText('Nothing in this Session is waiting on you.');
    await expect(page.getByTestId('approval-column')).toHaveCount(0);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue('draft');
  });
});

test.describe('⇧↩ with a question that has no recommendation (T-88)', () => {
  test('sends nothing and says which question to pick', async ({ page }) => {
    await page.goto('/renderer-tests/approval-keys.html?surface=column&unrecommended');
    await expect(page.getByTestId('approval-pager')).toHaveText('1 of 2');
    await expect(question(page, 0).getByTestId('approval-recommended')).toHaveText('Recommended');
    // The live region is there before the key, so the hint is announced.
    await expect(page.getByTestId('approval-reply-hint')).toHaveAttribute('role', 'status');
    await option(page, 0, '⌘/ everywhere Recommended').focus();
    await page.keyboard.press('Shift+Enter');
    await expect(page.getByTestId('approval-reply-hint')).toHaveText(/^Question 2 has no recommended option: pick an option for each question, then .+ sends\.$/);
    expect(await commands(page)).toEqual([]);
    // Picking clears the hint.
    await page.keyboard.press('Space');
    await expect(page.getByTestId('approval-reply-hint')).toHaveText(/^Pick an option/);
  });
});
