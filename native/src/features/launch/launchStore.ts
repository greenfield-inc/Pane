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
  reveal(): void;
  claimHandoff(): void;
}

export const useLaunch = create<LaunchState>(set => ({
  revealed: false,
  handoff: false,
  reveal: () => set({ revealed: true }),
  claimHandoff: () => set({ handoff: true }),
}));
