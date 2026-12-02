import { create } from 'zustand';

/**
 * Where the launch is. The cover (the splash screen's frame, drawn by the app) is up from the first
 * render until the first screen has drawn; then it is `revealed`. Work that isn't needed for the first
 * frame waits for that. A screen that continues the launch itself (onboarding's Launch D) claims the
 * `handoff`, and the cover then leaves at once instead of fading, since the frame under it is its own.
 */
interface LaunchState {
  revealed: boolean;
  handoff: boolean;
  /** The cover is on screen. */
  covered: boolean;
  /** Onboarding's Launch D shows the launch's dark background. */
  introDark: boolean;
  reveal(): void;
  claimHandoff(): void;
  uncover(): void;
  setIntroDark(dark: boolean): void;
}

export const useLaunch = create<LaunchState>(set => ({
  revealed: false,
  handoff: false,
  covered: true,
  introDark: false,
  reveal: () => set({ revealed: true }),
  claimHandoff: () => set({ handoff: true }),
  uncover: () => set({ covered: false }),
  setIntroDark: dark => set({ introDark: dark }),
}));

/** The launch's dark is on screen (dark in either theme), so the status bar's icons are light. */
export function useLaunchDark(): boolean {
  return useLaunch(state => state.covered || state.introDark);
}
