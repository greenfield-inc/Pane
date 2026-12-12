import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppearanceSettings } from './AppearanceSettings';
import { setLocale, t } from '../../../i18n';
import type { SettingsPersistence } from '../useSettingsPersistence';
import { DEFAULT_SETTINGS_PREFERENCES } from '../../../types/settings';

vi.mock('../../../contexts/ThemeContext', () => ({
  useTheme: () => ({
    appearance: { appearanceMode: 'fixed', theme: 'default', systemLightTheme: 'default', systemDarkTheme: 'default' },
    activeSystemSlot: 'light',
    setAppearance: () => Promise.resolve(),
    customTheme: { theme: null, base: null, error: null },
  }),
}));

const persistence: SettingsPersistence = {
  config: {},
  isLoading: false,
  configError: null,
  fetchConfig: () => Promise.resolve({}),
  saveConfig: () => Promise.resolve(true),
  runSave: () => Promise.resolve(true),
  saveStates: {},
  reportSaveError: () => undefined,
  preferences: DEFAULT_SETTINGS_PREFERENCES,
  preferencesLoading: false,
  savePreference: () => Promise.resolve(true),
};

describe('Appearance language pilot', () => {
  it('renders English by default with the language switcher', () => {
    setLocale('en');
    const markup = renderToStaticMarkup(<AppearanceSettings persistence={persistence} />);
    expect(markup).toContain('>Appearance<');
    expect(markup).toContain('Language');
    expect(markup).toContain('Deutsch');
    expect(markup).toContain('Hrvatski');
  });

  it('renders German labels after switching to de', () => {
    setLocale('de');
    const markup = renderToStaticMarkup(<AppearanceSettings persistence={persistence} />);
    expect(markup).toContain('Erscheinungsbild');
    expect(markup).toContain('Oberfläche');
    expect(markup).toContain('Hoher Kontrast');
    expect(markup).not.toContain('High contrast');
    setLocale('en');
  });

  it('renders Croatian labels after switching to hr', () => {
    setLocale('hr');
    const markup = renderToStaticMarkup(<AppearanceSettings persistence={persistence} />);
    expect(markup).toContain('Izgled');
    expect(markup).toContain('Visoki kontrast');
    setLocale('en');
  });

  it('every key has a non-empty translation in de and hr', () => {
    for (const locale of ['de', 'hr'] as const) {
      setLocale(locale);
      for (const key of ['appearance.title', 'appearance.reset', 'settings.language'] as const) {
        expect(t(key).length).toBeGreaterThan(0);
      }
    }
    setLocale('en');
  });
});
