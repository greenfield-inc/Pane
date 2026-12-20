import { FLOAT_BOTTOM } from '@/features/layout/floating';
import { hasStatusColumn, STRIP_BOTTOM, type ColumnInsets } from '@/features/layout/statusColumn';

/** The space a text box keeps above the keyboard. */
export const KEYBOARD_GAP = 8;

/** The most a screen whose bottom controls sit low (a Session on a phone) leaves under them on an iPhone. */
const LOW_GAP = 12;

/**
 * The gap under a screen's last row with the keyboard away. Android keeps its whole inset: its
 * three-button bar takes the taps there. On the iPhone Duo a low row ends level with the buttons beside it.
 */
export function restingGap(insets: ColumnInsets & { bottom: number }, low: boolean, os: string): number {
  if (!low || os !== 'ios') return insets.bottom;
  return hasStatusColumn(insets) ? STRIP_BOTTOM - FLOAT_BOTTOM : Math.min(insets.bottom, LOW_GAP);
}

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

// Reanimated's keyboard states (`KeyboardState`) while the keyboard is moving.
const OPENING = 1;
const CLOSING = 3;

/**
 * How far a screen rises for the keyboard. Reanimated's height comes from the keyboard's own
 * animation, so a keyboard that goes without one (a fold that restarts the screen, leaving the
 * app) leaves its last height behind. React Native reports the keyboard hidden either way:
 * hidden, and not moving, means no lift whatever height is left over.
 */
export function liftHeight({ height, state, reportedHidden }: { height: number; state: number; reportedHidden: boolean }): number {
  'worklet';
  if (reportedHidden && state !== OPENING && state !== CLOSING) return 0;
  return Math.max(0, height);
}

/**
 * An iPhone keyboard's height while it moves. Its own frames (`frame`) carry the screen in step with it.
 * Where they don't come (the unfolded iPhone Duo's split keyboard has read 0 throughout), and once it rests,
 * it is the height iOS announced (`announced`, eased there). `rested` is what `frame` read before this move.
 */
export function followedHeight({ frame, rested, state, announced }: { frame: number; rested: number; state: number; announced: number }): number {
  'worklet';
  return (state === OPENING || state === CLOSING) && frame !== rested ? frame : announced;
}

/** How much shorter the keyboard makes a screen above its `BottomGap`, which gives up part of its `resting` height (null: the screen has none). */
export function coveredHeight(lift: number, resting: number | null): number {
  'worklet';
  return resting === null ? lift : lift + bottomGap(lift, resting) - resting;
}

/**
 * How far a list reaches up past its space while the keyboard takes `covered` of it. Reaching up by all of
 * it, the list keeps its size and its scroll position, so the conversation rides with the box below it
 * instead of being scrolled to its end a moment later. One short enough to fit stays where it is:
 * only as much of `content` as the keyboard would cover goes up. `space` is the room with the keyboard away,
 * 0 until it is measured.
 */
export function listOverhang({ content, space, covered }: { content: number; space: number; covered: number }): number {
  'worklet';
  return space === 0 ? 0 : Math.min(Math.max(0, covered), Math.max(0, content - (space - covered)));
}

/** How far the keyboard rises before a box beside the switch button has the whole row. */
const ROW_TRAVEL = 160;

/** How much of the bottom row the box has taken from the switch button: 0 with the keyboard away, 1 with it up. */
export function rowTaken(lift: number): number {
  'worklet';
  return Math.min(1, Math.max(0, lift) / ROW_TRAVEL);
}

/**
 * How much of the window's bottom a keyboard frame covers, from where its top edge is as well as from
 * its height: the unfolded iPhone Duo's split keyboard has been seen to lift a screen while the
 * frame-by-frame height read 0. A top edge of 0 says nothing (iOS reports one under Prefer Cross-Fade
 * Transitions), and a keyboard never covers the whole window: either value is left out then. The result
 * is at least 1, so a keyboard that is up always reads as up.
 */
export function keyboardCover(frame: { height: number; screenY: number } | undefined, windowHeight: number): number {
  if (!frame) return 1;
  const usable = (value: number) => (value > 0 && value < windowHeight ? value : 0);
  const fromTop = frame.screenY > 0 ? usable(windowHeight - frame.screenY) : 0;
  return Math.max(1, usable(frame.height), fromTop);
}
