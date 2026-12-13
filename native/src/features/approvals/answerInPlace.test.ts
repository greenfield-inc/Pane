import { describe, expect, it } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { answerBoxes, answersInPlace, draftAnswer, ownWordsBox, placedQuestions, questionWords, recommendedPicks, replyBesideAnswers, sendLabel, stillToAnswer, targetLabel } from './answerInPlace';

const base: NotifyItem = { id: 'q1', ui: 'options', title: 'Ship it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
const several: NotifyItem = {
  ...base,
  takesQuestionWords: true,
  questions: [
    { title: 'Where?', choices: [{ label: 'Message', recommended: true }, { label: 'Scratch' }] },
    { title: 'Previews', choices: [{ label: 'Row', recommended: true }, { label: 'Other', needsText: true }] },
  ],
};
const one: NotifyItem = { ...base, choices: [{ label: 'Yes' }, { label: 'No', needsText: true }] };
const own = (text: string) => ({ text: '', words: { [ownWordsBox(several, 1)]: text } });

describe('several questions', () => {
  it('counts a pick or own words on each, and sends one answer per question', () => {
    const questions = placedQuestions(several, ['Message'], own('At most 3'));
    expect(questions.map(question => question.answered)).toEqual([true, true]);
    expect(sendLabel(questions)).toEqual({ title: 'Send 2 answers', ready: true });
    expect(draftAnswer(several, ['Message'], own('At most 3'))).toEqual({ answers: [{ pick: 'Message' }, { words: 'At most 3' }] });
  });

  it('sends one named reply to a computer that takes no words per question', () => {
    expect(draftAnswer({ ...several, takesQuestionWords: undefined }, ['Message'], own('At most 3'))).toEqual({ picks: ['Message', ''], text: 'Previews → At most 3' });
  });

  it('is not ready while a question is open', () => {
    const questions = placedQuestions(several, ['Message'], { text: '' });
    expect(sendLabel(questions)).toEqual({ title: '1 of 2 answered', ready: false });
    expect(draftAnswer(several, ['Message'], { text: '' })).toBeNull();
    // Words on one question alone don't send the card either; a reply to all of it does.
    expect(draftAnswer(several, [], own('At most 3'))).toBeNull();
    expect(draftAnswer(several, [], { text: 'Not yet' })).toEqual({ picks: ['', ''], text: 'Not yet' });
  });

  it('puts a pick in front of own words, which are kept behind it', () => {
    expect(questionWords(several, ['Message', 'Row'], own('At most 3'))).toEqual(['', '']);
    expect(draftAnswer(several, ['Message', 'Row'], own('At most 3'))).toEqual({ picks: ['Message', 'Row'] });
    expect(questionWords(several, ['Message', ''], own('At most 3'))).toEqual(['', 'At most 3']);
  });

  it('waits for the words an option asks for', () => {
    const [, second] = placedQuestions(several, ['Message', 'Other'], own('kept'));
    expect(second.answered).toBe(false);
    expect(second.optionWords?.text).toBe('');
    const words = { text: '', words: { [second.optionWords?.box ?? '']: 'A grid' } };
    expect(placedQuestions(several, ['Message', 'Other'], words)[1].answered).toBe(true);
    expect(draftAnswer(several, ['Message', 'Other'], words)).toEqual({ answers: [{ pick: 'Message' }, { pick: 'Other', words: 'A grid' }] });
  });

  it('says when a reply typed on the full approval goes too', () => {
    expect(replyBesideAnswers(several, { text: ' Also this ' })).toBe('Also this');
    expect(replyBesideAnswers(one, { text: 'Also this' })).toBeNull();
    expect(draftAnswer(several, ['Message', 'Row'], { text: 'Also this' })).toEqual({ picks: ['Message', 'Row'], text: 'Also this' });
  });

  it('lets each question be dictated into, in a box of its own', () => {
    expect(new Set(answerBoxes(several, [])).size).toBe(3);
  });

  it('names the question in the composer', () => {
    expect(targetLabel(several, { itemId: 'q1', at: 1, box: ownWordsBox(several, 1) })).toBe('Answering 2 · Previews');
  });
});

describe('an unfinished Send', () => {
  const left = (item: NotifyItem, picks: string[], draft: { text: string; words?: Record<string, string> } = { text: '' }) => stillToAnswer(item, placedQuestions(item, picks, draft));

  it('names the first question still open', () => {
    expect(left(several, [])).toEqual({ at: 0, message: 'Still to answer: Where?' });
    expect(left(several, ['Message'])).toEqual({ at: 1, message: 'Still to answer: Previews' });
    expect(left(one, [])).toEqual({ at: 0, message: 'Still to answer: Ship it?' });
  });

  it('asks for the words a pick needs', () => {
    expect(left(several, ['Message', 'Other'])).toEqual({ at: 1, message: 'Still needs your words: Previews' });
    expect(left(one, ['No'])).toEqual({ at: 0, message: 'Still needs your words: Ship it?' });
  });

  it('has nothing to say once every question is answered', () => {
    expect(left(several, ['Message'], own('At most 3'))).toBeNull();
    expect(left(one, ['Yes'])).toBeNull();
  });
});

describe('one question', () => {
  it('sends own words as the reply', () => {
    expect(placedQuestions(one, [], { text: 'Later' })[0]).toMatchObject({ title: null, answered: true, own: { box: 'reply', text: 'Later' } });
    expect(draftAnswer(one, [], { text: 'Later' })).toEqual({ picks: [''], text: 'Later' });
  });

  it('answers an approve card with a pick', () => {
    const approve: NotifyItem = { ...base, ui: 'approve' };
    expect(placedQuestions(approve, ['Approve'], { text: '' })[0].options).toMatchObject([{ label: 'Approve', on: true }, { label: 'Deny', on: false }]);
    expect(draftAnswer(approve, ['Approve'], { text: '' })).toEqual({ picks: ['Approve'] });
  });

  it('answers an open question with a suggestion or typed words', () => {
    const ask: NotifyItem = { ...base, ui: 'ask', suggestions: ['Monday'] };
    expect(placedQuestions(ask, [], { text: 'Monday' })[0]).toMatchObject({ answered: true, options: [{ label: 'Monday', on: true }], own: { text: '' } });
    expect(placedQuestions(ask, [], { text: 'Friday' })[0]).toMatchObject({ answered: true, options: [{ on: false }], own: { text: 'Friday' } });
  });

  it('offers no own words where only the options count', () => {
    const [question] = placedQuestions({ ...one, optionsOnly: true }, [], { text: 'x' });
    expect(question.own).toBeUndefined();
    expect(question.answered).toBe(false);
  });
});

it('holds a second reply while the first is being read, but not an answer', () => {
  const reading: NotifyItem = { ...several, reply: { id: 'r', text: 'Why?', at: 1, state: 'reading', deliveredAt: 2 } };
  expect(draftAnswer(reading, ['Message', 'Row'], { text: 'And?' })).toBeNull();
  expect(draftAnswer(reading, ['Message', 'Row'], { text: '' })).toEqual({ picks: ['Message', 'Row'] });
  expect(draftAnswer({ ...several, state: 'sent' }, ['Message', 'Row'], { text: '' })).toBeNull();
});

it('takes the recommended options only when every question has one to take', () => {
  expect(recommendedPicks(several)).toEqual(['Message', 'Row']);
  expect(recommendedPicks(one)).toBeNull();
  expect(recommendedPicks({ ...base, choices: [{ label: 'No', recommended: true, needsText: true }] })).toBeNull();
});

it('opens in full what a card can’t take', () => {
  expect(answersInPlace(one)).toBe(true);
  expect(answersInPlace({ ...base, ui: 'secret' })).toBe(false);
  expect(answersInPlace({ ...base, ui: 'approve', lease: { names: ['A'] } as NotifyItem['lease'] })).toBe(false);
  expect(answersInPlace({ ...one, state: 'answered' })).toBe(false);
});
