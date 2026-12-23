import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import type { Theme } from '@shared/types/appearance';

import { activeTheme, parsePhoneAppearance, type AppearanceSlot, type PhoneAppearance } from './appearance';

const APPEARANCE_KEY = 'display.appearance';

interface AppearancePreferences {
  appearance: PhoneAppearance;
  /** Turning it off pins the theme on screen now, so nothing changes until another is picked. */
  setFollowSystem(follow: boolean, system: 'light' | 'dark'): void;
  setSlot(slot: AppearanceSlot, theme: Theme): void;
}

/**
 * Settings › Display › Appearance, kept on this device only (expo-secure-store, read synchronously
 * so the first frame is already drawn in the chosen theme). The desktop keeps its own.
 */
export const useAppearancePreferences = create<AppearancePreferences>((set, get) => {
  const update = (appearance: PhoneAppearance) => {
    set({ appearance });
    void SecureStore.setItemAsync(APPEARANCE_KEY, JSON.stringify(appearance), { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }).catch(() => undefined);
  };
  return {
    appearance: parsePhoneAppearance(SecureStore.getItem(APPEARANCE_KEY)),
    setFollowSystem: (follow, system) => {
      const current = get().appearance;
      update(follow ? { ...current, mode: 'system' } : { ...current, mode: 'fixed', theme: activeTheme(current, system) });
    },
    setSlot: (slot, theme) => update({ ...get().appearance, [slot]: theme }),
  };
});
