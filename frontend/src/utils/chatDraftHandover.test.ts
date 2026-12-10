import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchDraft } from './launchOutline';

async function shownError() {
  const { useErrorStore } = await import('../stores/errorStore');
  return useErrorStore.getState().currentError;
}

const draft = (text: string, extra: Partial<LaunchDraft> = {}): LaunchDraft => ({ text, selectionStart: text.length, selectionEnd: text.length, focused: false, send: false, ...extra });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-27T10:00:00.000Z'));
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('chat draft handover (T-132, review 1781 SF-4)', () => {
  it('keeps one waiting handover per chat tab: a newer one for another tab drops none', async () => {
    const { acceptChatDraft, handOverChatDraft } = await import('./chatDraftHandover');
    handOverChatDraft('panel-a', draft('for a'));
    handOverChatDraft('panel-b', draft('for b'));
    const takenA: string[] = [];
    const takenB: string[] = [];
    acceptChatDraft('panel-a', taken => takenA.push(taken.text))();
    acceptChatDraft('panel-b', taken => takenB.push(taken.text))();
    expect(takenA).toEqual(['for a']);
    expect(takenB).toEqual(['for b']);
  });

  it('an Enter waits with an absolute deadline: a chat that mounts after it takes the text, past its deadline, and does not send', async () => {
    const { acceptChatDraft, handOverChatDraft, sendDeadline } = await import('./chatDraftHandover');
    handOverChatDraft('panel-a', draft('ship it', { send: true, sendBy: Date.now() + 60_000 }));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const taken: LaunchDraft[] = [];
    acceptChatDraft('panel-a', item => taken.push(item));
    expect(taken).toHaveLength(1);
    expect(sendDeadline(taken[0], 5000)).toBeLessThan(Date.now());
  });

  it('tells the person when an Enter waiting for its chat expires unsent, and the text is kept', async () => {
    const { acceptChatDraft, handOverChatDraft } = await import('./chatDraftHandover');
    handOverChatDraft('panel-a', draft('ship it', { send: true, sendBy: Date.now() + 60_000 }));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(await shownError()).toBeNull();
    await vi.advanceTimersByTimeAsync(1_001);
    expect(JSON.stringify(await shownError())).toMatch(/not sent/i);
    const taken: string[] = [];
    acceptChatDraft('panel-a', item => taken.push(item.text));
    expect(taken).toEqual(['ship it']);
  });

  it('a chat that takes the Enter in time says nothing, and the deadline is the one handed over', async () => {
    const { acceptChatDraft, handOverChatDraft, sendDeadline } = await import('./chatDraftHandover');
    const sendBy = Date.now() + 60_000;
    handOverChatDraft('panel-a', draft('ship it', { send: true, sendBy }));
    await vi.advanceTimersByTimeAsync(1000);
    const taken: LaunchDraft[] = [];
    acceptChatDraft('panel-a', item => taken.push(item));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await shownError()).toBeNull();
    expect(sendDeadline(taken[0], 5000)).toBe(sendBy);
    // The launch outline's own Enter has no deadline of its own: the default from now.
    expect(sendDeadline(draft('x', { send: true }), 5000)).toBe(Date.now() + 5000);
  });
});

describe('a handed-over Enter waits for the window\'s link (QA 1781 F-1)', () => {
  it('waits while the link is down or the chat cannot send, sends once both are ready, and gives up past its deadline', async () => {
    const { pendingSendStep } = await import('./chatDraftHandover');
    const pending = { until: 1000 };
    expect(pendingSendStep(pending, { edited: false, now: 500, sendDisabled: false, linkUp: false })).toBe('wait');
    expect(pendingSendStep(pending, { edited: false, now: 500, sendDisabled: true, linkUp: true })).toBe('wait');
    expect(pendingSendStep(pending, { edited: false, now: 500, sendDisabled: false, linkUp: true })).toBe('send');
    expect(pendingSendStep(pending, { edited: false, now: 1001, sendDisabled: false, linkUp: true })).toBe('expired');
    expect(pendingSendStep(pending, { edited: true, now: 500, sendDisabled: false, linkUp: true })).toBe('edited');
  });
});

describe('the note beside a handed-over text (QA 1781 F-2, D-22)', () => {
  it('stays while the box holds that text and goes once it is edited or sent', async () => {
    const { draftNoteStays } = await import('./chatDraftHandover');
    expect(draftNoteStays({ text: 'ship it' }, 'ship it')).toBe(true);
    expect(draftNoteStays({ text: 'ship it' }, 'ship it now')).toBe(false);
    expect(draftNoteStays({ text: 'ship it' }, '')).toBe(false);
  });
});

describe('the note beside a handed-over text outlives a remount of its chat (review 1781 round 4)', () => {
  it('is remembered per chat tab until it is cleared', async () => {
    const { rememberDraftNote, rememberedDraftNote } = await import('./chatDraftHandover');
    const note = { text: 'ship it', note: 'Not sent: Build box didn\'t answer within a minute. Press Enter to send.' };
    rememberDraftNote('panel-a', note);
    expect(rememberedDraftNote('panel-a')).toEqual(note);
    expect(rememberedDraftNote('panel-b')).toBeNull();
    rememberDraftNote('panel-a', null);
    expect(rememberedDraftNote('panel-a')).toBeNull();
  });
});

describe('a handed-over draft and the draft already in the box (#1781 review F-1)', () => {
  it('conflicts with other text, or with attachments whatever the text', async () => {
    const { draftConflicts } = await import('./chatDraftHandover');
    expect(draftConflicts('ship it', { text: 'half a thought', attachments: 0 })).toBe(true);
    expect(draftConflicts('ship it', { text: 'ship it', attachments: 1 })).toBe(true);
    expect(draftConflicts('ship it', { text: '', attachments: 2 })).toBe(true);
  });

  it('does not conflict with an empty box, or the same text', async () => {
    const { draftConflicts } = await import('./chatDraftHandover');
    expect(draftConflicts('ship it', { text: '', attachments: 0 })).toBe(false);
    expect(draftConflicts('ship it', { text: '  ship it ', attachments: 0 })).toBe(false);
  });
});

describe('a handed-over Enter with files (T-200)', () => {
  it('waits for every file with no deadline, never sends without one that failed, and keeps the usual checks once they are in', async () => {
    const { pendingSendStep } = await import('./chatDraftHandover');
    const pending = { until: 1000 };
    // Copying: wait, even long past the deadline and with the chat able to send.
    expect(pendingSendStep(pending, { edited: false, now: 9_999_999, sendDisabled: false, linkUp: true, files: 'attaching' })).toBe('wait');
    expect(pendingSendStep(pending, { edited: false, now: 500, sendDisabled: false, linkUp: true, files: 'failed' })).toBe('failed');
    // An edit still wins: the person took the message over.
    expect(pendingSendStep(pending, { edited: true, now: 500, sendDisabled: false, linkUp: true, files: 'failed' })).toBe('edited');
    expect(pendingSendStep(pending, { edited: false, now: 500, sendDisabled: false, linkUp: true, files: 'attached' })).toBe('send');
    expect(pendingSendStep(pending, { edited: false, now: 500, sendDisabled: false, linkUp: false, files: 'attached' })).toBe('wait');
    expect(pendingSendStep(pending, { edited: false, now: 1001, sendDisabled: false, linkUp: true, files: 'attached' })).toBe('expired');
  });

  it('says which files kept the message back, or that one was removed', async () => {
    const { handoverFilesNote } = await import('./chatDraftHandover');
    expect(handoverFilesNote(['a.pdf'])).toBe('Not sent: a.pdf could not be attached. Your message waits here with the rest: attach it again, or press Enter to send without.');
    expect(handoverFilesNote(['a.pdf', 'b.zip', 'c.mov'])).toMatch(/^Not sent: a\.pdf, b\.zip and c\.mov could not be attached\..*attach them again/);
    expect(handoverFilesNote([])).toBe('Not sent: a file was removed before it was attached. Press Enter to send the message as it is now.');
  });
});

describe('a handed-over message\'s files, each with its own chip (T-202 review)', () => {
  it('counts each handed name once per chip, so another file in the box does not stand in for a removed one', async () => {
    const { everyFileAttached } = await import('./chatDraftHandover');
    expect(everyFileAttached([{ name: 'a.pdf' }, { name: 'b.zip' }], [{ name: 'b.zip' }, { name: 'a.pdf' }])).toBe(true);
    expect(everyFileAttached([{ name: 'a.pdf' }, { name: 'b.zip' }], [{ name: 'a.pdf' }, { name: 'dropped.txt' }])).toBe(false);
    expect(everyFileAttached([{ name: 'a.pdf' }, { name: 'a.pdf' }], [{ name: 'a.pdf' }])).toBe(false);
    expect(everyFileAttached([], [{ name: 'x' }])).toBe(true);
  });

  it('tells the chat showing a tab of a note kept for it after it rendered', async () => {
    const { onDraftNote, rememberDraftNote } = await import('./chatDraftHandover');
    const seen: Array<string | null> = [];
    const stop = onDraftNote('tab-r', note => seen.push(note?.note ?? null));
    rememberDraftNote('tab-r', { text: 'hi', note: 'Not sent: redrawn' });
    rememberDraftNote('other', { text: 'x', note: 'elsewhere' });
    rememberDraftNote('tab-r', null);
    stop();
    rememberDraftNote('tab-r', { text: 'hi', note: 'after' });
    expect(seen).toEqual(['Not sent: redrawn', null]);
    rememberDraftNote('tab-r', null);
  });
});
