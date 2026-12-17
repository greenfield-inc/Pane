import { describe, expect, it } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { answerBoxes, answersInPlace, boxStands, draftAnswer, ownWordsBox, placedQuestions, questionWords, recommendedPicks, replacedPick, replyBesideAnswers, sendLabel, stillToAnswer, strandedWords, targetLabel, withSuggestion } from './answerInPlace';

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

  it('is not ready while a question is open and nothing is typed', () => {
    const questions = placedQuestions(several, ['Message'], { text: '' });
    expect(sendLabel(questions)).toEqual({ title: '1 of 2 answered', ready: false });
    expect(draftAnswer(several, ['Message'], { text: '' })).toBeNull();
  });

  it('never needs a pick: words alone send, from the reply box or one question (D-643)', () => {
    const replied = placedQuestions(several, [], { text: 'Not yet' });
    expect(replied.map(question => question.answered)).toEqual([true, true]);
    expect(sendLabel(replied)).toEqual({ title: 'Send reply', ready: true });
    expect(draftAnswer(several, [], { text: 'Not yet' })).toEqual({ picks: ['', ''], text: 'Not yet' });
    expect(sendLabel(placedQuestions(several, [], own('At most 3')))).toEqual({ title: 'Send answer', ready: true });
    expect(draftAnswer(several, [], own('At most 3'))).toEqual({ picks: ['', ''], text: 'Previews → At most 3' });
    // A pick on one question and words on the reply: both go, the other question left open.
    expect(draftAnswer(several, ['Message'], { text: 'Not yet' })).toEqual({ picks: ['Message', ''], text: 'Not yet' });
    expect(sendLabel(placedQuestions(several, ['Message'], { text: 'Not yet' }))).toEqual({ title: 'Send answer', ready: true });
  });

  it('puts a pick in front of own words, which are kept behind it', () => {
    expect(questionWords(several, ['Message', 'Row'], own('At most 3'))).toEqual(['', '']);
    expect(draftAnswer(several, ['Message', 'Row'], own('At most 3'))).toEqual({ picks: ['Message', 'Row'] });
    expect(questionWords(several, ['Message', ''], own('At most 3'))).toEqual(['', 'At most 3']);
  });

  it('waits for the reply box to say what an option needs, and sends them together', () => {
    const [, second] = placedQuestions(several, ['Message', 'Other'], own('kept'));
    expect(second).toMatchObject({ answered: false, needsWords: true });
    expect(draftAnswer(several, ['Message', 'Other'], own('kept'))).toBeNull();
    // A picked question has no words of its own: the ones kept behind it don't count.
    expect(questionWords(several, ['Message', 'Other'], own('kept'))).toEqual(['', '']);
    const reply = { ...own('kept'), text: 'A grid' };
    expect(placedQuestions(several, ['Message', 'Other'], reply)[1]).toMatchObject({ answered: true });
    expect(placedQuestions(several, ['Message', 'Other'], reply)[1].needsWords).toBeUndefined();
    expect(draftAnswer(several, ['Message', 'Other'], reply)).toEqual({ picks: ['Message', 'Other'], text: 'A grid' });
  });

  it('says when a reply typed on the full approval goes too', () => {
    expect(replyBesideAnswers(several, [], { text: ' Also this ' })).toEqual({ label: 'Your reply goes with these answers', text: 'Also this' });
    expect(replyBesideAnswers(several, [], { text: '' })).toBeNull();
    expect(draftAnswer(several, ['Message', 'Row'], { text: 'Also this' })).toEqual({ picks: ['Message', 'Row'], text: 'Also this' });
  });

  it('lets each question be dictated into, in a box of its own', () => {
    expect(answerBoxes(several)).toEqual(['reply', ownWordsBox(several, 0), ownWordsBox(several, 1)]);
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
    expect(left(one, ['No'], { text: 'Smaller steps' })).toBeNull();
    expect(draftAnswer(one, ['No'], { text: 'Smaller steps' })).toEqual({ picks: ['No'], text: 'Smaller steps' });
  });

  it('has nothing to say once every question is answered', () => {
    expect(left(several, ['Message'], own('At most 3'))).toBeNull();
    expect(left(one, ['Yes'])).toBeNull();
  });
});

describe('a question that changes', () => {
  const reworded: NotifyItem = { ...several, questions: [several.questions![0], { title: 'Delete old previews?', choices: [{ label: 'Delete' }] }] };

  it('ends the typing, and keeps the words to copy instead of sending them', () => {
    const box = ownWordsBox(several, 1);
    expect(boxStands(several, box)).toBe(true);
    expect(boxStands(reworded, box)).toBe(false);
    expect(strandedWords(several, own('Three thumbnails'))).toEqual([]);
    expect(strandedWords(reworded, own('Three thumbnails'))).toMatchObject([{ box, text: 'Three thumbnails' }]);
    expect(placedQuestions(reworded, ['Message'], own('Three thumbnails'))[1].answered).toBe(false);
  });

  it('keeps the reply box, where an option that needs words takes them, through any update', () => {
    expect(boxStands(several, 'reply')).toBe(true);
    expect(boxStands(reworded, 'reply')).toBe(true);
  });
});

it('treats a reworded title as a new question on a card that asks one thing', () => {
  const approve: NotifyItem = { ...base, ui: 'approve', title: 'Run it on staging?' };
  const plain: NotifyItem = { ...base, ui: 'options', title: 'Run it on staging?', choices: [{ label: 'Yes' }, { label: 'No' }] };
  for (const asked of [approve, plain]) {
    const box = ownWordsBox(asked, 0);
    const draft = { text: '', words: { [box]: 'Yes, go ahead' } };
    expect(draftAnswer(asked, [], draft)).toEqual({ picks: [''], text: 'Yes, go ahead' });
    const reworded = { ...asked, title: 'Delete the table on production?' };
    expect(boxStands(reworded, box)).toBe(false);
    expect(strandedWords(reworded, draft)).toMatchObject([{ box, text: 'Yes, go ahead' }]);
    expect(draftAnswer(reworded, [], draft)).toBeNull();
  }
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
  const words = (text: string, note = '') => ({ text: note, words: { [ownWordsBox(one, 0)]: text } });

  it('sends own words as the reply', () => {
    expect(placedQuestions(one, [], words('Later'))[0]).toMatchObject({ title: null, answered: true, own: { text: 'Later' } });
    expect(draftAnswer(one, [], words('Later'))).toEqual({ picks: [''], text: 'Later' });
  });

  it('sets own words aside for a pick, and sends the pick alone', () => {
    expect(placedQuestions(one, ['Yes'], words('Later'))[0]).toMatchObject({ answered: true, own: { text: '' } });
    expect(draftAnswer(one, ['Yes'], words('Later'))).toEqual({ picks: ['Yes'] });
    // Taken off again, the words are back.
    expect(placedQuestions(one, [], words('Later'))[0].own?.text).toBe('Later');
  });

  it('keeps a note made on the full approval with its pick', () => {
    expect(replyBesideAnswers(one, ['Yes'], words('', 'After lunch'))).toEqual({ label: 'Your note goes with this answer', text: 'After lunch' });
    expect(draftAnswer(one, ['Yes'], words('', 'After lunch'))).toEqual({ picks: ['Yes'], text: 'After lunch' });
    // Editing the note takes no pick's place; words of the person's own do.
    expect(replacedPick(one, { at: 0, box: 'reply' })).toBeUndefined();
    expect(replacedPick(one, { at: 0, box: ownWordsBox(one, 0) })).toBe(0);
  });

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
    expect(placedQuestions(ask, [], { text: 'Monday' })[0]).toMatchObject({ answered: true, options: [{ label: 'Monday', on: true }], own: { text: '' } });
    expect(placedQuestions(ask, [], { text: 'Friday' })[0]).toMatchObject({ answered: true, options: [{ on: false }], own: { text: 'Friday' } });
  });

  it('brings back what was typed when a suggestion is taken off', () => {
    const ask: NotifyItem = { ...base, ui: 'ask', suggestions: ['Monday', 'Tuesday'] };
    const typed = withSuggestion(ask, { picks: [], text: 'After the freeze' }, 'Monday');
    expect(typed.text).toBe('Monday');
    expect(withSuggestion(ask, withSuggestion(ask, typed, 'Tuesday'), '').text).toBe('After the freeze');
    expect(strandedWords(ask, typed)).toEqual([]);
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
