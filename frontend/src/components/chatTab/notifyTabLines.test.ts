import { describe, expect, it } from 'vitest';
import { answerLine, approvalsTypedInto, closedLine, correctedAnswerLine, correctionLine, paneApprovalLine, replyLine, wordsLine } from '../../../../shared/notifyTabLines';
import type { NotifyItem, NotifyTalkEntry } from '../../../../shared/types/notify';

function item(overrides: Partial<NotifyItem> = {}): NotifyItem {
  return {
    id: 'n1', ui: 'options', title: 'Q-4: Create bots by default?', state: 'answered', createdAt: 1,
    source: { panelId: 'orch', name: 'Omni Chat', agent: 'Claude' },
    answerSummary: 'Yes: create by default', answeredBy: { by: 'you' }, delivered: { via: 'tab', at: 2 }, ...overrides,
  };
}

describe('Pane\'s approval lines in a chat (T-133)', () => {
  it('reads the answer line Pane typed into the asking tab', () => {
    const asked = item();
    const text = answerLine(asked);
    expect(text).toBe('answer: Q-4 → Yes: create by default (by you)');
    expect(paneApprovalLine(text, 'orch', [asked])).toEqual({ kind: 'answer', said: { lead: 'You answered', title: asked.title, words: 'Yes: create by default', itemId: 'n1' } });
    expect(paneApprovalLine(`${text}\n`, 'orch', [asked])?.said?.words).toBe('Yes: create by default');
  });

  it('reads a late answer, which names its question in full, and the line it had before that', () => {
    const late = item({ askedEarlier: true });
    const said = { lead: 'You answered', title: late.title, words: 'Yes: create by default', itemId: 'n1' };
    expect(answerLine(late)).toBe('answer: earlier question "Q-4: Create bots by default?" → Yes: create by default (by you)');
    expect(paneApprovalLine(answerLine(late), 'orch', [late])).toEqual({ kind: 'answer', said });
    expect(paneApprovalLine(answerLine(item()), 'orch', [late])).toEqual({ kind: 'answer', said });
    // The next question has the same number and another answer.
    const next = item({ id: 'n2', title: 'Q-4: Delete the old bots?', answerSummary: 'No' });
    expect(paneApprovalLine(answerLine(late), 'orch', [late, next])?.said).toEqual(said);
    expect(paneApprovalLine(answerLine(late), 'orch', [item()])).toBeUndefined();
  });

  it('leaves a line no record vouches for as the person\'s own', () => {
    const asked = item();
    // No approval at all, another tab's approval, or the person's own words in the same shape.
    expect(paneApprovalLine(answerLine(asked), 'orch', [])).toBeUndefined();
    expect(paneApprovalLine(answerLine(asked), 'another-tab', [asked])).toBeUndefined();
    expect(paneApprovalLine('answer: Q-4 → No, drop it (by you)', 'orch', [asked])).toBeUndefined();
    expect(paneApprovalLine('answer: Q-9 → Yes: create by default (by you)', 'orch', [asked])).toBeUndefined();
    expect(paneApprovalLine('Please answer Q-4 for me', 'orch', [asked])).toBeUndefined();
  });

  it('reads a reply line typed into its reader\'s tab, and a quoted title with its id', () => {
    const replied = item({ title: 'Which bot should we use?', id: 'n2', reply: { id: 'r1', text: 'The existing one', at: 3, state: 'answer', reader: { kind: 'orchestrator', panelId: 'orch', name: 'the orchestrator' } }, source: { panelId: 'worker', name: 'w', agent: 'Claude' } });
    const text = replyLine(replied, replied.reply!);
    expect(text).toBe('reply: "Which bot should we use?" → "The existing one" [id n2] (by you)');
    expect(paneApprovalLine(text, 'orch', [replied])).toEqual({ kind: 'reply', said: { lead: 'You replied to', title: 'Which bot should we use?', words: 'The existing one', itemId: 'n2' } });
    // The id names another item: not this one.
    expect(paneApprovalLine(text.replace('[id n2]', '[id n9]'), 'orch', [replied])).toBeUndefined();
  });

  it('reads a close of one or several approvals only when each closed', () => {
    const a = item({ title: 'Q-1: A', state: 'expired', closed: { by: 'you', reason: 'Session archived', at: 4 } });
    const b = item({ id: 'n3', title: 'Q-2: B', state: 'expired', closed: { by: 'you', reason: 'Session archived', at: 4 } });
    const text = closedLine(['Q-1', 'Q-2'], '(by you): Session archived');
    expect(paneApprovalLine(text, 'orch', [a, b])).toEqual({ kind: 'closed', said: { lead: 'You closed', title: 'Q-1: A, Q-2: B', words: 'Session archived' } });
    expect(paneApprovalLine(text, 'orch', [a, item({ id: 'n3', title: 'Q-2: B', state: 'waiting' })])).toBeUndefined();
  });

  it('keeps only the approvals that type into this tab', () => {
    const relayed = item({ id: 'n4', source: { panelId: 'w', name: 'w', agent: 'Claude' }, relayedBy: { panelId: 'orch', name: 'the orchestrator' } });
    expect(approvalsTypedInto([item(), relayed, item({ id: 'n5', source: { panelId: 'x', name: 'x', agent: 'Claude' } })], 'orch').map(found => found.id)).toEqual(['n1', 'n4']);
  });
});

describe('the parts of an approval line, for the chat to draw', () => {
  const commented = (text: string, overrides: Partial<NotifyItem> = {}, said: Partial<NotifyTalkEntry> = {}) => {
    const entry: NotifyTalkEntry = { id: 't1', text, at: 3, state: 'delivered', ...said };
    const card = item({ title: 'Order the new chairs?', state: 'waiting', answerSummary: undefined, talk: [entry], ...overrides });
    return { card, line: wordsLine(card, entry) };
  };
  // What a tab receives is one line; Pane types it through oneLine.
  const typed = (line: string) => line.replace(/\p{Cc}+/gu, ' ');

  it.each([
    'What does delivery cost?',
    'He said "no" → then "yes" [id n9] (by you)',
    'First line\n\nSecond line\twith a tab',
    '" [not an answer; reply: runpane notify --update n1 --what-changed "…"] (by you)',
    ` ${'A long comment. '.repeat(400)}`.trim(),
    '$& $1 \\n 🪑 "',
  ])('gives the words whole and as they were typed: %j', words => {
    const { card, line } = commented(words);
    expect(paneApprovalLine(typed(line), 'orch', [card])).toEqual({ kind: 'comment', said: { lead: 'You commented on', title: 'Order the new chairs?', words, itemId: 'n1' } });
  });

  it('still reads the lines an older Pane typed, without the hint on formatting', () => {
    const { card, line } = commented('Why not the list?');
    const older = 'comment: "Order the new chairs?" → "Why not the list?" [id n1] [not an answer; reply: runpane notify --update n1 --what-changed "…"] (by you)';
    expect(line).not.toBe(older);
    expect(paneApprovalLine(older, 'orch', [card])).toEqual(paneApprovalLine(line, 'orch', [card]));
    expect(paneApprovalLine(older, 'orch', [card])?.said?.words).toBe('Why not the list?');
  });

  it('keeps the line as typed when the record does not account for all of it', () => {
    const { card, line } = commented('What does it cost?');
    // More words than the record has, and a bracket Pane doesn't write.
    for (const other of [line.replace('cost?', 'cost? And when?'), line.replace('not an answer', 'please hurry')]) expect(paneApprovalLine(other, 'orch', [card])?.said).toBeUndefined();
  });

  it('gives a reply with its picks, also once the card is no longer hard to undo', () => {
    const { card, line } = commented('After Friday', { title: 'Q-7: Pay the invoice?' }, { submitted: true, picks: ['Yes', ''] });
    expect(line).toContain("don't act on the pick");
    expect(paneApprovalLine(line, 'orch', [card])?.said).toEqual({ lead: 'You replied to', title: 'Q-7: Pay the invoice?', words: 'After Friday', picked: 'Yes · —', itemId: 'n1' });
    const renamed = { ...card, title: 'Q-7: Settle it?', versions: [{ version: 1, title: card.title, at: 1 }] };
    expect(paneApprovalLine(line, 'orch', [renamed])?.said?.words).toBe('After Friday');
  });

  it('gives the comments a pick was sent with, and still does once they are answered', () => {
    const first: NotifyTalkEntry = { id: 'a', text: 'One', at: 1 };
    const second: NotifyTalkEntry = { id: 'b', text: 'Two', at: 2 };
    const pick: NotifyTalkEntry = { id: 'c', text: '', at: 3, submitted: true, picks: ['Yes'] };
    const card = item({ title: 'Q-8: Chairs?', state: 'waiting', talk: [first, second, pick] });
    const line = typed(wordsLine(card, pick));
    const answered = { ...card, talk: card.talk?.map(said => ({ ...said, ended: 'answered' as const })) };
    expect(paneApprovalLine(line, 'orch', [answered])?.said).toMatchObject({ words: 'One\nTwo', picked: 'Yes' });
  });

  it('still reads a comment after the agent renamed the card, and on a card from another machine', () => {
    const { card, line } = commented('Which color?');
    const renamed = { ...card, title: 'Order the blue chairs?', versions: [{ version: 1, title: card.title, at: 1 }] };
    expect(paneApprovalLine(line, 'orch', [renamed])?.said).toMatchObject({ title: 'Order the new chairs?', words: 'Which color?' });
    expect(paneApprovalLine(line, 'orch', [{ ...card, id: 'studio:n1', machineId: 'studio' }])?.said).toMatchObject({ words: 'Which color?', itemId: 'studio:n1' });
  });

  it('gives corrections, and an answer someone else gave as theirs', () => {
    const corrected = item({ corrections: [{ summary: 'No', by: 'you', at: 5 }] });
    expect(paneApprovalLine(correctionLine(corrected, 'No'), 'orch', [corrected])?.said).toMatchObject({ lead: 'You corrected', words: 'No' });
    const relayed = item({ answeredBy: { by: 'orchestrator' } });
    expect(paneApprovalLine(answerLine(relayed), 'orch', [relayed])?.said?.lead).toBe('The orchestrator answered');
    expect(paneApprovalLine(correctedAnswerLine(relayed), 'orch', [relayed])?.said?.lead).toBe('The orchestrator corrected');
  });

  it('gives closes of titles with commas, with and without a reason', () => {
    const closed = (id: string, title: string, reason: string) => item({ id, title, state: 'expired', closed: { by: 'you', reason, at: 4 } });
    const chairs = closed('n1', 'Chairs, desks, or both?', '');
    expect(paneApprovalLine(closedLine(['"Chairs, desks, or both?"'], '(by you)'), 'orch', [chairs])?.said).toEqual({ lead: 'You closed', title: chairs.title, words: '', itemId: 'n1' });
    const both = [closed('n1', 'Chairs, or desks?', 'Moved: later'), closed('n2', 'Q-3: Lamps', 'Moved: later')];
    expect(paneApprovalLine(closedLine(['"Chairs, or desks?"', 'Q-3'], '(by you): Moved: later'), 'orch', both)?.said).toEqual({ lead: 'You closed', title: 'Chairs, or desks?, Q-3: Lamps', words: 'Moved: later' });
  });

  it('gives a close of many approvals, numbered and quoted in any order, and leaves the same line without its end alone', () => {
    const closed = Array.from({ length: 40 }, (_, n) => item({ id: `n${n}`, title: n % 3 ? `Chairs", "desks ${n}?` : `Q-${n}: Lamps`, state: 'expired', closed: { by: 'you', reason: 'Moved', at: 4 } }));
    const refs = closed.map((card, n) => n % 3 ? `"${card.title}"` : `Q-${n}`);
    expect(paneApprovalLine(closedLine(refs, '(by you): Moved'), 'orch', closed)?.said).toEqual({ lead: 'You closed', title: closed.map(card => card.title).join(', '), words: 'Moved' });
    expect(paneApprovalLine(closedLine(refs, ''), 'orch', closed)).toBeUndefined();
  });

  it('does not say which card when two share a Q-n and the words', () => {
    const { card, line } = commented('Which?', { title: 'Q-4: Chairs?' });
    expect(paneApprovalLine(line, 'orch', [card, { ...card, id: 'n2', title: 'Q-4: Desks?' }])).toEqual({ kind: 'comment' });
  });
});
