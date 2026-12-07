import { beforeEach, describe, expect, it } from 'vitest';

import { launchIsDark, useLaunch } from './launchStore';
import { DURATION_S } from './launchTimeline';
import { replayPlan } from './replayPlan';

const initial = useLaunch.getState();

describe('the logo replay', () => {
  beforeEach(() => {
    useLaunch.setState(initial, true);
    useLaunch.getState().reveal();
    useLaunch.getState().uncover();
  });

  it('a tap on the logo shows the replay, in the launch dark', () => {
    expect(useLaunch.getState().replay()).toBe(true);
    expect(useLaunch.getState().replaying).toBe(true);
    useLaunch.getState().setReplayDark(true);
    expect(launchIsDark(useLaunch.getState())).toBe(true);
  });

  it('skipping ends it and hands the status bar back to the theme', () => {
    useLaunch.getState().replay();
    useLaunch.getState().setReplayDark(true);
    useLaunch.getState().endReplay();
    expect(useLaunch.getState().replaying).toBe(false);
    expect(launchIsDark(useLaunch.getState())).toBe(false);
  });

  it('plays one at a time', () => {
    expect(useLaunch.getState().replay()).toBe(true);
    expect(useLaunch.getState().replay()).toBe(false);
  });

  it('never plays over the real launch, and never re-runs its startup work', () => {
    useLaunch.setState(initial, true);
    expect(useLaunch.getState().replay()).toBe(false);
    useLaunch.getState().reveal();
    useLaunch.getState().uncover();
    useLaunch.getState().setIntroDark(true);
    expect(useLaunch.getState().replay()).toBe(false);
    useLaunch.getState().setIntroDark(false);
    useLaunch.getState().replay();
    useLaunch.getState().endReplay();
    const after = useLaunch.getState();
    expect([after.revealed, after.covered, after.handoff]).toEqual([true, false, false]);
  });
});

describe('replayPlan', () => {
  it('plays all of Launch D between a fade in and a fade out', () => {
    const plan = replayPlan(false);
    expect(plan.markStartsMs).toBe(plan.fadeInMs);
    expect(plan.leaveAtMs).toBeGreaterThanOrEqual(plan.markStartsMs + DURATION_S * 1000);
  });

  it('is a short fade of the final mark under Reduce Motion', () => {
    const plan = replayPlan(true);
    expect(plan.markStartsMs).toBe(0);
    expect(plan.leaveAtMs + plan.fadeOutMs).toBeLessThanOrEqual(1200);
  });
});
