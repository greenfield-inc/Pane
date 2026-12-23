import { describe, expect, it } from 'vitest';

import { actionSheetOptions, dismissToast, failureMessage, showToast, toastDuration, toastsAfter, useToastStore } from './toast';

describe('the shared toast', () => {
  it('says what failed and why in one line', () => {
    expect(failureMessage('Couldn’t close the tab', new Error('The computer is offline.'))).toBe('Couldn’t close the tab. The computer is offline.');
    expect(failureMessage('Couldn’t open the link', undefined)).toBe('Couldn’t open the link.');
    // A title that already ends its sentence isn't given a second full stop.
    expect(failureMessage('Not sent.', new Error('Try again'))).toBe('Not sent. Try again');
    expect(failureMessage('Couldn’t pause', 'timed out')).toBe('Couldn’t pause. timed out');
  });

  it('keeps a failure until it is dismissed, and an action longer than a note', () => {
    expect(toastDuration({ message: 'Copied' })).toBe(2500);
    expect(toastDuration({ message: 'Couldn’t copy', tone: 'danger' })).toBe(0);
    expect(toastDuration({ message: 'Archived', action: { label: 'Undo', onPress: () => undefined } })).toBe(6000);
    expect(toastDuration({ message: 'Stays', duration: 0 })).toBe(0);
  });

  it('never loses a failure behind another toast', () => {
    const first = { id: 1, message: 'Couldn’t archive api-fix. Offline.', tone: 'danger' as const };
    const second = { id: 2, message: 'Couldn’t archive web. Offline.', tone: 'danger' as const };
    const note = { id: 3, message: 'Copied' };
    // The first failure stays on screen; the second waits behind it.
    expect(toastsAfter([first], second)).toEqual([first, second]);
    // A note gives way to the next toast.
    expect(toastsAfter([note], first)).toEqual([first]);
    expect(toastsAfter([note, first], second)).toEqual([first, second]);
    // The same failure twice is one toast.
    expect(toastsAfter([first, second], { ...first, id: 5 })).toEqual([first, second]);
  });

  it('shows a note at once, in front of a failure that comes back when the note leaves', () => {
    const failure = { id: 1, message: 'Couldn’t archive api-fix. Offline.', tone: 'danger' as const };
    const other = { id: 2, message: 'Couldn’t archive web. Offline.', tone: 'danger' as const };
    const copied = { id: 3, message: 'Copied' };
    // Not behind the failures, where it would show only once they were dismissed.
    expect(toastsAfter([failure, other], copied)).toEqual([copied, failure, other]);
    // A second note takes the first one's place; the failures still wait.
    expect(toastsAfter([copied, failure, other], { id: 4, message: 'Saved' })).toEqual([{ id: 4, message: 'Saved' }, failure, other]);
    // In the store: an id no toast shown by this file can take.
    const waiting = { ...failure, id: 9001 };
    useToastStore.setState({ queue: [waiting] });
    showToast({ message: 'Copied' });
    const [front] = useToastStore.getState().queue;
    expect(front?.message).toBe('Copied');
    if (front) dismissToast(front.id);
    expect(useToastStore.getState().queue).toEqual([waiting]);
  });

  it('shows the next failure when the one on screen is dismissed', () => {
    useToastStore.setState({ queue: [] });
    showToast({ message: 'One failed', tone: 'danger' });
    showToast({ message: 'Two failed', tone: 'danger' });
    const queue = useToastStore.getState().queue;
    expect(queue.map(toast => toast.message)).toEqual(['One failed', 'Two failed']);
    for (const [index, toast] of queue.entries()) {
      dismissToast(toast.id);
      expect(useToastStore.getState().queue.map(left => left.message)).toEqual(index === 0 ? ['Two failed'] : []);
    }
  });
});

describe('kept toasts', () => {
  it('keeps the only way back (Copy, Undo, Retry) behind a later note, and never merges two Retries', () => {
    const copy = { id: 1, message: '“Deploy?” was already answered, so your words weren’t sent: “ship it”', keep: true, action: { label: 'Copy', onPress: () => undefined } };
    const sent = { id: 2, message: 'Approved “Rename the table?”', tone: 'success' as const };
    // The note shows now; Copy comes back when it leaves.
    expect(toastsAfter([copy], sent)).toEqual([sent, copy]);
    const retry = (id: number) => ({ id, message: 'Couldn’t read your reply to “Deploy?”.', tone: 'danger' as const, keep: true, action: { label: 'Retry', onPress: () => undefined } });
    // Two clips, each with its own Retry, are two toasts.
    expect(toastsAfter([retry(3)], retry(4)).map(toast => toast.id)).toEqual([3, 4]);
  });
});

describe('the action menu', () => {
  it('lists its actions over Cancel for the iPhone action sheet, marking the destructive one', () => {
    const run = () => undefined;
    const menu = { title: 'api-fix', actions: [{ label: 'Open', onPress: run }, { label: 'Pin', onPress: run }, { label: 'Archive', destructive: true, onPress: run }] };
    expect(actionSheetOptions(menu)).toEqual({ title: 'api-fix', message: undefined, options: ['Open', 'Pin', 'Archive', 'Cancel'], destructiveButtonIndex: 2, cancelButtonIndex: 3 });
    expect(actionSheetOptions({ actions: [{ label: 'Copy link', onPress: run }] })).toEqual({ title: undefined, message: undefined, options: ['Copy link', 'Cancel'], destructiveButtonIndex: undefined, cancelButtonIndex: 1 });
  });
});
