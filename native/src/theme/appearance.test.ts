import { describe, expect, it } from 'vitest';

import { activeSlot, activeTheme, DEFAULT_PHONE_APPEARANCE, parsePhoneAppearance } from './appearance';

describe('parsePhoneAppearance', () => {
  it('starts on Folio in light and Graphite in dark, following the system', () => {
    expect(parsePhoneAppearance(null)).toEqual({ mode: 'system', theme: 'folio', light: 'folio', dark: 'graphite' });
  });

  it('keeps the dark theme a phone saved while Dusk (OLED) was the default', () => {
    const saved = { mode: 'system', theme: 'folio', light: 'haar', dark: 'dusk-oled' };
    expect(parsePhoneAppearance(JSON.stringify(saved))).toEqual(saved);
  });

  it('reads a saved choice', () => {
    const saved = { mode: 'fixed', theme: 'ember', light: 'haar', dark: 'abyss' };
    expect(parsePhoneAppearance(JSON.stringify(saved))).toEqual(saved);
  });

  it('puts the default in place of anything unreadable', () => {
    expect(parsePhoneAppearance('not json')).toEqual(DEFAULT_PHONE_APPEARANCE);
    expect(parsePhoneAppearance('null')).toEqual(DEFAULT_PHONE_APPEARANCE);
    expect(parsePhoneAppearance(JSON.stringify({ mode: 'auto', theme: 'custom', light: 'gone', dark: 'oled' })))
      .toEqual({ ...DEFAULT_PHONE_APPEARANCE, dark: 'oled' });
  });
});

describe('activeTheme', () => {
  const appearance = { mode: 'system', theme: 'ember', light: 'folio', dark: 'dusk-oled' } as const;

  it('follows the system between its two themes', () => {
    expect(activeTheme(appearance, 'light')).toBe('folio');
    expect(activeTheme(appearance, 'dark')).toBe('dusk-oled');
    expect(activeSlot(appearance, 'dark')).toBe('dark');
  });

  it('keeps a pinned theme in either', () => {
    const pinned = { ...appearance, mode: 'fixed' } as const;
    expect(activeTheme(pinned, 'light')).toBe('ember');
    expect(activeTheme(pinned, 'dark')).toBe('ember');
    expect(activeSlot(pinned, 'light')).toBe('theme');
  });
});
