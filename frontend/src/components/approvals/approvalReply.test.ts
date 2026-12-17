import { describe, expect, it } from 'vitest';
import type { NotifyItem } from '../../../../shared/types/notify';
import { canSendReply, missesWords, notedAnswer, parseStoredDraft, pickedAnswer, questionsAnswer, standingPicks, storedDraft, withBoxWords } from '../../../../shared/approvalReply';

const card = (extra: Partial<NotifyItem>): NotifyItem => ({
  id: 'n-1', ui: 'options', state: 'waiting', createdAt: 0, title: 'Email the print shop?',
  choices: [{ label: 'Send it', recommended: true }, { label: 'Change something', detail: 'Nothing goes out.', needsText: true }],
  source: { agent: 'Claude', name: 'shop' },
  ...extra,
});

describe('a card never needs a pick (D-643)', () => {
  const several = card({ choices: undefined, questions: [
    { title: 'Ship when?', choices: [{ label: 'Monday' }, { label: 'Friday' }] },
    { title: 'Who tells customers?', choices: [{ label: 'Support' }, { label: 'Sales' }] },
  ] });

  it('sends typed words alone, on one question or several, as a reply with nothing picked', () => {
    expect(pickedAnswer(card({}), [], 'Wait for the new logo')).toEqual({ picks: [''], text: 'Wait for the new logo' });
    expect(canSendReply(card({}), [], 'Wait for the new logo')).toBe(true);
    expect(pickedAnswer(several, ['', ''], 'Hold both until the audit')).toEqual({ picks: ['', ''], text: 'Hold both until the audit' });
    expect(canSendReply(several, [], 'Hold both until the audit')).toBe(true);
    expect(pickedAnswer(several, ['Monday', ''], 'Ask Sales')).toEqual({ picks: ['Monday', ''], text: 'Ask Sales' });
    expect(pickedAnswer(card({ ui: 'approve', choices: undefined }), [], 'Not yet')).toEqual({ picks: [''], text: 'Not yet' });
  });

  it('still needs every pick when nothing is typed', () => {
    expect(canSendReply(several, ['Monday', ''], '')).toBe(false);
    expect(canSendReply(several, ['Monday', 'Sales'], '')).toBe(true);
  });
});

describe('an option that needs words', () => {
  it('sends nothing until the reply box has words, then sends them with the pick', () => {
    expect(missesWords(card({}), ['Change something'], '  ')).toBe(true);
    expect(missesWords(card({}), ['Change something'], 'Say by Friday')).toBe(false);
    expect(pickedAnswer(card({}), ['Change something'], ' ')).toBeNull();
    expect(canSendReply(card({}), ['Change something'])).toBe(false);
    expect(pickedAnswer(card({}), ['Change something'], ' Say by Friday ')).toEqual({ picks: ['Change something'], text: 'Say by Friday' });
    expect(canSendReply(card({}), ['Change something'], 'Say by Friday')).toBe(true);
  });

  it('holds nothing once the person moves to an option that needs no words', () => {
    expect(missesWords(card({}), ['Send it'])).toBe(false);
    expect(pickedAnswer(card({}), ['Send it'])).toEqual({ picks: ['Send it'] });
    expect(pickedAnswer(card({}), ['Send it'], 'and copy Sam')).toEqual({ picks: ['Send it'], text: 'and copy Sam' });
  });

  it('holds every question until the reply box has words when several were asked', () => {
    const several = card({ choices: undefined, questions: [
      { title: 'Send the labels?', choices: [{ label: 'Yes' }, { label: 'Change something', needsText: true }] },
      { title: 'Copy Sam?', choices: [{ label: 'Yes' }, { label: 'No' }] },
    ] });
    expect(pickedAnswer(several, ['Change something', 'Yes'])).toBeNull();
    expect(pickedAnswer(several, ['Change something', 'Yes'], 'Bigger type')).toEqual({ picks: ['Change something', 'Yes'], text: 'Bigger type' });
    expect(questionsAnswer(several, ['Change something', 'Yes'], [])).toBeNull();
    expect(questionsAnswer(several, ['Change something', 'Yes'], [], 'Bigger type')).toEqual({ picks: ['Change something', 'Yes'], text: 'Bigger type' });
  });

  it('holds nothing where words can’t be sent, and an Override waits for them too', () => {
    expect(pickedAnswer(card({ optionsOnly: true }), ['Change something'])).toEqual({ choice: 'Change something' });
    expect(notedAnswer(card({}), ['Change something'])).toBeNull();
    expect(notedAnswer(card({}), ['Change something'], 'Say by Friday')).toEqual({ choice: 'Change something', note: 'Say by Friday' });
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
    // With the reply box written, the pick stays through a reworded title.
    expect(standingPicks({ ...updated('Until Monday'), title: 'Email the baker?' }, { picks: ['Wait'], text: 'by noon', version: 1 })).toEqual(['Wait']);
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
    { title: 'Who tells customers?', choices: [{ label: 'Support' }, { label: 'Other' }] },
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
    expect(questionsAnswer(several({ takesQuestionWords: undefined, optionsOnly: true }), ['Monday', ''], ['', 'Sam'])).toBeNull();
  });
});

describe('what a card sends', () => {
  const options = card({ choices: [{ label: 'Yes' }, { label: 'No' }] });
  it('F-5: is a reply when anything is typed, the pick alone otherwise, and a note on a prompt that takes only its options', () => {
    expect(pickedAnswer(options, ['Yes'])).toEqual({ picks: ['Yes'] });
    expect(pickedAnswer(options, [''], 'Can this be undone?')).toEqual({ picks: [''], text: 'Can this be undone?' });
    expect(pickedAnswer(card({ ui: 'ask', choices: undefined }), [], ' main ')).toEqual({ picks: [], text: 'main' });
    expect(pickedAnswer(card({ ui: 'approve', choices: undefined }), ['Deny'], 'Not on Friday')).toEqual({ picks: ['Deny'], text: 'Not on Friday' });
    expect(pickedAnswer({ ...options, agentPrompt: { yes: 'Yes', no: 'No' } }, ['No'], 'too broad')).toEqual({ choice: 'No', note: 'too broad' });
    expect(pickedAnswer({ ...options, optionsOnly: true }, [''], 'Teal')).toBeNull();
  });
});
