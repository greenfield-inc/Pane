/**
 * The launch's clock, apart from drawing: which scene time a moment shows, how opaque the whole
 * launch is, and when it is over. Pure, so the worker, the main-thread fallback and the tests share it.
 *
 * - `launch` (first launch): the window's first frame is already the dark ground, so it starts
 *   opaque; the scene plays to its end and then fades to the app underneath.
 * - `replay` (the logo's easter egg): the ground first fades in over the app, then the same.
 * - Reduce Motion: the finished mark, held a moment, then the fade. Nothing moves.
 * - A skip (click, Esc or any key) starts a short fade from wherever it is.
 */
import { clamp, easeOut, prog, SCENE_END_S } from './launchScene';

export type LaunchMode = 'launch' | 'replay';

/** A replay's ground fading in over the app. */
export const ENTER_S = 0.22;
/** The fade to the app once the mark is still. */
export const EXIT_S = 0.45;
/** The fade after a skip: the phone cover's leave (LaunchCover.tsx LEAVE_MS). */
export const SKIP_EXIT_S = 0.18;
/** Reduce Motion holds the finished mark this long before it fades. */
export const REDUCED_HOLD_S = 0.6;
export const REDUCED_EXIT_S = 0.3;
/** The mark fades this much faster than the ground on the way out. */
const MARK_LEAD = 1.8;

export interface LaunchClock {
  mode: LaunchMode;
  reducedMotion: boolean;
  /** When it started, in seconds on the caller's clock. */
  startedAt: number;
  /** When it was skipped, or null. */
  skippedAt: number | null;
}

export interface LaunchFrame {
  /** Scene time to draw. */
  t: number;
  /** The ground's opacity over the app. */
  alpha: number;
  /** The mark's: it leaves ahead of the ground, so it never ghosts over a light app. */
  markAlpha: number;
  /** How far the closing fade has gone, 0 to 1. */
  exit: number;
  done: boolean;
}

export function launchFrame(clock: LaunchClock, now: number): LaunchFrame {
  const elapsed = Math.max(0, now - clock.startedAt);
  const enter = clock.mode === 'replay' ? ENTER_S : 0;
  const enterAlpha = enter > 0 ? easeOut(prog(elapsed, 0, enter)) : 1;
  let exitAt = clock.reducedMotion ? enter + REDUCED_HOLD_S : SCENE_END_S;
  let exitFor = clock.reducedMotion ? REDUCED_EXIT_S : EXIT_S;
  if (clock.skippedAt !== null) {
    const skipped = Math.max(0, clock.skippedAt - clock.startedAt);
    if (skipped < exitAt) {
      exitAt = skipped;
      exitFor = SKIP_EXIT_S;
    }
  }
  const out = prog(elapsed, exitAt, exitAt + exitFor);
  return {
    t: clock.reducedMotion ? SCENE_END_S : Math.min(elapsed, SCENE_END_S),
    alpha: clamp(Math.min(enterAlpha, 1 - easeOut(out))),
    markAlpha: clamp(Math.min(enterAlpha, 1 - easeOut(Math.min(1, out * MARK_LEAD)))),
    exit: out,
    done: out >= 1,
  };
}

/** How long a run lasts unless skipped, in seconds. */
export function launchDuration(mode: LaunchMode, reducedMotion: boolean): number {
  if (reducedMotion) return (mode === 'replay' ? ENTER_S : 0) + REDUCED_HOLD_S + REDUCED_EXIT_S;
  return SCENE_END_S + EXIT_S;
}
