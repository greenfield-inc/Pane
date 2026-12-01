import { afterEach, describe, expect, it } from 'vitest';

import { clearPendingShare, hasPendingShare, holdShare, onPendingShareChange, peekPendingShare, sendShareTo, shareDestination, takePendingShare } from './pendingShare';

const share = { text: 'hello', files: [] };

afterEach(() => clearPendingShare());

describe('a share waiting for a message box', () => {
  it('stays put until the person picks where it goes', () => {
    holdShare(share);
    expect(hasPendingShare()).toBe(true);
    expect(shareDestination()).toBeNull();
    expect(takePendingShare('pane-1')).toBeNull();
    expect(peekPendingShare()).toEqual(share);
  });

  it('goes to a message box in the picked Pane, once', () => {
    holdShare(share);
    sendShareTo('pane-1');
    expect(shareDestination()).toBe('pane-1');
    expect(takePendingShare('pane-1')).toEqual(share);
    expect(takePendingShare('pane-1')).toBeNull();
    expect(hasPendingShare()).toBe(false);
  });

  it('is not taken by the Pane that was open under the picker', () => {
    holdShare(share);
    sendShareTo('session-9');
    expect(takePendingShare('pane-1')).toBeNull();
    expect(takePendingShare('session-9')).toEqual(share);
  });

  it('is replaced by a newer share, which needs its own pick', () => {
    holdShare(share);
    sendShareTo('pane-1');
    holdShare({ text: 'newer', files: [] });
    expect(takePendingShare('pane-1')).toBeNull();
    sendShareTo('pane-1');
    expect(takePendingShare('pane-1')?.text).toBe('newer');
  });

  it('tells listeners when one arrives, is sent, is taken or is dropped', () => {
    let calls = 0;
    const stop = onPendingShareChange(() => { calls += 1; });
    holdShare(share);
    sendShareTo('pane-1');
    takePendingShare('pane-1');
    holdShare(share);
    clearPendingShare();
    stop();
    holdShare(share);
    expect(calls).toBe(5);
  });

  it('does not hold a share with nothing in it', () => {
    holdShare({ text: '  ', files: [] });
    expect(hasPendingShare()).toBe(false);
  });
});
