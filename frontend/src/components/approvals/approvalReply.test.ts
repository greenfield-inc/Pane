import { describe, expect, it } from 'vitest';
import type { NotifyItem } from '../../../../shared/types/notify';
import { missesWords, optionBox, parseStoredDraft, pickedAnswer, pickedWords, questionsAnswer, replyWords, standingPicks, storedDraft, withBoxText, withBoxWords, withPick } from '../../../../shared/approvalReply';

const card = (extra: Partial<NotifyItem>): NotifyItem => ({
  id: 'n-1', ui: 'options', state: 'waiting', createdAt: 0, title: 'Email the print shop?',
  choices: [{ label: 'Send it', recommended: true }, { label: 'Change something', detail: 'Nothing goes out.', needsText: true }],
  source: { agent: 'Claude', name: 'shop' },
  ...extra,
});

describe('an option that needs words', () => {
  it('sends nothing until there are words, then sends them with the pick', () => {
    expect(missesWords(card({}), ['Change something'], ['  '])).toBe(true);
    expect(pickedAnswer(card({}), ['Change something'], [' '])).toBeNull();
    expect(pickedAnswer(card({}), ['Change something'], ['Say by Friday'])).toEqual({ picks: ['Change something'], text: 'Say by Friday' });
  });

  it('leaves out words typed for an option the person moved off', () => {
    expect(pickedAnswer(card({}), ['Send it'], ['Say by Friday'])).toEqual({ picks: ['Send it'] });
    expect(pickedAnswer(card({}), ['Send it'], ['Say by Friday'], 'and copy Sam')).toEqual({ picks: ['Send it'], text: 'and copy Sam' });
  });

  it('names each question’s words when several were asked', () => {
    const several = card({ choices: undefined, questions: [
      { title: 'Send the labels?', choices: [{ label: 'Yes' }, { label: 'Change something', needsText: true }] },
      { title: 'Copy Sam?', choices: [{ label: 'Yes' }, { label: 'Someone else', needsText: true }] },
    ] });
    expect(pickedAnswer(several, ['Change something', 'Someone else'], ['Bigger type', ''])).toBeNull();
    expect(replyWords(several, ['Change something', 'Someone else'], ['Bigger type', 'Ana'], 'Thanks'))
      .toBe('Send the labels? Change something: Bigger type\nCopy Sam? Someone else: Ana\nThanks');
  });

  it('opens no box where words can’t be sent', () => {
    expect(pickedAnswer(card({ optionsOnly: true }), ['Change something'])).toEqual({ choice: 'Change something' });
  });
});

describe('a draft after the card was updated', () => {
  const updated = (detail: string) => card({
    version: 2,
    choices: [{ label: 'Send it' }, { label: 'Wait', detail }],
    versions: [{ version: 1, at: 0, title: 'Email the print shop?', choices: [{ label: 'Send it' }, { label: 'Wait', detail: 'Until Monday' }] }],
  });
  it('keeps a pick whose option reads the same, and drops one that was reworded', () => {
    expect(standingPicks(updated('Until Monday'), { picks: ['Wait'], text: '', version: 1 })).toEqual(['Wait']);
    expect(standingPicks(updated('Until June'), { picks: ['Wait'], text: '', version: 1 })).toEqual(['']);
    // Another question: a pick with nothing written is asked again.
    expect(standingPicks({ ...updated('Until Monday'), title: 'Email the baker?' }, { picks: ['Wait'], text: '', version: 1 })).toEqual(['']);
  });
});

describe("an option's own words", () => {
  const asks = (detail: string, version = 1) => card({
    version,
    choices: [{ label: 'Change the title', detail, needsText: true }, { label: 'Change the image', needsText: true }],
    ...(version === 2 && { versions: [{ version: 1, at: 0, title: 'Email the print shop?', choices: [{ label: 'Change the title', detail: 'On the flyer', needsText: true }, { label: 'Change the image', needsText: true }] }] }),
  });
  const words = (item: NotifyItem, draft: Parameters<typeof pickedWords>[2]) => pickedWords(item, standingPicks(item, draft), draft);
  const before = asks('On the flyer');
  const titled = withBoxText(withPick(before, { picks: [], text: '' }, 0, 'Change the title'), optionBox(before, 0, 'Change the title'), 'Make it shorter');

  it('never show under another option, and are there again when theirs is picked again', () => {
    const image = withPick(before, titled, 0, 'Change the image');
    expect(words(before, image)).toEqual(['']);
    expect(words(before, withPick(before, image, 0, 'Change the title'))).toEqual(['Make it shorter']);
  });

  it('keep a late transcript on the option it was spoken for', () => {
    const image = withPick(before, titled, 0, 'Change the image');
    const late = withBoxWords(image, optionBox(before, 0, 'Change the title'), 'and bigger');
    expect(words(before, late)).toEqual(['']);
    expect(words(before, withPick(before, late, 0, 'Change the title'))).toEqual(['Make it shorter and bigger']);
  });

  it('stay with an option an update left alone, and not with one it reworded', () => {
    expect(words(asks('On the flyer', 2), titled)).toEqual(['Make it shorter']);
    expect(words({ ...asks('On the flyer', 2), title: 'Email the print shop today?' }, titled)).toEqual(['Make it shorter']);
    const reworded = asks('On the poster', 2);
    expect(words(reworded, withPick(reworded, titled, 0, 'Change the title'))).toEqual(['']);
  });
});

describe('a stored draft', () => {
  const draft = { picks: ['Change something'], words: { box: 'Say by Friday' }, text: 'Thanks', version: 2 };
  const day = 24 * 60 * 60 * 1000;
  it('comes back as it was left, and is dropped after a month or when it can’t be read', () => {
    expect(parseStoredDraft(storedDraft(draft, 0), 29 * day)).toEqual(draft);
    expect(parseStoredDraft(storedDraft(draft, 0), 31 * day)).toBeNull();
    expect(parseStoredDraft('{"picks":3}')).toBeNull();
    expect(parseStoredDraft('not json')).toBeNull();
  });
  it('takes dictated words after what the box holds', () => {
    expect(withBoxWords(draft, 'reply', 'and copy Sam').text).toBe('Thanks and copy Sam');
    expect(withBoxWords(draft, 'box', 'for Ana').words).toEqual({ box: 'Say by Friday for Ana' });
  });
});

describe('a pick or typed words on each question', () => {
  const several = (extra: Partial<NotifyItem> = {}) => card({ choices: undefined, takesQuestionWords: true, questions: [
    { title: 'Ship when?', choices: [{ label: 'Today' }, { label: 'Monday' }] },
    { title: 'Who tells customers?', choices: [{ label: 'Support' }, { label: 'Other', needsText: true }] },
  ], ...extra });

  it('is one answer per question on a machine that takes them', () => {
    expect(questionsAnswer(several(), ['Monday', ''], ['', ' Sam '])).toEqual({ answers: [{ pick: 'Monday' }, { words: 'Sam' }] });
    expect(questionsAnswer(several(), ['Monday', 'Other'], ['after lunch', 'Sam'])).toEqual({ answers: [{ pick: 'Monday', words: 'after lunch' }, { pick: 'Other', words: 'Sam' }] });
  });

  it('is one reply naming each question on an older machine, with every word in it', () => {
    const older = several({ takesQuestionWords: undefined });
    expect(questionsAnswer(older, ['Monday', ''], ['after lunch', 'Sam'])).toEqual({ picks: ['Monday', ''], text: 'Ship when? → Monday: after lunch\nWho tells customers? → Sam' });
  });

  it('is a reply too when a question is still open or the reply box is used', () => {
    expect(questionsAnswer(several(), ['', ''], ['', 'Sam'])).toEqual({ picks: ['', ''], text: 'Who tells customers? → Sam' });
    expect(questionsAnswer(several(), ['Monday', ''], ['', 'Sam'], 'Can it wait?')).toEqual({ picks: ['Monday', ''], text: 'Who tells customers? → Sam\nCan it wait?' });
  });

  it('is picks alone as before when nothing is typed, and nothing when the words can’t go', () => {
    expect(questionsAnswer(several(), ['Monday', 'Support'], [])).toEqual({ picks: ['Monday', 'Support'] });
    expect(questionsAnswer(several(), ['Monday', ''], [])).toBeNull();
    expect(questionsAnswer(several(), ['Monday', 'Other'], ['after lunch', ''])).toBeNull();
    expect(questionsAnswer(several({ takesQuestionWords: undefined, optionsOnly: true }), ['Monday', ''], ['', 'Sam'])).toBeNull();
  });
});

describe('what a card sends', () => {
  const options = card({ choices: [{ label: 'Yes' }, { label: 'No' }] });
  it('F-5: is a reply when anything is typed, the pick alone otherwise, and a note on a prompt that takes only its options', () => {
    expect(pickedAnswer(options, ['Yes'])).toEqual({ picks: ['Yes'] });
    expect(pickedAnswer(options, [''], [], 'Can this be undone?')).toEqual({ picks: [''], text: 'Can this be undone?' });
    expect(pickedAnswer(card({ ui: 'ask', choices: undefined }), [], [], ' main ')).toEqual({ picks: [], text: 'main' });
    expect(pickedAnswer(card({ ui: 'approve', choices: undefined }), ['Deny'], [], 'Not on Friday')).toEqual({ picks: ['Deny'], text: 'Not on Friday' });
    expect(pickedAnswer({ ...options, agentPrompt: { yes: 'Yes', no: 'No' } }, ['No'], [], 'too broad')).toEqual({ choice: 'No', note: 'too broad' });
    expect(pickedAnswer({ ...options, optionsOnly: true }, [''], [], 'Teal')).toBeNull();
  });
});
