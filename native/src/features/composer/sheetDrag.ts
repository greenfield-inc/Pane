/**
 * The rules for dragging a composer sheet down by its handle. Plain functions that also run on
 * the UI thread, inside the sheet's pan gesture.
 */

/** Let go this far down, as a share of the sheet's height, and it closes. */
const DISMISS_SHARE = 1 / 3;
/** A downward flick this fast (dp per second) closes it from anywhere. */
const FLICK_VELOCITY = 800;
/** Moving back up faster than this (dp per second) at release means the person changed their mind. */
const RETURN_VELOCITY = -200;

/** How far the sheet sits below its resting place for a drag of `translationY`: it never rises above it. */
export function dragOffset(translationY: number): number {
  'worklet';
  return Math.max(0, translationY);
}

/** Whether letting go here closes the sheet. */
export function shouldDismiss({ translationY, velocityY, height }: { translationY: number; velocityY: number; height: number }): boolean {
  'worklet';
  if (height <= 0 || velocityY < RETURN_VELOCITY) return false;
  return velocityY >= FLICK_VELOCITY || translationY > height * DISMISS_SHARE;
}

/** The scrim's share of its full opacity while the sheet sits `offset` below its resting place. */
export function dragScrimOpacity(offset: number, height: number): number {
  'worklet';
  if (height <= 0) return 1;
  return Math.min(1, Math.max(0, 1 - offset / height));
}
