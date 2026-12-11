import { describe, expect, it } from 'vitest';
import type { NotifyItem } from '../../../../shared/types/notify';
import { missesWords, parseStoredDraft, pickedAnswer, replyWords, standingPicks, storedDraft, withBoxWords } from '../../../../shared/approvalReply';

const card = (extra: Partial<NotifyItem>): NotifyItem => ({
  id: 'n-1', ui: 'options', state: 'waiting', createdAt: 0, title: 'Email the print shop?',
  choices: [{ label: 'Send it', recommended: true }, { label: 'Change something', detail: 'Nothing goes out.', needsText: true }],
  source: { agent: 'Claude', name: 'shop' },
  ...extra,
} as NotifyItem);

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
    versions: [{ version: 1, title: 'Email the print shop?', choices: [{ label: 'Send it' }, { label: 'Wait', detail: 'Until Monday' }] }] as NotifyItem['versions'],
  });
  it('keeps a pick whose option reads the same, and drops one that was reworded', () => {
    expect(standingPicks(updated('Until Monday'), { picks: ['Wait'], text: '', version: 1 })).toEqual(['Wait']);
    expect(standingPicks(updated('Until June'), { picks: ['Wait'], text: '', version: 1 })).toEqual(['']);
  });
});

describe('a stored draft', () => {
  const draft = { picks: ['Change something'], words: ['Say by Friday'], text: 'Thanks', version: 2 };
  const day = 24 * 60 * 60 * 1000;
  it('comes back as it was left, and is dropped after a month or when it can’t be read', () => {
    expect(parseStoredDraft(storedDraft(draft, 0), 29 * day)).toEqual(draft);
    expect(parseStoredDraft(storedDraft(draft, 0), 31 * day)).toBeNull();
    expect(parseStoredDraft('{"picks":3}')).toBeNull();
    expect(parseStoredDraft('not json')).toBeNull();
  });
  it('takes dictated words after what the box holds', () => {
    expect(withBoxWords(draft, 'reply', 'and copy Sam').text).toBe('Thanks and copy Sam');
    expect(withBoxWords(draft, 1, 'Ana').words).toEqual(['Say by Friday', 'Ana']);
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
