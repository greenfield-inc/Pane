import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppearanceSettings } from './AppearanceSettings';
import { setLocale, t } from '../../../i18n';
import { ThemeContext, type ThemeContextType } from '../../../contexts/themeContextValue';
import type { SettingsPersistence } from '../useSettingsPersistence';
import { DEFAULT_SETTINGS_PREFERENCES } from '../../../types/settings';

// The real context supplies the theme; no module is mocked.
const themeValue: ThemeContextType = {
  theme: 'folio',
  themeChoice: 'folio',
  themeRevision: 'test',
  customTheme: { theme: null, base: null, error: null },
  appearance: { appearanceMode: 'fixed', theme: 'folio', systemLightTheme: 'folio', systemDarkTheme: 'dusk-oled' },
  prefersDark: false,
  activeSystemSlot: 'light',
  setTheme: () => Promise.resolve(),
  setAppearance: () => Promise.resolve(),
  highContrast: false,
};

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

function renderAppearance(): string {
  return renderToStaticMarkup(
    <ThemeContext.Provider value={themeValue}>
      <AppearanceSettings persistence={persistence} />
    </ThemeContext.Provider>,
  );
}

describe('Appearance language pilot', () => {
  it('renders English by default with the language switcher', () => {
    setLocale('en');
    const markup = renderAppearance();
    expect(markup).toContain('>Appearance<');
    expect(markup).toContain('Language');
    expect(markup).toContain('Deutsch');
    expect(markup).toContain('Hrvatski');
  });

  it('renders German labels after switching to de', () => {
    setLocale('de');
    const markup = renderAppearance();
    expect(markup).toContain('Erscheinungsbild');
    expect(markup).toContain('Oberfläche');
    expect(markup).toContain('Hoher Kontrast');
    expect(markup).not.toContain('High contrast');
    setLocale('en');
  });

  it('renders Croatian labels after switching to hr', () => {
    setLocale('hr');
    const markup = renderAppearance();
    expect(markup).toContain('Izgled');
    expect(markup).toContain('Visoki kontrast');
    setLocale('en');
  });

  it('returns a non-empty string for the checked keys in every locale', () => {
    for (const locale of ['en', 'de', 'hr'] as const) {
      setLocale(locale);
      for (const key of ['appearance.title', 'appearance.reset', 'settings.language'] as const) {
        expect(t(key).length).toBeGreaterThan(0);
      }
    }
    setLocale('en');
  });
});
