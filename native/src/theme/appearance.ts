import { DEFAULT_APPEARANCE, isTheme, type AppearanceMode, type Theme } from '@shared/types/appearance';

/**
 * Settings › Display › Appearance, as the desktop's Appearance has it: follow the system with a
 * theme for each of light and dark, or pin one theme. The phone has no Custom theme, so every
 * slot is one of the 27 shipped themes. Plain TypeScript so it is tested without React Native.
 */
export interface PhoneAppearance {
  mode: AppearanceMode;
  /** The pinned theme, used when `mode` is `fixed`. */
  theme: Theme;
  /** The themes used while the phone is in light or in dark, when `mode` is `system`. */
  light: Theme;
  dark: Theme;
}

/** The desktop's defaults (D-27, Q4): Folio in light, Dusk (OLED) in dark, following the system. */
export const DEFAULT_PHONE_APPEARANCE: PhoneAppearance = {
  mode: DEFAULT_APPEARANCE.appearanceMode,
  theme: DEFAULT_APPEARANCE.theme,
  light: DEFAULT_APPEARANCE.systemLightTheme,
  dark: DEFAULT_APPEARANCE.systemDarkTheme,
};

/** The slots a picker can fill. */
export type AppearanceSlot = 'theme' | 'light' | 'dark';

/** A saved appearance, with the default in place of anything missing or no longer valid. */
export function parsePhoneAppearance(saved: string | null): PhoneAppearance {
  if (saved === null) return DEFAULT_PHONE_APPEARANCE;
  let raw: Partial<Record<keyof PhoneAppearance, string>>;
  try {
    raw = JSON.parse(saved) as Partial<Record<keyof PhoneAppearance, string>>;
  } catch {
    return DEFAULT_PHONE_APPEARANCE;
  }
  if (raw === null || typeof raw !== 'object') return DEFAULT_PHONE_APPEARANCE;
  const pick = (value: unknown, fallback: Theme): Theme => (isTheme(value) ? value : fallback);
  return {
    mode: raw.mode === 'system' || raw.mode === 'fixed' ? raw.mode : DEFAULT_PHONE_APPEARANCE.mode,
    theme: pick(raw.theme, DEFAULT_PHONE_APPEARANCE.theme),
    light: pick(raw.light, DEFAULT_PHONE_APPEARANCE.light),
    dark: pick(raw.dark, DEFAULT_PHONE_APPEARANCE.dark),
  };
}

/** The theme on screen now, given the system's light or dark setting. */
export function activeTheme(appearance: PhoneAppearance, system: 'light' | 'dark'): Theme {
  return appearance.mode === 'fixed' ? appearance.theme : appearance[system];
}

/** The slot a picker for the active theme fills: the pinned theme, or the system's current slot. */
export function activeSlot(appearance: PhoneAppearance, system: 'light' | 'dark'): AppearanceSlot {
  return appearance.mode === 'fixed' ? 'theme' : system;
}

export function isAppearanceSlot(value: unknown): value is AppearanceSlot {
  return value === 'theme' || value === 'light' || value === 'dark';
}
