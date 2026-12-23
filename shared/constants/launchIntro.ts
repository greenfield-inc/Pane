/**
 * The desktop's first-launch animation (Launch D, as on the phone: native/src/features/launch/).
 * Main decides whether it plays before the window exists, so the window's first frame is already
 * the animation's dark ground; the renderer learns it from this argv flag before its first paint.
 */
export const LAUNCH_INTRO_ARG = '--pane-launch-intro';

/** `user_preferences` key: 'true' once the launch has played on this profile. */
export const LAUNCH_INTRO_SEEN_KEY = 'launch_intro_seen';

/** Set to '1' to never play it on launch (tests and scripted runs of a fresh profile). */
export const LAUNCH_INTRO_DISABLE_ENV = 'PANE_DISABLE_LAUNCH_INTRO';

/**
 * The launch's colours, the same in both themes and the phone's (native/src/theme/tokens.ts
 * `launchColors`). `background` is also the window's background while it plays, the inline ground
 * in frontend/index.html, and the Window Controls Overlay plate, so no other colour shows first.
 */
export const LAUNCH_COLORS = {
  background: '#010409',
  tile: '#080a0c',
  text: '#e6edf3',
  cursor: '#2563eb',
  blue: '#58a6ff',
  green: '#3fb950',
  amber: '#d29922',
  violet: '#c084fc',
  dot: '#eef1f4',
} as const;
