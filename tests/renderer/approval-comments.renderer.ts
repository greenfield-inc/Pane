import { expect, test, type Page } from '@playwright/test';
import type { ApprovalTalkTest } from '../../frontend/renderer-tests/approval-comments';
import type { NotifyTalkEntry, NotifyTalkStatus } from '../../shared/types/notify';

type TalkKind = NotifyTalkStatus['kind'];

declare global {
  interface Window { approvalTalkTest: ApprovalTalkTest }
}

const commands = (page: Page) => page.evaluate(() => window.approvalTalkTest.commands());
const box = (page: Page) => page.getByTestId('approval-reply-box');
const title = (page: Page) => page.getByTestId('approval-title');
const status = (page: Page) => page.getByTestId('approval-talk-status');
const open = async (page: Page, name: RegExp, query = '') => {
  await page.goto(`/renderer-tests/approval-comments.html?${query}`);
  await page.getByTestId('approvals-row').filter({ hasText: name }).click();
  await expect(title(page)).toHaveText(name);
};
/** The host's card after it took a comment. */
const commented = (page: Page, text: string) => page.evaluate((words) => window.approvalTalkTest.say('looks', { text: words, state: 'delivered' }, { talkStatus: { kind: 'working', panelId: 'orch' } }), text);

test('Return comments: the words show at once, the card stays, and the picks stay picked', async ({ page }) => {
  await open(page, /Two looks/);
  await page.getByRole('radio', { name: /Plain color/ }).click();
  await box(page).fill('Why not the grid?');
  await box(page).press('Shift+Enter');
  await expect(box(page)).toHaveValue('Why not the grid?\n');
  await box(page).press('Enter');
  await expect(page.getByTestId('approval-said')).toContainText('Why not the grid?');
  await expect(status(page)).toHaveAttribute('data-moving', 'true');
  await expect(box(page)).toHaveValue('');
  await expect(title(page)).toHaveText(/Two looks/);
  await expect(page.getByRole('radio', { name: /Plain color/ })).toBeChecked();
  expect(await commands(page)).toEqual([{ type: 'comment', id: 'looks', text: 'Why not the grid?', version: 1 }]);
});

test('a refused comment goes back into the box, before what was typed since', async ({ page }) => {
  await open(page, /Two looks/);
  await page.evaluate(() => window.approvalTalkTest.refuse(true));
  await box(page).fill('Why not the grid?');
  await box(page).press('Enter');
  await expect(box(page)).toHaveValue('');
  await box(page).fill('Or the list?');
  await expect(box(page)).toHaveValue('Why not the grid?\nOr the list?');
  await expect(page.getByTestId('approval-said')).toHaveCount(0);
});

test('Submit waits until the card shows the comment that went before it', async ({ page }) => {
  await open(page, /Merge #824/);
  await page.getByRole('radio', { name: /Merge it/ }).click();
  await box(page).fill('Is CI green?');
  await box(page).press('Enter');
  await expect(page.getByTestId('approval-said')).toContainText('Is CI green?');
  await expect(page.getByTestId('approval-submit')).toBeDisabled();
  await page.evaluate(() => window.approvalTalkTest.say('merge', { text: 'Is CI green?', state: 'delivered' }));
  await page.getByTestId('approval-submit').click();
  await expect.poll(async () => (await commands(page))[1]).toMatchObject({ type: 'comment', submit: true, picks: ['Merge it'] });
});

test('the reply comes in place: a pick stays unless its own option changed', async ({ page }) => {
  // A short window, so the talk runs past the bottom.
  await page.setViewportSize({ width: 1180, height: 640 });
  await open(page, /Two looks/);
  await page.getByRole('radio', { name: /Plain color/ }).click();
  await page.getByRole('radio', { name: /Grid, three across/ }).click();
  await box(page).fill('Why not the grid?');
  await box(page).press('Enter');
  await commented(page, 'Why not the grid?');
  await expect(status(page)).toContainText('Claude is working on it');
  await expect(status(page)).toBeInViewport();
  await page.evaluate(() => {
    const words = 'Two across fits small phones, so I changed the grid to that.';
    const questions = [
      { title: 'Which design comes first?', choices: [{ label: 'Plain color', recommended: true }, { label: 'Product photo' }] },
      { title: 'How are the designs laid out?', choices: [{ label: 'One big card', detail: 'Swipe for the rest.' }, { label: 'Grid, two across', was: 'Grid, three across', recommended: true }, { label: 'List', detail: 'Names beside pictures.' }] },
    ];
    window.approvalTalkTest.change('looks', {
      version: 2, questions, readyAgain: Date.now(), talkStatus: undefined,
      talk: [{ id: 't0', text: 'Why not the grid?', at: Date.now() - 5_000, state: 'delivered', ended: 'answered', version: 2 }],
      revision: { at: Date.now(), by: 'the Checkout redesign orchestrator', asked: 'Why not the grid?', replied: 'Why not the grid?', whatChanged: [words] },
      versions: [{ version: 1, title: 'Q-20: Two looks for the gift card page', at: Date.now() - 60_000, questions: [questions[0], { ...questions[1], choices: [questions[1].choices[0], { label: 'Grid, three across', recommended: true }, questions[1].choices[2]] }] }],
    });
  });
  await expect(page.getByTestId('approval-conversation')).toContainText('Two across fits small phones');
  await expect(page.getByTestId('approval-conversation')).toContainText('See what changed');
  await expect(page.getByText('See what changed')).toBeInViewport({ ratio: 1 });
  await expect(status(page)).toHaveCount(0);
  await expect(page.getByRole('radio', { name: /Plain color/ })).toBeChecked();
  await expect(page.getByRole('radio', { name: /Grid, two across/ })).not.toBeChecked();
});

test('⌘↩ submits the picks and the words, and moves to the next card; its reply offers the way back once', async ({ page }) => {
  await open(page, /Two looks/);
  await page.getByRole('radio', { name: /Plain color/ }).click();
  await box(page).fill('Only for new accounts');
  await box(page).press('ControlOrMeta+Enter');
  await expect.poll(() => commands(page)).toEqual([{ type: 'comment', id: 'looks', text: 'Only for new accounts', submit: true, picks: ['Plain color', ''], version: 1 }]);
  await expect(title(page)).toHaveText(/Merge #824/);
  await page.evaluate(() => window.approvalTalkTest.say('looks', { text: 'Only for new accounts', submitted: true, picks: ['Plain color', ''], state: 'delivered' }, { reply: { id: 't0', text: 'Only for new accounts', at: Date.now(), state: 'question', picks: ['Plain color', ''] } }));
  await expect(page.getByTestId('approvals-queue')).toContainText('Waiting on Claude');
  await page.evaluate(() => window.approvalTalkTest.say('looks', { text: 'Then existing cards keep the old look.', by: 'the Checkout redesign orchestrator' }, { reply: undefined, readyAgain: Date.now() }));
  await expect(title(page)).toHaveText(/Merge #824/);
  await expect(page.getByTestId('approval-replied-elsewhere')).toContainText('Claude replied on');
  // One line about the card just left, not two.
  await expect(page.getByTestId('approval-sent-before')).toHaveCount(0);
  await page.getByTestId('approval-replied-open').click();
  await expect(title(page)).toHaveText(/Two looks/);
  await expect(page.getByRole('radio', { name: /Plain color/ })).toBeChecked();
  await page.getByTestId('approvals-row').filter({ hasText: /Merge #824/ }).click();
  await expect(page.getByTestId('approval-replied-elsewhere')).toHaveCount(0);
});

test('Submit with only picks is the answer, as today; words alone need no pick', async ({ page }) => {
  await open(page, /Zoom product photos/);
  await expect(page.getByTestId('approval-submit')).toBeDisabled();
  await page.getByRole('radio', { name: /On click/ }).click();
  await page.getByTestId('approval-submit').click();
  await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'zoom', answer: { picks: ['On click'] }, version: 1 }]);
  await page.getByTestId('approvals-row').filter({ hasText: /Two looks/ }).click();
  await expect(page.getByTestId('approval-submit')).toHaveText('Submit');
  await box(page).fill('Could it be both?');
  await expect(page.getByTestId('approval-submit')).toHaveText('Submit with comment');
  await page.getByTestId('approval-submit').click();
  await expect.poll(async () => (await commands(page))[1]).toMatchObject({ type: 'comment', submit: true, text: 'Could it be both?', picks: ['', ''] });
});

test('a merge says the words are answered before the pick is acted on', async ({ page }) => {
  await open(page, /Merge #824/);
  await page.getByRole('radio', { name: /Merge it/ }).click();
  await expect(page.getByTestId('approval-reply-hint')).not.toContainText('before acting');
  await box(page).fill('Does it change any prices?');
  await expect(page.getByTestId('approval-reply-hint')).toHaveText('Submits your comment. Claude answers it before acting on “Merge it”.');
});

for (const [kind, words, moving] of [
  ['received', 'Claude has your comment', true], ['working', 'Claude is working on it', true], ['busy', 'Claude is busy with other work', false],
  ['stopped', 'Claude stopped.', false], ['limit', 'Claude is at its usage limit.', false],
] as const) {
  test(`${kind}: says what is true, and moves only while a reply is on its way`, async ({ page }) => {
    await open(page, /Two looks/);
    await page.evaluate((now) => window.approvalTalkTest.say('looks', { text: 'Why not the grid?', state: 'delivered' }, { talkStatus: { kind: now, panelId: 'orch' } }), kind);
    await expect(status(page)).toContainText(words);
    await expect(status(page)).toHaveAttribute('data-moving', String(moving));
    await expect(page.getByTestId('approval-start-agent')).toHaveCount(kind === 'stopped' ? 1 : 0);
  });
}

test('under reduced motion the indicator is still', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, /Two looks/);
  await commented(page, 'Why not the grid?');
  expect(await status(page).locator('svg').evaluate((svg) => getComputedStyle(svg).animationName)).toBe('none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await status(page).locator('svg').evaluate((svg) => getComputedStyle(svg).animationName)).toBe('chat-spin');
});

test("an older computer's card keeps its one Send", async ({ page }) => {
  await open(page, /Two looks/, 'host=older');
  await expect(page.getByTestId('approval-submit')).toHaveCount(0);
  await box(page).fill('Only for new accounts');
  await box(page).press('ControlOrMeta+Enter');
  await expect.poll(async () => (await commands(page))[0]?.type).toBe('answer');
});

test('Add a comment sits under the last options and opens in place; Submit and Close stay in the bar', async ({ page }) => {
  await open(page, /Two looks/);
  const add = page.getByTestId('approval-add-comment');
  const bar = page.getByTestId('approval-reply');
  await expect(box(page)).toHaveAttribute('placeholder', 'Add a comment');
  await expect(page.getByTestId('approval-comment')).toBeHidden();
  const [options, line] = [await page.getByRole('radiogroup').last().boundingBox(), await add.boundingBox()];
  expect(line!.y).toBeCloseTo(options!.y + options!.height, 0);
  await expect(bar.getByRole('textbox')).toHaveCount(0);
  await expect(bar.getByRole('button')).toHaveText(['Close…', 'Submit']);
  await box(page).click();
  await expect(page.getByTestId('approval-comment')).toBeVisible();
  await expect(add.getByTestId('approval-person')).toHaveText('MR');
  await box(page).fill('Why not the grid?');
  // Words keep the box open when the focus leaves it.
  await page.getByTestId('approval-title').click();
  await expect(page.getByTestId('approval-comment')).toBeVisible();
  // Close takes the words along as its note, in the bar, and Cancel brings them back.
  await page.getByTestId('approval-close-item').click();
  await expect(bar.getByRole('textbox')).toBeFocused();
  await expect(bar.getByRole('textbox')).toHaveValue('Why not the grid?');
  await expect(add).toHaveCount(0);
  await page.getByTestId('approval-close-cancel').click();
  await expect(add.getByRole('textbox')).toHaveValue('Why not the grid?');
});

test('the keyboard goes from the options to the comment box, then to Close and Submit', async ({ page }) => {
  await open(page, /Two looks/);
  await commented(page, 'Why not the grid?');
  await page.getByRole('radio', { name: /Plain color/ }).click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveAccessibleName('Add a comment');
  await page.keyboard.type('And for two designs?');
  for (let at = 0; at < 6 && !await page.getByTestId('approval-comment').evaluate((button) => button === document.activeElement); at += 1) await page.keyboard.press('Tab');
  await expect(page.getByTestId('approval-comment')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('approval-close-item')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('approval-submit')).toBeFocused();
});

test('with no git name the person is an icon', async ({ page }) => {
  await open(page, /Two looks/, 'git=none');
  await commented(page, 'Why not the grid?');
  await expect(page.getByTestId('approval-said').getByTestId('approval-person')).toHaveText('');
  await expect(page.getByTestId('approval-said').getByTestId('approval-person').locator('svg')).toBeVisible();
});

test('a long talk folds all but its last six messages', async ({ page }) => {
  await open(page, /Two looks/);
  await page.evaluate(() => {
    for (let at = 1; at <= 5; at += 1) {
      window.approvalTalkTest.say('looks', { text: `Question ${at}`, state: 'delivered' });
      window.approvalTalkTest.say('looks', { text: `Answer ${at}`, by: 'the Checkout redesign orchestrator' });
    }
  });
  const talk = page.getByTestId('approval-conversation');
  await expect(page.getByTestId('approval-conversation-earlier')).toHaveText('Show 4 earlier comments');
  await expect(talk).toContainText('Question 3');
  await expect(talk).not.toContainText('Answer 2');
  await page.getByTestId('approval-conversation-earlier').click();
  await expect(talk).toContainText('Question 1');
});

/** The agent's answer, then the person's next comment waiting on it. */
const talked = (page: Page) => page.evaluate(() => {
  window.approvalTalkTest.say('looks', { text: 'Why not the grid?', state: 'delivered' });
  window.approvalTalkTest.say('looks', { text: 'Three across is too small on a phone.', by: 'the Checkout redesign orchestrator' });
  window.approvalTalkTest.say('looks', { text: 'And two across?', state: 'delivered' }, { talkStatus: { kind: 'working', panelId: 'orch' } });
});

// Another computer's card shows the picture saved here, as the sidebar does for its Session.
for (const [where, query, face, name] of [
  ['this computer', 'profile=garden/lead', 'picture', 'Garden lead'],
  ['another computer', 'profile=garden/lead&machine', 'picture', 'Garden lead'],
  ['another computer, with no picture saved here', 'profile=garden/scout&machine', 'initials', 'Garden scout'],
] as const) {
  test(`an agent with a profile, on ${where}, talks under its name with its ${face}`, async ({ page }) => {
    await open(page, /Two looks/, query);
    await talked(page);
    const talk = page.getByTestId('approval-conversation');
    await expect(page.getByTestId('approval-answered')).toContainText(name);
    await expect(status(page)).toContainText(`${name} is working on it`);
    await expect(talk.getByTestId('profile-avatar')).toHaveCount(2);
    for (const mark of await talk.getByTestId('profile-avatar').all()) await expect(mark).toHaveAttribute('data-avatar', face);
    await expect(talk).not.toContainText('Claude');
  });
}

test('an agent with no profile keeps its own name and mark', async ({ page }) => {
  await open(page, /Two looks/);
  await talked(page);
  await expect(page.getByTestId('approval-answered')).toContainText('Claude');
  await expect(status(page)).toContainText('Claude is working on it');
  await expect(page.getByTestId('approval-conversation').getByTestId('profile-avatar')).toHaveCount(0);
});

// An approval that waits on its agent: under the list, out of the counts, until it is the person's again.
const shelf = (page: Page) => page.getByTestId('approvals-shelf');
const waitingTab = (page: Page) => page.getByRole('tab', { name: /^Waiting/ });
/** The host's card with the person's words on it, said this long ago, and what its agent does. */
const holds = (page: Page, id: string, kind: TalkKind | undefined, minutes = 0, said: Partial<NotifyTalkEntry> = {}) => page.evaluate(([card, status, age, words]) => {
  window.approvalTalkTest.change(card, { talk: [{ id: 't0', text: 'Why not the grid?', at: Date.now() - age * 60_000 - (age && 40_000), state: 'delivered', ...words }], talkStatus: status ? { kind: status, panelId: 'orch' } : undefined, readyAgain: undefined });
}, [id, kind, minutes, said] as const);

test('a comment puts the approval on the shelf and out of the count; it stays open, and the button goes on to the next', async ({ page }) => {
  await open(page, /Q-22/);
  await expect(waitingTab(page)).toContainText('3');
  await box(page).fill('Why not both?');
  await box(page).press('Enter');
  await holds(page, 'zoom', 'received');
  await expect(title(page)).toHaveText(/Q-22/);
  await expect(waitingTab(page)).toContainText('2');
  await expect(shelf(page)).toContainText('Waiting on Claude');
  await expect(shelf(page).getByTestId('approvals-row')).toContainText(/Q-22.*Claude has your comment · Checkout redesign/);
  await expect(page.getByTestId('approval-held-by')).toContainText('Waiting on Claude · now. You can still pick.');
  await expect(page.getByTestId('approval-next')).toHaveText('Next approval · 2 left');
  // A pick turns it back into Submit, and taking the pick back, into Next approval.
  await page.getByRole('radio', { name: /On click/ }).click();
  await expect(page.getByTestId('approval-submit')).toBeEnabled();
  await expect(page.getByTestId('approval-next')).toHaveCount(0);
  await page.getByRole('radio', { name: /On click/ }).click();
  await page.getByTestId('approval-next').click();
  await expect(title(page)).toHaveText(/Q-20/);
  await expect(page.getByTestId('approval-sent-before')).toContainText('Q-22 is with Claude. It comes back when it replies.');
  expect((await commands(page)).map(({ type }) => type)).toEqual(['comment']);
});

test('an approval can be answered while its agent has it', async ({ page }) => {
  await open(page, /Q-22/);
  await holds(page, 'zoom', 'working', 4);
  await page.getByRole('radio', { name: /On click/ }).click();
  await page.getByTestId('approval-submit').click();
  // The pick goes with the words the agent still has.
  await expect.poll(async () => (await commands(page))[0]).toMatchObject({ id: 'zoom' });
  await expect(title(page)).not.toHaveText(/Q-22/);
});

test('the shelf stays under the list in every sort, two rows high, and scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 560 });
  await page.goto('/renderer-tests/approval-comments.html');
  for (const id of ['looks', 'merge', 'zoom']) await holds(page, id, 'working', 3);
  await expect(page.getByTestId('approvals-shelf-count')).toHaveText('3');
  const rows = shelf(page).getByTestId('approvals-row');
  await expect(rows).toHaveCount(3);
  const list = rows.first().locator('..');
  expect(await list.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  const seen = await list.boundingBox();
  const row = await rows.first().boundingBox();
  expect(seen!.height).toBeGreaterThan(row!.height * 2);
  expect(seen!.height).toBeLessThan(row!.height * 2.5);
  await holds(page, 'merge', undefined, 0, { ended: 'silent' });
  for (const sort of ['Most recent', 'By Session', 'By project', 'Sidebar order']) {
    await page.getByTestId('approvals-sort').click();
    await page.getByRole('menuitemradio', { name: sort }).or(page.getByRole('menuitem', { name: sort })).or(page.getByRole('option', { name: sort })).first().click();
    await expect(shelf(page).getByTestId('approvals-row')).toHaveCount(2);
    await expect(waitingTab(page)).toContainText('1');
  }
});

for (const [kind, words] of [['stopped', 'Claude stopped'], ['limit', 'Claude is at its usage limit'], ['prompt', 'Claude is asking you something in its tab']] as const) {
  test(`${kind}: the approval is back and counted, in amber, and leaves the one being read alone`, async ({ page }) => {
    await open(page, /Q-21/);
    await holds(page, 'looks', 'working', 4);
    await expect(waitingTab(page)).toContainText('2');
    await box(page).fill('Half a thought');
    await box(page).press('ArrowLeft');
    await holds(page, 'looks', kind, 4);
    await expect(waitingTab(page)).toContainText('3');
    await expect(shelf(page)).toHaveCount(0);
    await expect(page.getByTestId('approvals-row').filter({ hasText: /Q-20/ }).getByTestId('approvals-row-back')).toHaveText(words);
    await expect(page.getByTestId('approval-replied-elsewhere')).toContainText(words);
    await expect(title(page)).toHaveText(/Q-21/);
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue('Half a thought');
    expect(await box(page).evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe('Half a thought'.length - 1);
    await page.getByTestId('approval-replied-open').click();
    await expect(title(page)).toHaveText(/Q-20/);
    await expect(page.getByTestId('approval-submit')).toBeDisabled();
    // What was typed on the other card is still there.
    await page.getByTestId('approvals-row').filter({ hasText: /Q-21/ }).click();
    await expect(box(page)).toHaveValue('Half a thought');
  });
}

test('after 15 minutes the wait is amber and still not counted', async ({ page }) => {
  await open(page, /Q-20/);
  await holds(page, 'looks', 'working', 26);
  await expect(waitingTab(page)).toContainText('2');
  await expect(shelf(page).getByTestId('approvals-row-held')).toContainText('No answer yet from Claude');
  await expect(page.getByTestId('approval-held-by')).toContainText('No answer yet from Claude · 26m. You can still pick.');
});

test('"thanks", read and left: back in its place in grey, with nothing said elsewhere', async ({ page }) => {
  await open(page, /Q-21/);
  await holds(page, 'looks', 'working');
  await expect(shelf(page)).toBeVisible();
  await holds(page, 'looks', undefined, 0, { ended: 'silent' });
  await expect(shelf(page)).toHaveCount(0);
  await expect(waitingTab(page)).toContainText('3');
  const back = page.getByTestId('approvals-row').filter({ hasText: /Q-20/ }).getByTestId('approvals-row-back');
  await expect(back).toHaveText('Claude read this. No reply');
  await expect(back).toHaveAttribute('data-tone', 'muted');
  await expect(page.getByTestId('approval-replied-elsewhere')).toHaveCount(0);
});

test('after a restart the wait goes on; an agent nobody can see gives the approval back', async ({ page }) => {
  await page.goto('/renderer-tests/approval-comments.html');
  // What the host sends before it has read any agent again.
  await holds(page, 'looks', undefined, 4);
  await expect(shelf(page)).toContainText('Q-20');
  await holds(page, 'looks', undefined, 16);
  await expect(shelf(page)).toHaveCount(0);
  await expect(waitingTab(page)).toContainText('3');
  await page.evaluate(() => window.approvalTalkTest.change('looks', { talk: [{ id: 't0', text: 'Why?', at: Date.now(), state: 'delivered' }], unreachable: true }));
  await expect(shelf(page)).toHaveCount(0);
});

const lines = (count: number) => Array.from({ length: count }, (_, at) => `Line ${at + 1}`).join('\n');

for (const [where, width, height] of [['desktop', 1180, 900], ['narrow', 390, 844], ['short', 1180, 480]] as const) {
  test(`every line of a pasted comment can be reached: ${where}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, /Two looks/);
    const limit = Math.max(192, 0.4 * await page.getByTestId('approval-column').evaluate((column) => column.clientHeight));
    for (const count of [7, 8, 9, 10, 12, 14, 15, 50, 400]) {
      await box(page).fill(lines(count));
      const drawn = await box(page).evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return { shown: element.clientHeight, words: element.scrollHeight, reached: element.scrollTop + element.clientHeight, overflow: getComputedStyle(element).overflowY };
      });
      expect(drawn.overflow, `${count} lines`).not.toBe('hidden');
      expect(drawn.reached, `${count} lines`).toBeCloseTo(drawn.words, 0);
      expect(drawn.shown, `${count} lines`).toBeCloseTo(Math.min(drawn.words, limit), -0.5);
      await expect(box(page)).toHaveValue(lines(count));
    }
    // The same words as the note of a close, in the bar.
    await page.getByTestId('approval-close-item').click();
    const note = page.getByTestId('approval-reply').getByRole('textbox');
    await expect(note).toHaveValue(lines(400));
    expect(await note.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollHeight - element.scrollTop - element.clientHeight;
    })).toBeCloseTo(0, 0);
  });
}

const fold = (page: Page) => page.getByTestId('approval-long-words');
const said = (page: Page) => page.getByTestId('approval-said').locator('p.whitespace-pre-wrap');
/** How many of the message's own lines are in sight, whatever the window. */
const shownLines = (page: Page) => said(page).evaluate((words) => words.parentElement!.clientHeight / 22);

test('a comment of more than eight lines shows six and opens; one slightly shorter is whole', async ({ page }) => {
  await open(page, /Two looks/);
  await commented(page, lines(8));
  await expect(said(page)).toBeVisible();
  await expect(fold(page)).toBeHidden();
  await open(page, /Two looks/);
  await commented(page, `${lines(9)}\n/home/mara/.pane/files/pane-1_1766850000000_ab12cd/brief.pdf`);
  await expect(fold(page)).toHaveText('Show all');
  await expect(fold(page)).toHaveAttribute('aria-expanded', 'false');
  expect(await shownLines(page)).toBeCloseTo(6, 0);
  // Everything is on the page either way, and what was sent along shows.
  await expect(said(page)).toHaveText(lines(9), { useInnerText: true });
  await expect(page.getByTestId('comment-file')).toBeVisible();
  await fold(page).focus();
  await page.keyboard.press('Enter');
  await expect(fold(page)).toHaveText('Show less');
  await expect(fold(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(fold(page)).toBeFocused();
  expect(await shownLines(page)).toBeCloseTo(9, 0);
  await page.keyboard.press('Space');
  await expect(fold(page)).toHaveText('Show all');
});

test('one long paragraph folds by its lines as drawn, again when the window changes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, /Two looks/);
  await commented(page, 'Keep the plain color first for people on small phones. '.repeat(10).trim());
  await expect(fold(page)).toBeVisible();
  expect(await shownLines(page)).toBeCloseTo(6, 0);
  await page.setViewportSize({ width: 1400, height: 844 });
  await expect(fold(page)).toBeHidden();
});

test('older replies fold, the newest stays open', async ({ page }) => {
  await open(page, /Two looks/);
  const long = `**Two ways**\n\n${Array.from({ length: 12 }, (_, at) => `- Step ${at + 1} with \`code\` in it`).join('\n')}`;
  await page.evaluate((words) => {
    const by = 'the Checkout redesign orchestrator';
    window.approvalTalkTest.change('looks', { talk: [{ id: 't0', text: words, by, at: Date.now() - 9_000 }, { id: 't1', text: 'And two across?', at: Date.now() - 6_000, state: 'delivered', ended: 'answered' }, { id: 't2', text: words, by, at: Date.now() - 3_000 }] });
  }, long);
  const replies = page.getByTestId('approval-answered');
  await expect(replies.nth(0).getByTestId('approval-long-words')).toHaveText('Show all');
  await expect(replies.nth(1).getByTestId('approval-long-words')).toBeHidden();
  // The cut falls between two lines.
  const [cut, fifth, sixth] = await replies.nth(0).evaluate((reply) => {
    const markdown = reply.querySelector('.chat-markdown')!;
    const items = markdown.querySelectorAll('li');
    return [markdown.parentElement!.getBoundingClientRect().bottom, items[4].getBoundingClientRect().bottom, items[5].getBoundingClientRect().top];
  });
  expect(cut).toBeGreaterThan(fifth - 1);
  expect(cut).toBeLessThanOrEqual(sixth + 1);
  // One that was the newest stays open under its reader when the next comes.
  await page.evaluate(() => window.approvalTalkTest.say('looks', { text: 'Done.', by: 'the Checkout redesign orchestrator' }));
  await expect(replies.nth(1).getByTestId('approval-long-words')).toHaveText('Show less');
});

test('opening keeps the words in place, folding keeps the button in place, and the talk still ends in view', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 640 });
  await open(page, /Two looks/);
  await commented(page, lines(400));
  await expect(status(page)).toBeInViewport({ ratio: 1 });
  const top = (of: ReturnType<typeof said>) => of.evaluate((element) => element.getBoundingClientRect().top);
  await fold(page).scrollIntoViewIfNeeded();
  const words = await top(said(page));
  await fold(page).click();
  expect(await top(said(page))).toBeCloseTo(words, 0);
  await fold(page).scrollIntoViewIfNeeded();
  const button = await top(fold(page));
  await fold(page).click();
  await expect(fold(page)).toHaveText('Show all');
  await expect(fold(page)).toBeInViewport({ ratio: 1 });
  // The page may be too short below to keep the button exactly there.
  expect(await top(fold(page))).toBeGreaterThanOrEqual(button - 1);
  await page.evaluate(() => window.approvalTalkTest.say('looks', { text: 'Read it all.', by: 'the Checkout redesign orchestrator' }, { talkStatus: undefined }));
  await expect(page.getByText('Read it all.')).toBeInViewport();
});

test('a new reply leaves someone reading an opened comment where they are', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 640 });
  await open(page, /Two looks/);
  await commented(page, lines(60));
  await fold(page).click();
  await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
  const scroller = page.getByTestId('approval-qa');
  const before = await scroller.evaluate((element) => element.scrollTop);
  await page.evaluate(() => window.approvalTalkTest.say('looks', { text: 'Read it all.', by: 'the Checkout redesign orchestrator' }, { talkStatus: undefined }));
  await expect(page.getByText('Read it all.')).toBeAttached();
  expect(await scroller.evaluate((element) => element.scrollTop)).toBeCloseTo(before, 0);
});

test('one click opens a comment while the comment box has the focus', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 640 });
  await open(page, /Two looks/);
  await commented(page, lines(20));
  await box(page).click();
  await page.getByTestId('approval-qa').evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await fold(page).click();
  await expect(fold(page)).toHaveText('Show less');
});
