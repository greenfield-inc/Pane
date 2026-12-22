import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApprovalDeckStore } from './approvalDeckStore';

describe('approval deck store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds a step React has not been told of yet, without re-rendering, until it is shown (F-1)', () => {
    const store = createApprovalDeckStore(() => undefined);
    let renders = 0;
    store.subscribe(() => { renders += 1; });
    // The swipe to B has played; ApprovalDeck tells React 150 ms later.
    store.pend('b');
    // A snapshot that answers B lands in between: the screen still finds B as the deck's target.
    expect(store.getPending()).toBe('b');
    expect(renders).toBe(0);
    store.show('b');
    expect(store.getPending()).toBeNull();
    expect(store.getShown()).toBe('b');
  });

  it('shows a stepped-to approval at once and moves the route once stepping has paused', () => {
    const settled: string[] = [];
    const store = createApprovalDeckStore(id => settled.push(id));
    store.show('b');
    store.show('c');
    expect(store.getShown()).toBe('c');
    vi.advanceTimersByTime(899);
    expect(settled).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(settled).toEqual(['c']);
    // The route now names it: the store stops overriding.
    store.caughtUp('c');
    expect(store.getShown()).toBeNull();
  });

  it('a peek that comes back to the route\'s card lets go once it settles, so a later route move is followed (F-2)', () => {
    const settled: string[] = [];
    const store = createApprovalDeckStore(id => settled.push(id));
    store.caughtUp('a');
    store.show('b');
    store.show('a');
    vi.advanceTimersByTime(900);
    // Back where the route already is: nothing to move, and nothing left overriding it.
    expect(settled).toEqual([]);
    expect(store.getShown()).toBeNull();
    // A answered on the desktop: the route moves to C, and the deck follows the route.
    store.caughtUp('c');
    expect(store.getShown()).toBeNull();
  });

  it('each screen has its own: a second screen stepping never moves the first one\'s card or route', () => {
    const first: string[] = [];
    const second: string[] = [];
    const a = createApprovalDeckStore(id => first.push(id));
    const b = createApprovalDeckStore(id => second.push(id));
    b.show('x');
    b.dispose();
    a.show('c');
    vi.advanceTimersByTime(900);
    expect(a.getShown()).toBe('c');
    expect(first).toEqual(['c']);
    expect(second).toEqual([]);
  });

  it('once its screen is gone, a late step changes nothing and moves no route', () => {
    const settled: string[] = [];
    const listener = vi.fn();
    const store = createApprovalDeckStore(id => settled.push(id));
    store.subscribe(listener);
    store.dispose();
    store.show('late');
    vi.advanceTimersByTime(900);
    expect(store.getShown()).toBeNull();
    expect(listener).not.toHaveBeenCalled();
    expect(settled).toEqual([]);
  });
});
