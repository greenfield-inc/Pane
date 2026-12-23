/**
 * Android's left-edge swipe back, for phones on 3-button navigation, where the system has no back
 * gesture and react-native-screens' swipe-back options are iPhone-only. The numbers follow
 * Android's own gesture: a strip on the window's left edge, and a pull far enough to mean it.
 */

/** The strip on the window's left edge a swipe must start in, in dp. */
export const EDGE_WIDTH = 20;
/** A rightward pull this far goes back on release. */
const BACK_DISTANCE = 56;
/** A flick goes back from this far, at `FLICK_VELOCITY` or more. */
const FLICK_DISTANCE = 20;
/** In dp a second. */
const FLICK_VELOCITY = 600;
/** A finger moving back toward the edge faster than this on release has changed its mind. */
const RETREAT_VELOCITY = -200;

/** Whether a swipe released at `translationX` (dp from where it began) moving at `velocityX` (dp a second) goes back. */
export function completesBack(translationX: number, velocityX: number): boolean {
  'worklet';
  if (velocityX < RETREAT_VELOCITY) return false;
  return translationX >= BACK_DISTANCE || (translationX >= FLICK_DISTANCE && velocityX >= FLICK_VELOCITY);
}

/** How far out the back arrow is drawn, from 0 (hidden) to 1 (releasing now goes back). */
export function indicatorProgress(translationX: number): number {
  'worklet';
  return Math.min(1, Math.max(0, translationX / BACK_DISTANCE));
}
