import { describe, expect, it } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { answersInPlace, barFitsWhileAnswering, draftAnswer, placedQuestions, recommendedPicks, sendLabel, stillToAnswer, targetLabel, withSuggestion } from './answerInPlace';

const base: NotifyItem = { id: 'q1', ui: 'options', title: 'Ship it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
const several: NotifyItem = {
  ...base,
  questions: [
    { title: 'Where?', choices: [{ label: 'Message', recommended: true }, { label: 'Scratch' }] },
    { title: 'Previews', choices: [{ label: 'Row', recommended: true }, { label: 'Other', needsText: true }] },
  ],
};
const one: NotifyItem = { ...base, choices: [{ label: 'Yes' }, { label: 'No', needsText: true }] };

describe('several questions', () => {
  it('sends a pick for each as one answer per question', () => {
    const questions = placedQuestions(several, ['Message', 'Row'], { text: '' });
    expect(sendLabel(questions)).toEqual({ title: 'Send 2 answers', ready: true });
    expect(draftAnswer(several, ['Message', 'Row'], { text: '' })).toEqual({ picks: ['Message', 'Row'] });
  });

  it('sends some of the answers, the rest left for the asker as not answered', () => {
    const questions = placedQuestions(several, ['Message'], { text: '' });
    expect(sendLabel(questions)).toEqual({ title: 'Send 1 of 2 answers', ready: true });
    expect(draftAnswer(several, ['Message'], { text: '' })).toEqual({ picks: ['Message', ''] });
  });

  it('is not ready while nothing is picked or typed', () => {
    expect(sendLabel(placedQuestions(several, [], { text: '' }))).toEqual({ title: '0 of 2 answered', ready: false });
    expect(draftAnswer(several, [], { text: '' })).toBeNull();
  });

  it('takes one reply for the card, with any picks beside it (D-653)', () => {
    const replied = placedQuestions(several, [], { text: 'Not yet' });
    expect(replied.map(question => question.answered)).toEqual([true, true]);
    expect(sendLabel(replied)).toEqual({ title: 'Send reply', ready: true });
    expect(draftAnswer(several, [], { text: 'Not yet' })).toEqual({ picks: ['', ''], text: 'Not yet' });
    // A pick on one question and the reply: both go, the other question left open.
    expect(draftAnswer(several, ['Message'], { text: 'Not yet' })).toEqual({ picks: ['Message', ''], text: 'Not yet' });
    expect(sendLabel(placedQuestions(several, ['Message'], { text: 'Not yet' }))).toEqual({ title: 'Send answer', ready: true });
    expect(draftAnswer(several, ['Message', 'Row'], { text: 'Also this' })).toEqual({ picks: ['Message', 'Row'], text: 'Also this' });
  });

  it('sends a pick an older agent marked needsText on its own, and with words (D-653)', () => {
    expect(placedQuestions(several, ['Message', 'Other'], { text: '' })[1]).toMatchObject({ answered: true });
    expect(draftAnswer(several, ['Message', 'Other'], { text: 'A grid' })).toEqual({ picks: ['Message', 'Other'], text: 'A grid' });
  });

  it('names the card in the composer, and the question on a card that asks several', () => {
    expect(targetLabel(several)).toBe('Replying · Ship it?');
    expect(targetLabel(several, 1)).toBe('Replying · 2 of 2 · Ship it?');
    expect(targetLabel(one, 0)).toBe('Replying · Ship it?');
    expect(targetLabel({ ...base, ui: 'ask' })).toBe('Answering · Ship it?');
    expect(targetLabel(several, 1, 'close')).toBe('Closing · Ship it?');
  });
});

describe('an unfinished Send', () => {
  const left = (item: NotifyItem, picks: string[], draft: { text: string } = { text: '' }) => stillToAnswer(item, placedQuestions(item, picks, draft));

  it('names the first question while none is answered', () => {
    expect(left(several, [])).toEqual({ at: 0, message: 'Still to answer: Where?' });
    expect(left(one, [])).toEqual({ at: 0, message: 'Still to answer: Ship it?' });
  });

  it('sends once one question is answered', () => {
    expect(left(several, ['Message'])).toBeNull();
  });

  it('asks for no words with a pick an older agent marked needsText (D-653)', () => {
    expect(left(several, ['Message', 'Other'])).toBeNull();
    expect(left(one, ['No'])).toBeNull();
    expect(draftAnswer(one, ['No'], { text: '' })).toEqual({ picks: ['No'] });
    expect(draftAnswer(one, ['No'], { text: 'Smaller steps' })).toEqual({ picks: ['No'], text: 'Smaller steps' });
  });

  it('has nothing to say once every question is answered', () => {
    expect(left(several, ['Message'], { text: 'At most 3' })).toBeNull();
    expect(left(one, ['Yes'])).toBeNull();
  });
});

it('carries what the asker said about a question and the picked option', () => {
  const told: NotifyItem = { ...base, questions: [{ title: 'Merge?', why: ' CI is green. ', choices: [{ label: 'Merge', detail: 'Also deletes the old table' }, { label: 'Wait' }] }] };
  expect(placedQuestions(told, ['Merge'], { text: '' })[0]).toMatchObject({ why: 'CI is green.', pickedDetail: 'Also deletes the old table' });
  expect(placedQuestions(told, ['Wait'], { text: '' })[0]).not.toHaveProperty('pickedDetail');
});

it('holds Send for a file on its way, by name', () => {
  const questions = placedQuestions(several, ['Message', 'Row'], { text: '' });
  expect(sendLabel(questions, ['layout.png'])).toEqual({ title: 'Waiting for layout.png', ready: false });
  expect(sendLabel(questions, ['a.png', 'b.png'])).toEqual({ title: 'Waiting for 2 files', ready: false });
});

describe('one question', () => {
  it('is answered by a reply typed on the full approval', () => {
    expect(placedQuestions(one, [], { text: 'Why now?' })[0].answered).toBe(true);
    expect(draftAnswer(one, [], { text: 'Why now?' })).toEqual({ picks: [''], text: 'Why now?' });
  });

  it('answers an approve card with a pick', () => {
    const approve: NotifyItem = { ...base, ui: 'approve' };
    expect(placedQuestions(approve, ['Approve'], { text: '' })[0].options).toMatchObject([{ label: 'Approve', on: true }, { label: 'Deny', on: false }]);
    expect(draftAnswer(approve, ['Approve'], { text: '' })).toEqual({ picks: ['Approve'] });
  });

  it('answers an open question with a suggestion or typed words', () => {
    const ask: NotifyItem = { ...base, ui: 'ask', suggestions: ['Monday'] };
    expect(placedQuestions(ask, [], { text: 'Monday' })[0]).toMatchObject({ answered: true, options: [{ label: 'Monday', on: true }] });
    expect(placedQuestions(ask, [], { text: 'Friday' })[0]).toMatchObject({ answered: true, options: [{ on: false }] });
  });

  it('brings back what was typed when a suggestion is taken off', () => {
    const ask: NotifyItem = { ...base, ui: 'ask', suggestions: ['Monday', 'Tuesday'] };
    const typed = withSuggestion(ask, { picks: [], text: 'After the freeze' }, 'Monday');
    expect(typed.text).toBe('Monday');
    expect(withSuggestion(ask, withSuggestion(ask, typed, 'Tuesday'), '').text).toBe('After the freeze');
  });

  it('takes no reply where only the options count', () => {
    const [question] = placedQuestions({ ...one, optionsOnly: true }, [], { text: 'x' });
    expect(question.answered).toBe(false);
    expect(draftAnswer({ ...one, optionsOnly: true }, [], { text: 'x' })).toBeNull();
  });
});

it('sends a second reply while the first is being read (D-653)', () => {
  const reading: NotifyItem = { ...several, reply: { id: 'r', text: 'Why?', at: 1, state: 'reading', deliveredAt: 2 } };
  expect(draftAnswer(reading, ['Message', 'Row'], { text: 'And?' })).toEqual({ picks: ['Message', 'Row'], text: 'And?' });
  expect(draftAnswer(reading, ['Message', 'Row'], { text: '' })).toEqual({ picks: ['Message', 'Row'] });
  expect(draftAnswer({ ...several, state: 'sent' }, ['Message', 'Row'], { text: '' })).toBeNull();
});

it('takes the recommended options only when every question has one to take', () => {
  expect(recommendedPicks(several)).toEqual(['Message', 'Row']);
  expect(recommendedPicks(one)).toBeNull();
  expect(recommendedPicks({ ...base, choices: [{ label: 'No', recommended: true, needsText: true }] })).toEqual(['No']);
});

it('opens in full what a card can’t take', () => {
  expect(answersInPlace(one)).toBe(true);
  expect(answersInPlace({ ...base, ui: 'secret' })).toBe(false);
  expect(answersInPlace({ ...base, ui: 'approve', lease: { names: ['A'] } as NotifyItem['lease'] })).toBe(false);
  expect(answersInPlace({ ...one, state: 'answered' })).toBe(false);
});

describe('barFitsWhileAnswering', () => {
  // Window, keyboard and top inset in points, measured on the iOS 27.3 simulators with the keyboard up.
  it('keeps the bar on an upright phone and the folded Duo', () => {
    expect(barFitsWhileAnswering(874, 332, 62)).toBe(true);
    expect(barFitsWhileAnswering(678, 304, 0)).toBe(true);
  });

  it('lets the bar step aside on a phone on its side, where the box alone fills what is left', () => {
    expect(barFitsWhileAnswering(402, 225, 0)).toBe(false);
  });
});
