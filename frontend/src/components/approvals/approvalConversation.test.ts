import { describe, expect, it } from 'vitest';
import type { NotifyItem } from '../../../../shared/types/notify';
import { answerMarkdown, approvalRounds, approvalTimeline, plainAnswer } from '../../../../shared/approvalConversation';
import { sendingWords } from '../../../../shared/approvalReply';

const card: NotifyItem = {
  id: 'a', ui: 'options', title: 'Where should the total sit?', state: 'waiting', createdAt: 1,
  source: { name: 'checkout', agent: 'Claude' }, version: 2,
  choices: [{ label: 'Bar', detail: 'Always in view. It folds on small phones.', recommended: true }, { label: 'Column with the code' }, { label: 'Below the card', was: 'Under the card' }, { label: 'None' }],
  links: [{ label: 'Drawings', path: '/w/v2.html' }, { label: 'Phone check', path: '/w/check.png' }],
  versions: [{
    version: 1, title: 'Where should the total sit?', at: 1,
    choices: [{ label: 'Bar', detail: 'Always in view.', recommended: true }, { label: 'Column on the right' }, { label: 'Under the card' }],
    links: [{ label: 'Drawings', path: '/w/v1.html' }, { label: 'Notes', path: '/w/notes.md' }],
  }],
  revision: { asked: '', whatChanged: ['Folded the bar'], by: 'checkout', at: 2 },
};

describe('answerMarkdown', () => {
  it('makes each plain line a paragraph', () => {
    expect(answerMarkdown('By label: typos are fine.\nBy shelf: any label.\n\nNothing else changed.')).toBe('By label: typos are fine.\n\nBy shelf: any label.\n\nNothing else changed.');
  });

  it('leaves lists, tables, quotes and code whole, and ends a list at the next plain line', () => {
    const blocks = ['- a\n  - b\n  more\n- c', '1. a\n2) b', '| a |\n| - |\n| b |', '> a\n> b', '```\na\nb\n```'];
    for (const block of blocks) expect(answerMarkdown(block)).toBe(block);
    expect(answerMarkdown('Two ways:\n- a\n- b\nThen this.')).toBe('Two ways:\n\n- a\n- b\n\nThen this.');
  });
});

describe('plainAnswer', () => {
  it('drops the marks and keeps the words', () => {
    expect(plainAnswer('## Next\n- **By label:** use `seed_tray`\n1. See [the guide](https://example.com/a)\n```\ncode\n```')).toBe('Next\n• By label: use seed_tray\n1. See the guide\ncode\n');
    const words = 'It costs 2 * 3 * 4, and seed_tray_id stays.';
    expect(plainAnswer(words)).toBe(words);
  });
});

describe('approvalRounds', () => {
  it('names what was added, replaced, renamed, reworded and removed since the version before', () => {
    const [round] = approvalRounds(card);
    expect(round.changes.map(({ kind, label, was }) => [kind, label, was])).toEqual([
      ['Reworded', 'Bar', undefined],
      ['Replaced', 'Column with the code', 'Column on the right'],
      ['Renamed', 'Below the card', 'Under the card'],
      ['Added', 'None', undefined],
      ['Replaced', 'Drawings', undefined],
      ['Added', 'Phone check', undefined],
      ['Removed', 'Notes', undefined],
    ]);
    expect(round.changes[0].words).toEqual({ before: 'Always in view. ', added: 'It folds on small phones.', after: '' });
    expect(round.summary).toBe('Changed 4 options and 3 files');
  });

  it('follows a question that moved, and an added one', () => {
    const questions = [{ title: 'One?', choices: [{ label: 'A' }] }, { title: 'Two?', choices: [{ label: 'B' }] }];
    const [round] = approvalRounds({ ...card, choices: undefined, links: undefined, questions: [{ title: 'Zero?', choices: [{ label: 'Z' }] }, ...questions], versions: [{ version: 1, title: card.title, at: 1, questions }] });
    expect(round.changes).toEqual([{ kind: 'Added', of: 'question', label: 'Zero?' }]);
  });

  it('names an Explainer page the update brought, and nothing on a card saved before Pane noted it', () => {
    const same = { ...card, versions: [{ ...card.versions![0], choices: card.choices, links: card.links }], summaryPage: '/w/page.html' };
    expect(approvalRounds(same)[0].changes).toEqual([]);
    const [round] = approvalRounds({ ...same, revision: { ...card.revision!, explainer: 'Replaced' } });
    expect(round.changes).toEqual([{ kind: 'Replaced', of: 'file', label: 'Explainer' }]);
    expect(round.summary).toBe('Changed 1 file');
  });

  it('compares no versions across the ones that folded away, and says nothing changed when nothing did', () => {
    const [folded] = approvalRounds({ ...card, version: 5 });
    expect(folded.changes).toEqual([]);
    expect(folded.summary).toBeUndefined();
    expect(approvalRounds({ ...card, version: 1, versions: undefined, revision: undefined })).toEqual([]);
  });
});

describe('approvalTimeline', () => {
  const asked: NotifyItem = { ...card, revision: { ...card.revision!, asked: 'Can it fold?', at: 9 } };
  const putAs = (item: NotifyItem) => approvalTimeline(item).flatMap(entry => ('round' in entry ? [entry.round.putAs] : []));
  it("repeats the question only where the person's own comment isn't above the answer", () => {
    expect(putAs(asked)).toEqual(['Can it fold?']);
    expect(putAs({ ...asked, talk: [{ id: 'c', text: 'can it fold??', at: 5, state: 'delivered', ended: 'answered' }, { id: 'a', text: 'Looking.', at: 6, by: 'checkout' }] })).toEqual([undefined]);
    // A pick sent with no words says nothing to read.
    expect(putAs({ ...asked, talk: [{ id: 'c', text: '', submitted: true, picks: ['Bar'], at: 5 }] })).toEqual(['Can it fold?']);
    // A comment an earlier version answered isn't about this one.
    const { revision, ...first } = asked;
    const three: NotifyItem = { ...first, version: 3, revision: { ...revision!, asked: 'And on a tablet?', at: 20 }, versions: [...card.versions!, { version: 2, title: card.title, at: 9, revision }], talk: [{ id: 'c', text: 'can it fold??', at: 5 }] };
    expect(putAs(three)).toEqual([undefined, 'And on a tablet?']);
  });
});

describe('sendingWords', () => {
  const three: NotifyItem = { ...card, choices: undefined, questions: ['x', 'y', 'z'].map(title => ({ title, choices: [{ label: 'Yes' }, { label: 'No' }] })) };
  it('says what Send sends', () => {
    expect(sendingWords(card, [''])).toBeNull();
    expect(sendingWords(card, ['Bar'])).toBe('“Bar”');
    expect(sendingWords(card, ['Bar'], 'why?')).toBe('“Bar” and your comment');
    expect(sendingWords(three, ['Yes', '', 'No'])).toBe('2 of 3 answers');
    expect(sendingWords(three, ['Yes', 'Yes', 'No'], 'ok')).toBe('all 3 answers and your comment');
    expect(sendingWords({ ...card, ui: 'ask', choices: undefined }, [], 'main')).toBe('your answer');
  });
});
