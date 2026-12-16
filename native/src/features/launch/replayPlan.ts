import { DURATION_S } from './launchTimeline';

export interface ReplayPlan {
  /** The launch's dark fading in over the screen. */
  fadeInMs: number;
  /** When Launch D's clock starts, from the tap. Under Reduce Motion the mark is final from the start. */
  markStartsMs: number;
  /** When the replay starts to leave on its own. */
  leaveAtMs: number;
  /** Leaving: back to the screen underneath. */
  fadeOutMs: number;
}

/** A tap or Back mid-replay leaves this fast. */
export const SKIP_FADE_MS = 160;
/** The settled mark holds this long before the replay leaves. */
const HOLD_MS = 350;

/**
 * The replay of Launch D a tap on the machine menu's logo plays: the launch's dark fades in on the splash's own
 * mark, Launch D runs, the mark holds a moment and the screen comes back. Under Reduce Motion it is
 * a short fade of the final mark.
 */
export function replayPlan(reduceMotion: boolean): ReplayPlan {
  if (reduceMotion) return { fadeInMs: 220, markStartsMs: 0, leaveAtMs: 220 + 600, fadeOutMs: 260 };
  const fadeInMs = 180;
  return { fadeInMs, markStartsMs: fadeInMs, leaveAtMs: fadeInMs + DURATION_S * 1000 + HOLD_MS, fadeOutMs: 320 };
}
