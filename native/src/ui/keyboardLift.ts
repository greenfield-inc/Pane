/** The space a text box keeps above the keyboard. */
export const KEYBOARD_GAP = 8;

/**
 * The gap under a screen's text box for a keyboard `keyboardHeight` tall: the bottom safe area with
 * the keyboard away, a hair above it once it is up, and every step between while it moves. The
 * keyboard covers the safe area first, so the gap gives that up as fast as the keyboard takes it.
 */
export function bottomGap(keyboardHeight: number, safeBottom: number): number {
  'worklet';
  if (keyboardHeight <= 0) return safeBottom;
  if (safeBottom <= KEYBOARD_GAP || keyboardHeight >= safeBottom) return KEYBOARD_GAP;
  return safeBottom - (keyboardHeight / safeBottom) * (safeBottom - KEYBOARD_GAP);
}
