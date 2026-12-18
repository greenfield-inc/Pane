import { describe, expect, it } from 'vitest';

import { backLabel, keptInPlace, walkApprovals, type ApprovalStop } from './approvalWalk';

const stop = (id: string, machineKey = 'mac'): ApprovalStop => ({ id, machineKey });
const order = [stop('a'), stop('b', 'mini'), stop('c')];

describe('keptInPlace', () => {
  const deck = [stop('a'), stop('b', 'mini'), stop('c'), stop('d')];

  it('keeps answered ones where they stood, ahead of the next still listed', () => {
    // The route's a and the swiped-to c were both answered: the deck still walks a, b, c, d.
    expect(keptInPlace([stop('b', 'mini'), stop('d')], [stop('a'), stop('c')], deck)).toEqual(deck);
  });

  it('puts one with nothing listed after it last, and leaves a listed one alone', () => {
    expect(keptInPlace([stop('a'), stop('b', 'mini')], [stop('d'), stop('a')], deck)).toEqual([stop('a'), stop('b', 'mini'), stop('d')]);
  });

  it('opens one already gone from the list first, so a swipe left and Next approval both go to the first listed', () => {
    // Q-9 was answered on another phone before this one opened it: the list holds a and c.
    const listed = [stop('a'), stop('c')];
    expect(keptInPlace(listed, [stop('q9')], [])).toEqual([stop('q9'), stop('a'), stop('c')]);
    expect(walkApprovals(listed, stop('q9'), []).onward).toEqual({ stop: stop('a'), left: 2 });
  });
});

describe('walkApprovals', () => {
  it('steps in list order, across machines', () => {
    expect(walkApprovals(order, order[1], order)).toMatchObject({ position: '2 of 3', previous: stop('a'), next: stop('c') });
    expect(walkApprovals(order, order[0], order)).toMatchObject({ position: '1 of 3', previous: null, next: stop('b', 'mini') });
  });

  it('tells apart the same id on two machines', () => {
    expect(walkApprovals([stop('a'), stop('a', 'mini')], stop('a', 'mini'), []).position).toBe('2 of 2');
  });

  it('goes on from an answered one to the one after it, then round to the first', () => {
    expect(walkApprovals([stop('a'), stop('c')], stop('b', 'mini'), order)).toEqual({ position: null, previous: null, next: null, onward: { stop: stop('c'), left: 2 } });
    expect(walkApprovals([stop('a'), stop('b', 'mini')], stop('c'), order).onward).toEqual({ stop: stop('a'), left: 2 });
  });

  it('has nowhere to go once none is left, and starts an old alert at the first', () => {
    expect(walkApprovals([], stop('c'), order).onward).toBeNull();
    expect(walkApprovals(order, stop('gone'), []).onward).toEqual({ stop: order[0], left: 3 });
  });
});

it('names the screen Back goes to', () => {
  expect([backLabel('approvals'), backLabel('session/[sessionId]'), backLabel('index'), backLabel(undefined), backLabel('history')]).toEqual(['Approvals', 'Session', 'Sessions', 'Sessions', 'Back']);
});
