import { describe, expect, it } from 'vitest';
import { ENTER_S, EXIT_S, launchDuration, launchFrame, REDUCED_EXIT_S, REDUCED_HOLD_S, SKIP_EXIT_S, type LaunchClock } from './launchPlayer';
import { launchLayout, SCENE_END_S, typedLetters } from './launchScene';

const clock = (patch: Partial<LaunchClock> = {}): LaunchClock => ({ mode: 'launch', reducedMotion: false, startedAt: 100, skippedAt: null, ...patch });

describe('the launch clock', () => {
  it('starts opaque on the first launch: the window was already its ground', () => {
    expect(launchFrame(clock(), 100)).toMatchObject({ t: 0, alpha: 1, done: false });
  });

  it('plays the scene, then fades to the app and ends', () => {
    expect(launchFrame(clock(), 102)).toMatchObject({ t: 2, alpha: 1, done: false });
    const fading = launchFrame(clock(), 100 + SCENE_END_S + EXIT_S / 2);
    expect(fading.alpha).toBeGreaterThan(0);
    expect(fading.alpha).toBeLessThan(1);
    expect(fading.t).toBe(SCENE_END_S);
    // The mark leaves ahead of the ground.
    expect(fading.markAlpha).toBeLessThan(fading.alpha);
    expect(launchFrame(clock(), 100 + SCENE_END_S + EXIT_S + 0.001)).toMatchObject({ alpha: 0, done: true });
    expect(launchDuration('launch', false)).toBeCloseTo(SCENE_END_S + EXIT_S);
  });

  it('fades its ground in over the app on a replay', () => {
    expect(launchFrame(clock({ mode: 'replay' }), 100).alpha).toBe(0);
    expect(launchFrame(clock({ mode: 'replay' }), 100 + ENTER_S).alpha).toBe(1);
  });

  it('a skip starts a short fade from wherever it is', () => {
    const skipped = clock({ skippedAt: 101.2 });
    expect(launchFrame(skipped, 101.2)).toMatchObject({ alpha: 1, done: false });
    expect(launchFrame(skipped, 101.2 + SKIP_EXIT_S + 0.001)).toMatchObject({ alpha: 0, done: true });
    // The scene keeps moving under the fade rather than freezing.
    expect(launchFrame(skipped, 101.3).t).toBeCloseTo(1.3);
  });

  it('a skip once it is already leaving changes nothing', () => {
    const late = clock({ skippedAt: 100 + SCENE_END_S + 0.1 });
    expect(launchFrame(late, 100 + SCENE_END_S + EXIT_S + 0.001).done).toBe(true);
    expect(launchFrame(late, 100 + SCENE_END_S + 0.1 + SKIP_EXIT_S).done).toBe(false);
  });

  it('under Reduce Motion shows the finished mark, still, then fades', () => {
    const reduced = clock({ reducedMotion: true });
    expect(launchFrame(reduced, 100)).toMatchObject({ t: SCENE_END_S, alpha: 1 });
    expect(launchFrame(reduced, 100 + REDUCED_HOLD_S - 0.01)).toMatchObject({ t: SCENE_END_S, alpha: 1 });
    expect(launchFrame(reduced, 100 + REDUCED_HOLD_S + REDUCED_EXIT_S + 0.001).done).toBe(true);
    expect(launchDuration('launch', true)).toBeCloseTo(REDUCED_HOLD_S + REDUCED_EXIT_S);
    expect(launchDuration('replay', true)).toBeCloseTo(ENTER_S + REDUCED_HOLD_S + REDUCED_EXIT_S);
  });
});

describe('the launch scene', () => {
  it('types the word on the phone timing', () => {
    expect(typedLetters(0.44)).toBe(0);
    expect(typedLetters(0.45)).toBe(1);
    expect(typedLetters(0.7)).toBe(4);
    expect(typedLetters(3)).toBe(4);
  });

  it('sizes the mark to the window, from a small window to a 4K full screen', () => {
    expect(launchLayout(800, 600).size).toBe(104);
    expect(launchLayout(1440, 900).size).toBe(135);
    expect(launchLayout(2560, 1440).size).toBe(216);
    expect(launchLayout(3840, 2160).size).toBe(288);
    const wide = launchLayout(3840, 2160);
    expect(wide.cx).toBe(1920);
    // The swarm starts past the window's corners at any size.
    expect(480 * wide.reach).toBeGreaterThan(Math.hypot(3840, 2160) / 2);
    expect(480 * launchLayout(800, 600).reach).toBeGreaterThan(500);
  });
});
