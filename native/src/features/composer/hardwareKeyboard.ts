/**
 * How long a focused box waits for the on-screen keyboard before a hardware one is assumed. The
 * on-screen keyboard is up well inside this on a tap.
 */
export const HARDWARE_KEYBOARD_WAIT_MS = 700;

/** An on-screen keyboard is taller than this; the bar an iPhone shows above a hardware keyboard is shorter. */
const ON_SCREEN_MIN_HEIGHT = 120;

/**
 * Whether the person is typing on a hardware keyboard: the box has focus and no on-screen keyboard
 * came up for it. React Native reports neither the keyboard's kind nor a key's modifiers to
 * JavaScript, so this is read from what is on screen.
 */
export function hardwareKeyboardLikely({ focused, keyboardHeight, sinceChangeMs }: {
  focused: boolean;
  /** The on-screen keyboard's height, 0 when it is down. */
  keyboardHeight: number;
  /** Milliseconds since the focus or the keyboard last changed. */
  sinceChangeMs: number;
}): boolean {
  return focused && keyboardHeight < ON_SCREEN_MIN_HEIGHT && sinceChangeMs >= HARDWARE_KEYBOARD_WAIT_MS;
}
