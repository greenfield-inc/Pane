/**
 * How long a focused box waits for the on-screen keyboard before a hardware one is assumed. The
 * on-screen keyboard is up well inside this on a tap.
 */
export const HARDWARE_KEYBOARD_WAIT_MS = 700;

/** An on-screen keyboard is taller than this; the bar an iPhone shows above a hardware keyboard is shorter. */
const ON_SCREEN_MIN_HEIGHT = 120;

/**
 * Whether Return sends a chat message instead of adding a line. Only when the person turned on
 * Settings > General > "Return sends on a hardware keyboard" (off until they do), the box has
 * focus, and no on-screen keyboard came up for it.
 *
 * React Native reports neither the keyboard's kind nor a key's modifiers to JavaScript, so a
 * hardware keyboard is read from what is on screen, and a floating or split on-screen keyboard
 * (which reports no height) looks the same. That is why this is never on by itself: a Return
 * that sends can't be taken back. Real key events (Ctrl+Enter, and Return known to be hardware)
 * need native code and come with a store build.
 */
export function returnSends({ enabled, focused, keyboardHeight, sinceChangeMs }: {
  /** The person's setting. */
  enabled: boolean;
  focused: boolean;
  /** The on-screen keyboard's height, 0 when it is down. */
  keyboardHeight: number;
  /** Milliseconds since the focus or the keyboard last changed. */
  sinceChangeMs: number;
}): boolean {
  return enabled && focused && keyboardHeight < ON_SCREEN_MIN_HEIGHT && sinceChangeMs >= HARDWARE_KEYBOARD_WAIT_MS;
}
