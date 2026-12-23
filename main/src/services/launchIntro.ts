import { LAUNCH_COLORS, LAUNCH_INTRO_ARG, LAUNCH_INTRO_DISABLE_ENV, LAUNCH_INTRO_SEEN_KEY } from '../../../shared/constants/launchIntro';

/**
 * The first-launch animation (frontend/src/launchIntro/) plays once per profile: on the first
 * launch after install, never after. Main decides before the window exists, so the window's first
 * frame can already be the animation's ground.
 */
export interface LaunchIntroFacts {
  /** `PANE_DISABLE_LAUNCH_INTRO`: '1' turns it off (tests and scripted runs of a fresh profile). */
  disabled: string | undefined;
  /** The `launch_intro_seen` preference. */
  seen: string | null;
  /** The version Pane last opened as on this profile; null when it never has (a fresh install). */
  lastAppVersion: string | null;
}

export function shouldPlayLaunchIntro({ disabled, seen, lastAppVersion }: LaunchIntroFacts): boolean {
  if (disabled === '1' || disabled === 'true') return false;
  if (seen === 'true') return false;
  // An install that has opened before is not a first launch, even on the version that adds this.
  return lastAppVersion === null;
}

interface LaunchIntroStore {
  getUserPreference(key: string): string | null;
  setUserPreference(key: string, value: string): void;
  getLastAppVersion(): string | null;
}

export interface LaunchIntroWindowOptions {
  additionalArguments: string[];
  backgroundColor?: string;
  /** The Window Controls Overlay plate's colours while it plays. */
  overlayColors?: { color: string; symbolColor: string };
}

/**
 * Whether this launch plays it, and the window options that follow. It is marked seen the moment
 * it is chosen, so a crash, a reload or a second window never plays it again. Any failure to read
 * or write the preference means no animation: it is never worth a broken launch.
 */
export function claimLaunchIntro(store: LaunchIntroStore, env: NodeJS.ProcessEnv): LaunchIntroWindowOptions {
  try {
    const play = shouldPlayLaunchIntro({
      disabled: env[LAUNCH_INTRO_DISABLE_ENV],
      seen: store.getUserPreference(LAUNCH_INTRO_SEEN_KEY),
      lastAppVersion: store.getLastAppVersion(),
    });
    if (!play) return { additionalArguments: [] };
    store.setUserPreference(LAUNCH_INTRO_SEEN_KEY, 'true');
    return {
      additionalArguments: [LAUNCH_INTRO_ARG],
      backgroundColor: LAUNCH_COLORS.background,
      overlayColors: { color: LAUNCH_COLORS.background, symbolColor: LAUNCH_COLORS.text },
    };
  } catch (error) {
    console.warn('[Main] Skipping the launch animation: its preference could not be read or saved.', error);
    return { additionalArguments: [] };
  }
}
