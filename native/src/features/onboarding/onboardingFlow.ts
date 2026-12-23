import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

const SEEN_KEY = 'onboarding.seen';

/** The line under the logo on the intro, Pane's own (README.md). */
export const TAGLINE = 'just terminals. no abstractions.';

/** Under the tagline: what Pane on a phone is for, in the words the connect screen uses. */
export const INTRO_LINE = 'Watch and steer your coding agents from your phone.';

export type OnboardingArt = 'agents' | 'approvals' | 'connect';

export interface OnboardingPage {
  art: OnboardingArt;
  title: string;
  body: string;
}

/** The walkthrough after the intro: what Pane on a phone is for, then how to connect. */
export const ONBOARDING_PAGES: readonly OnboardingPage[] = [
  {
    art: 'agents',
    title: 'Your agents, in your pocket',
    body: 'Every agent running in Pane on your computer, live: which are working, which need you, which are done.',
  },
  {
    art: 'approvals',
    title: 'Answer when they need you',
    body: 'When an agent stops to ask, your phone tells you. Tap Allow and it keeps going.',
  },
  {
    art: 'connect',
    title: 'Connect your computer',
    body: 'Pair this phone with Pane on your computer once. It takes a few seconds.',
  },
];

/** The steps on the last page, in the words the desktop app uses. */
export const CONNECT_STEPS: readonly string[] = [
  'Open Pane on your computer',
  'Click Pair a device on its Home page',
  'Scan the code it shows',
];

/** Where Continue goes from a page: the next page, or `null` on the last one. */
export function nextPage(index: number): number | null {
  return index + 1 < ONBOARDING_PAGES.length ? index + 1 : null;
}

/** The page a horizontal scroll offset rests on, clamped to the pages there are. */
export function pageAtOffset(offset: number, width: number): number {
  if (width <= 0) return 0;
  return Math.min(ONBOARDING_PAGES.length - 1, Math.max(0, Math.round(offset / width)));
}

interface OnboardingState {
  /** The intro and walkthrough have been shown once on this phone; the connect screen opens straight away after. */
  seen: boolean;
  markSeen(): void;
}

/** Remembered on this device (expo-secure-store, read synchronously so the first frame already knows). */
function readSeen(): boolean {
  try {
    return SecureStore.getItem(SEEN_KEY) === 'true';
  } catch {
    // An unreadable keychain must not stop the app from starting: show the onboarding again.
    return false;
  }
}

export const useOnboarding = create<OnboardingState>(set => ({
  seen: readSeen(),
  markSeen: () => {
    set({ seen: true });
    void SecureStore.setItemAsync(SEEN_KEY, 'true').catch(() => undefined);
  },
}));
