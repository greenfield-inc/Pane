import { describe, expect, it } from 'vitest';
import type { NotifyItem } from '../../../../shared/types/notify';
import { canSendReply, notedAnswer, parseStoredDraft, partialSendLabel, pickedAnswer, standingPicks, storedDraft, withBoxWords } from '../../../../shared/approvalReply';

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

  it('sends some picks without the rest, and says how many', () => {
    expect(canSendReply(several, ['', ''], '')).toBe(false);
    expect(canSendReply(several, ['Monday'], '')).toBe(true);
    expect(pickedAnswer(several, ['Monday'], '')).toEqual({ picks: ['Monday', ''] });
    expect(partialSendLabel(several, ['Monday'], '')).toBe('Send 1 of 2 answers');
    expect(partialSendLabel(several, ['Monday', 'Sales'], '')).toBeNull();
    expect(partialSendLabel(several, ['Monday'], 'Ask Sales')).toBeNull();
    expect(partialSendLabel(card({}), ['Send it'], '')).toBeNull();
  });
});

describe('an option an older agent marked needsText', () => {
  it('sends on its own, like any pick, with words or without (D-653)', () => {
    expect(canSendReply(card({}), ['Change something'])).toBe(true);
    expect(pickedAnswer(card({}), ['Change something'], ' ')).toEqual({ picks: ['Change something'] });
    expect(pickedAnswer(card({}), ['Change something'], ' Say by Friday ')).toEqual({ picks: ['Change something'], text: 'Say by Friday' });
    expect(notedAnswer(card({}), ['Change something'])).toEqual({ choice: 'Change something' });
    const several = card({ choices: undefined, questions: [
      { title: 'Send the labels?', choices: [{ label: 'Yes' }, { label: 'Change something', needsText: true }] },
      { title: 'Copy Sam?', choices: [{ label: 'Yes' }, { label: 'No' }] },
    ] });
    expect(pickedAnswer(several, ['Change something', 'Yes'])).toEqual({ picks: ['Change something', 'Yes'] });
  });
});

describe('a draft after the card was updated', () => {
  const updated = (detail: string) => card({
    version: 2,
    choices: [{ label: 'Send it' }, { label: 'Wait', detail }],
    versions: [{ version: 1, at: 0, title: 'Email the print shop?', choices: [{ label: 'Send it' }, { label: 'Wait', detail: 'Until Monday' }] }],
  });
  it('clears every pick on a new version, and keeps them on the one they were made on (D-653)', () => {
    expect(standingPicks(updated('Until Monday'), { picks: ['Wait'], text: 'by noon', version: 1 })).toEqual([]);
    expect(standingPicks(updated('Until Monday'), { picks: ['Wait'], text: '', version: 2 })).toEqual(['Wait']);
    expect(standingPicks(updated('Until Monday'), { picks: ['Wait'], text: '' })).toEqual(['Wait']);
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
