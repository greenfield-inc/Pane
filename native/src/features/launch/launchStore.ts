import { create } from 'zustand';

/**
 * Where the launch is. The cover (the splash screen's frame, drawn by the app) is up from the first
 * render until the first screen has drawn; then it is `revealed`. Work that isn't needed for the first
 * frame waits for that. A screen that continues the launch itself (onboarding's Launch D) claims the
 * `handoff`, and the cover then leaves at once instead of fading, since the frame under it is its own.
 *
 * Afterwards a tap on the machine menu's logo can `replay` Launch D over the screen (an easter egg). The replay
 * touches nothing above: it only shows, darkens the status bar while its dark is up, and ends.
 */
interface LaunchState {
  revealed: boolean;
  handoff: boolean;
  /** The cover is on screen. */
  covered: boolean;
  /** Onboarding's Launch D shows the launch's dark background. */
  introDark: boolean;
  /** The logo's replay of Launch D is on screen. */
  replaying: boolean;
  /** The replay's dark is up (past its fade's midpoint), so the status bar's icons are light. */
  replayDark: boolean;
  reveal(): void;
  claimHandoff(): void;
  uncover(): void;
  setIntroDark(dark: boolean): void;
  /** Starts the replay; false (and nothing happens) while the launch itself or another replay is up. */
  replay(): boolean;
  setReplayDark(dark: boolean): void;
  /** Ends the replay and hands the status bar back. Safe to call more than once. */
  endReplay(): void;
}

export const useLaunch = create<LaunchState>((set, get) => ({
  revealed: false,
  handoff: false,
  covered: true,
  introDark: false,
  replaying: false,
  replayDark: false,
  reveal: () => set({ revealed: true }),
  claimHandoff: () => set({ handoff: true }),
  uncover: () => set({ covered: false }),
  setIntroDark: dark => set({ introDark: dark }),
  replay: () => {
    const { covered, introDark, replaying } = get();
    if (covered || introDark || replaying) return false;
    set({ replaying: true });
    return true;
  },
  setReplayDark: dark => set({ replayDark: dark }),
  endReplay: () => set({ replaying: false, replayDark: false }),
}));

/** The launch's dark is on screen (dark in either theme), so the status bar's icons are light. */
export function launchIsDark(state: Pick<LaunchState, 'covered' | 'introDark' | 'replayDark'>): boolean {
  return state.covered || state.introDark || state.replayDark;
}

export function useLaunchDark(): boolean {
  return useLaunch(launchIsDark);
}
