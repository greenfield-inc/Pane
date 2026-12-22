import { describe, expect, it } from 'vitest';
import type { NotifyItem } from '../../../../shared/types/notify';
import { approvalRounds } from '../../../../shared/approvalConversation';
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

  it('compares no versions across the ones that folded away, and says nothing changed when nothing did', () => {
    const [folded] = approvalRounds({ ...card, version: 5 });
    expect(folded.changes).toEqual([]);
    expect(folded.summary).toBeUndefined();
    expect(approvalRounds({ ...card, version: 1, versions: undefined, revision: undefined })).toEqual([]);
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
