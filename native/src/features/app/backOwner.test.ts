import { describe, expect, it } from 'vitest';

import { backIsOwned, backLeavesApp, onBackOwnersChange, othersOwnBack, ownBack } from './backOwner';

describe('who answers Back', () => {
  it('lets Android take Back only on the first screen with nothing of the app’s own to close', () => {
    expect(backLeavesApp(false, false)).toBe(true);
    expect(backLeavesApp(true, false)).toBe(false);
    expect(backLeavesApp(false, true)).toBe(false);
    expect(backLeavesApp(true, true)).toBe(false);
  });

  it('counts each owner once, and tells listeners', () => {
    let calls = 0;
    const stop = onBackOwnersChange(() => { calls += 1; });
    const first = ownBack();
    const second = ownBack();
    expect(backIsOwned()).toBe(true);
    first();
    first();
    expect(backIsOwned()).toBe(true);
    second();
    expect(backIsOwned()).toBe(false);
    expect(calls).toBe(4);
    stop();
  });

  it('tells an owner when something else takes Back too, so it can let that close first', () => {
    const panel = ownBack();
    expect(othersOwnBack()).toBe(false);
    const viewer = ownBack();
    expect(othersOwnBack()).toBe(true);
    viewer();
    expect(othersOwnBack()).toBe(false);
    panel();
  });
});
