import { beforeEach, describe, expect, it } from 'vitest';

import { clearReplyDrafts, keepReplyDraft, replyDraft } from './replyDrafts';

describe('reply drafts', () => {
  beforeEach(clearReplyDrafts);

  it('gives back what was typed on a card after leaving it', () => {
    expect(replyDraft('q1:1::note')).toBe('');
    keepReplyDraft('q1:1::note', 'Use the staging key, not');
    keepReplyDraft('q2:1::text', 'Yes');
    expect(replyDraft('q1:1::note')).toBe('Use the staging key, not');
    expect(replyDraft('q2:1::text')).toBe('Yes');
  });

  it('forgets a draft that was cleared', () => {
    keepReplyDraft('q1:1::note', 'Hold on');
    keepReplyDraft('q1:1::note', '');
    expect(replyDraft('q1:1::note')).toBe('');
  });

  it('keeps the 50 most recent, dropping the oldest', () => {
    for (let index = 0; index < 51; index += 1) keepReplyDraft(`q${index}`, `draft ${index}`);
    expect(replyDraft('q0')).toBe('');
    expect(replyDraft('q1')).toBe('draft 1');
    // Typing in an old one again makes it the newest.
    keepReplyDraft('q1', 'draft 1 more');
    keepReplyDraft('q51', 'draft 51');
    expect(replyDraft('q1')).toBe('draft 1 more');
    expect(replyDraft('q2')).toBe('');
  });
});
