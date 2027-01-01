import { describe, expect, it, vi } from 'vitest';

import { versionedValue } from '@/features/widgets/widgetSnapshot';

import { commandForWatchAnswer, openForWatch, openTargetForWatch, watchAnswerHandler, watchResult, type WatchAnswer, type WatchAnswerResult } from './watchAnswers';

describe('an answer tapped on the watch', () => {
  it('becomes the command an alert button sends, for the computer in the question id', () => {
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'approve' })).toEqual({ host: 'devbox', command: { type: 'answer', id: 'q-1', answer: { approved: true } } });
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'deny' })).toEqual({ host: 'devbox', command: { type: 'answer', id: 'q-1', answer: { approved: false } } });
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'choice:Merge: now' })).toEqual({ host: 'devbox', command: { type: 'answer', id: 'q-1', answer: { choice: 'Merge: now' } } });
  });

  it('names the version a button was drawn for, so the computer can refuse a tap on an older card', () => {
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'approve::v2' })).toEqual({ host: 'devbox', command: { type: 'answer', id: 'q-1', answer: { approved: true }, version: 2 } });
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'deny::v1' })).toEqual({ host: 'devbox', command: { type: 'answer', id: 'q-1', answer: { approved: false }, version: 1 } });
    // Only the last one is the version: a label may hold the same marks.
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'choice:plan::v2: retry queue::v12' })).toEqual({ host: 'devbox', command: { type: 'answer', id: 'q-1', answer: { choice: 'plan::v2: retry queue' }, version: 12 } });
    // A dictated reply is the watch's own words, never a version.
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'text:ship plan::v2' })).toEqual({ host: 'devbox', command: { type: 'answer', id: 'q-1', answer: { text: 'ship plan::v2' } } });
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'dismiss::v2' })).toBeNull();
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'choice:::v2' })).toBeNull();
  });

  it('keeps the label out of the logs: a versioned choice still starts with choice:', () => {
    // WatchLink.swift and PaneWatchApp.swift log a value unless it starts with `choice:` or `text:`.
    expect(versionedValue(3, 'choice:Ship it')).toBe('choice:Ship it::v3');
  });

  it('sends the displayed revision separately from dictated words', () => {
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'text:blue::v7', revision: '2' })).toEqual({
      host: 'devbox', command: { type: 'answer', id: 'q-1', version: 2, answer: { text: 'blue::v7' } },
    });
  });

  it('sends a dictated reply as text, and nothing for an empty one', () => {
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'text: Ship it: today ' })).toEqual({ host: 'devbox', command: { type: 'answer', id: 'q-1', answer: { text: 'Ship it: today' } } });
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'text:  ' })).toBeNull();
  });

  it('points Open on iPhone at the question, or at the Pane for a terminal prompt', () => {
    expect(openTargetForWatch('devbox:question:q-1')).toEqual({ hostProfileId: 'devbox', notifyId: 'q-1' });
    expect(openTargetForWatch('devbox:pane:apk')).toEqual({ hostProfileId: 'devbox', paneId: 'apk' });
    expect(openTargetForWatch('devbox')).toBeNull();
    expect(openTargetForWatch(':pane:apk')).toBeNull();
  });

  it('says so when Open on iPhone could not post its alert, and never that an answer may have been sent', async () => {
    const post = vi.fn(async () => undefined);
    expect(await openForWatch('devbox:question:q-1', { allowed: async () => true, post })).toMatchObject({ status: 'opened' });
    expect(post).toHaveBeenCalledWith({ hostProfileId: 'devbox', notifyId: 'q-1' });
    const failed = await openForWatch('devbox:pane:apk', { allowed: async () => true, post: async () => { throw new Error('boom'); } });
    expect(failed.status).toBe('retry');
    expect(failed.message).toMatch(/^Not opened/);
    const off = vi.fn(async () => undefined);
    expect((await openForWatch('devbox:pane:apk', { allowed: async () => false, post: off })).message).toMatch(/alerts are off/);
    expect(off).not.toHaveBeenCalled();
    expect((await openForWatch('devbox', { allowed: async () => true, post })).status).toBe('refused');
  });

  it('keeps a computer id and a notify id that hold colons', () => {
    expect(commandForWatchAnswer({ question: 'a:b:question:n:1', value: 'approve' })).toMatchObject({ host: 'a:b', command: { id: 'n:1' } });
  });

  it('is nothing for a terminal prompt, a missing id or a value the snapshot never offers', () => {
    expect(commandForWatchAnswer({ question: 'devbox:pane:apk', value: 'approve' })).toBeNull();
    expect(commandForWatchAnswer({ question: ':question:q-1', value: 'approve' })).toBeNull();
    expect(commandForWatchAnswer({ question: 'devbox:question:', value: 'approve' })).toBeNull();
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'choice:' })).toBeNull();
    expect(commandForWatchAnswer({ question: 'devbox:question:q-1', value: 'dismiss' })).toBeNull();
  });

  it('tells the watch what happened in the phone\'s own words', () => {
    expect(watchResult({ status: 'sent' })).toEqual({ status: 'sent', message: '' });
    expect(watchResult({ status: 'retry', message: 'Not sent: can\'t reach devbox.' })).toEqual({ status: 'retry', message: 'Not sent: can\'t reach devbox.' });
  });
});

describe('handling taps the native side hands over', () => {
  const tap: WatchAnswer = { token: 't1', question: 'devbox:question:q-1', value: 'approve' };

  it('sends each tap once, even when it is handed over again before it finishes', async () => {
    let release: (result: WatchAnswerResult) => void = () => undefined;
    const send = vi.fn(() => new Promise<WatchAnswerResult>(resolve => { release = resolve; }));
    const finish = vi.fn(async () => undefined);
    const settled = vi.fn();
    const handle = watchAnswerHandler({ take: async () => [tap], send, finish, settled });
    const first = handle();
    const second = handle();
    await second;
    release({ status: 'sent', message: '' });
    await first;
    expect(send).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith('t1', { status: 'sent', message: '' });
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('asks for a new snapshot after a refusal too, so a question answered elsewhere leaves the watch', async () => {
    const settled = vi.fn();
    const refused: WatchAnswerResult = { status: 'refused', message: 'Already answered by you on MacBook. Nothing was sent.' };
    await watchAnswerHandler({ take: async () => [tap], send: async () => refused, finish: async () => undefined, settled })();
    expect(settled).toHaveBeenCalledTimes(1);
    // A question that changed is refused the same way: the watch is told why and sent its new version.
    const changed = watchResult({ status: 'refused', changed: true, message: 'This question changed: auth-refactor updated it after the version you answered (you saw version 1, it is now version 2). Nothing was sent. Next: Review the new version, then answer again.' });
    const finish = vi.fn(async () => undefined);
    await watchAnswerHandler({ take: async () => [{ ...tap, token: 't2' }], send: async () => changed, finish, settled })();
    expect(finish).toHaveBeenCalledWith('t2', { status: 'refused', message: expect.stringContaining('This question changed') });
    expect(settled).toHaveBeenCalledTimes(2);
    const retry = vi.fn();
    await watchAnswerHandler({ take: async () => [tap], send: async () => ({ status: 'retry', message: 'Not sent.' }), finish: async () => undefined, settled: retry })();
    expect(retry).not.toHaveBeenCalled();
  });

  it('reports a send that threw as unconfirmed, and asks for no new snapshot', async () => {
    const finish = vi.fn(async () => undefined);
    const settled = vi.fn();
    await watchAnswerHandler({ take: async () => [tap], send: async () => { throw new Error('boom'); }, finish, settled })();
    expect(finish).toHaveBeenCalledWith('t1', expect.objectContaining({ status: 'unconfirmed' }));
    expect(settled).not.toHaveBeenCalled();
  });
});
