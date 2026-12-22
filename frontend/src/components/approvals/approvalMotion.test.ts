import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotifyItem } from '../../../../shared/types/notify';
import { useApprovalColumnStore } from '../../stores/approvalColumnStore';
import { advanceApproval } from './approvalAdvance';
import { DECK, noteSwitchIntent, planSwitch, springEasing, switchIntent, type SwitchStart } from './approvalMotion';

const atRest: SwitchStart = { dir: 1, width: 500, transform: 'none', opacity: 1, ghostOnScreen: false, reduced: false };
const item = (id: string): NotifyItem => ({ id, title: id, ui: 'options', source: { name: 'agent', agent: 'Claude' }, state: 'waiting', createdAt: 1 });

describe('Deck timing (D-12: about 30 % faster than the prototype)', () => {
  it('runs every spring and fade at 0.7× the prototype', () => {
    expect(DECK.enter.duration).toBeCloseTo(springEasing(0.14).duration * 0.7, -1);
    expect(DECK.exit.duration).toBeCloseTo(springEasing(0.12).duration * 0.7, -1);
    expect([DECK.riseFade, DECK.slideOffFade, DECK.dropFade, DECK.tuckFade, DECK.doneHold, DECK.reduced]).toEqual([140, 130, 70, 140, 90, 120].map((ms) => Math.round(ms * 0.7)));
    // Same shape: distances are the prototype's.
    expect(DECK.travel).toBe(0.32);
  });
});

describe('planSwitch', () => {
  it('forward: the top card slides off left, the next rises from under it', () => {
    const plan = planSwitch(atRest);
    expect(plan.enterOnTop).toBe(false);
    expect(plan.exit.transform).toEqual(['none', 'translateX(-160px)']);
    expect(plan.enter.transform).toEqual(['translateY(10px) scale(0.95)', 'none']);
    expect(plan.enter.opacity).toEqual([0.4, 1]);
    expect(plan.exit.travelDelay).toBe(0);
  });

  it('back: the earlier card drops on top from the left, this one tucks behind', () => {
    const plan = planSwitch({ ...atRest, dir: -1 });
    expect(plan.enterOnTop).toBe(true);
    expect(plan.enter.transform).toEqual(['translateX(-160px)', 'none']);
    expect(plan.exit.transform).toEqual(['none', 'translateY(10px) scale(0.95)']);
  });

  it('a press mid-flight retargets from where the card is, at once, and never queues', () => {
    // The second of three quick presses: the card leaving is still rising and half faded.
    const plan = planSwitch({ ...atRest, transform: 'matrix(0.97, 0, 0, 0.97, 0, 6)', opacity: 0.6, ghostOnScreen: true });
    expect(plan.exit.transform[0]).toBe('matrix(0.97, 0, 0, 0.97, 0, 6)');
    expect(plan.exit.opacity[0]).toBe(0.6);
    expect(plan.exit.travelDelay).toBe(0);
    expect(plan.enter.opacityDelay).toBe(0);
    // The next card starts at least half drawn, and its fade is the short one.
    expect(plan.enter.opacity[0]).toBe(0.5);
    expect(plan.enter.opacityMs).toBe(DECK.interruptedFade);
    // A leaving copy fades faster the fainter it already is, never below the floor.
    expect(plan.exit.opacityMs).toBeCloseTo(DECK.slideOffFade * 0.6);
    expect(planSwitch({ ...atRest, opacity: 0.05, ghostOnScreen: true }).exit.opacityMs).toBe(DECK.minFade);
  });

  it('after Send the done card holds a beat with its mark, then leaves', () => {
    const plan = planSwitch({ ...atRest, done: 'sent' });
    expect(plan.exit.travelDelay).toBe(DECK.doneHold);
    expect(plan.exit.opacityDelay).toBe(DECK.doneHold);
    expect(plan.enter.travelDelay).toBe(DECK.doneHold / 2);
  });

  it('reduce motion: a short crossfade in place', () => {
    const plan = planSwitch({ ...atRest, reduced: true, done: 'sent' });
    expect(plan.reduced).toBe(true);
    for (const motion of [plan.enter, plan.exit]) {
      expect(motion.travelMs).toBe(0);
      expect(motion.transform).toEqual(['none', 'none']);
      expect(motion.opacityMs).toBe(DECK.reduced);
      expect(motion.opacityDelay).toBe(0);
    }
  });
});

describe('switch intent', () => {
  beforeEach(() => useApprovalColumnStore.setState({ open: {}, advanced: {} }));

  it('the pager says which way; otherwise it is the side the card lies on', () => {
    noteSwitchIntent('session:a', { to: 'b', dir: -1 });
    expect(switchIntent('session:a', 'a', 'b', ['a', 'b'])).toEqual({ to: 'b', dir: -1 });
    expect(switchIntent('session:a', 'a', 'c', ['a', 'b', 'c'])).toEqual({ to: 'c', dir: 1 });
    expect(switchIntent('session:a', 'c', 'a', ['a', 'b', 'c'])).toEqual({ to: 'a', dir: -1 });
  });

  it('an intent applies to the next switch only: a later return to that card (a list click) is not marked done', () => {
    noteSwitchIntent('approvals', { to: 'b', dir: 1, done: 'sent' });
    expect(switchIntent('approvals', 'a', 'b', ['a', 'b', 'c', 'd'])).toEqual({ to: 'b', dir: 1, done: 'sent' });
    // Then the person clicks d in the list, and b again: nothing was noted for those.
    expect(switchIntent('approvals', 'b', 'd', ['a', 'b', 'c', 'd'])).toEqual({ to: 'd', dir: 1 });
    expect(switchIntent('approvals', 'd', 'b', ['a', 'b', 'c', 'd'])).toEqual({ to: 'b', dir: -1 });
  });

  it('auto-advance after Send moves forward with the card marked sent; after Dismiss, dismissed', () => {
    advanceApproval({ surface: 'approvals', order: ['a', 'b', 'c'], fromId: 'a', items: [item('a'), item('b'), item('c')], done: 'sent', open: vi.fn(), nothingLeft: vi.fn(), focus: vi.fn() });
    expect(switchIntent('approvals', 'a', 'b', ['a', 'b', 'c'])).toEqual({ to: 'b', dir: 1, done: 'sent' });
    advanceApproval({ surface: 'approvals', order: ['a', 'b'], fromId: 'b', items: [item('a'), item('b')], done: 'dismissed', open: vi.fn(), nothingLeft: vi.fn(), focus: vi.fn() });
    expect(switchIntent('approvals', 'b', 'a', ['a', 'b'])).toEqual({ to: 'a', dir: -1, done: 'dismissed' });
  });
});
