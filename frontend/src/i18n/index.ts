// Minimal UI translation layer (pilot). The chosen locale is kept on this device only.
// Add a key to `en` first; `de` and `hr` must define every key too (checked by `satisfies`).
const en = {
  'appearance.title': 'Appearance',
  'appearance.description': 'Application-wide interface and sidebar presentation.',
  'appearance.interface': 'Interface',
  'appearance.modeDesc': 'Follow the system or pin one palette.',
  'appearance.modeLabel': 'Appearance mode',
  'appearance.system': 'System',
  'appearance.fixed': 'Fixed',
  'appearance.lightPalette': 'Light palette',
  'appearance.darkPalette': 'Dark palette',
  'appearance.theme': 'Theme',
  'appearance.themeDesc': "Choose Pane's color and surface treatment.",
  'appearance.customTheme': 'Custom theme',
  'appearance.reset': 'Reset',
  'appearance.highContrast': 'High contrast',
  'appearance.reduceTransparency': 'Reduce transparency',
  'settings.language': 'Language',
  'settings.languageDesc': 'Language of the interface. Only parts that are already translated change.',
};

export type MessageKey = keyof typeof en;
export type Locale = 'en' | 'de' | 'hr';

const messages = {
  en,
  de: {
    'appearance.title': 'Erscheinungsbild',
    'appearance.description': 'Oberfläche und Darstellung der Seitenleiste für die ganze App.',
    'appearance.interface': 'Oberfläche',
    'appearance.modeDesc': 'Dem System folgen oder eine Palette festlegen.',
    'appearance.modeLabel': 'Darstellungsmodus',
    'appearance.system': 'System',
    'appearance.fixed': 'Fest',
    'appearance.lightPalette': 'Helle Palette',
    'appearance.darkPalette': 'Dunkle Palette',
    'appearance.theme': 'Design',
    'appearance.themeDesc': 'Farben und Oberflächenstil von Pane wählen.',
    'appearance.customTheme': 'Eigenes Design',
    'appearance.reset': 'Zurücksetzen',
    'appearance.highContrast': 'Hoher Kontrast',
    'appearance.reduceTransparency': 'Transparenz verringern',
    'settings.language': 'Sprache',
    'settings.languageDesc': 'Sprache der Oberfläche. Es ändern sich nur Teile, die schon übersetzt sind.',
  },
  hr: {
    'appearance.title': 'Izgled',
    'appearance.description': 'Izgled sučelja i bočne trake za cijelu aplikaciju.',
    'appearance.interface': 'Sučelje',
    'appearance.modeDesc': 'Prati sustav ili zadrži jednu paletu.',
    'appearance.modeLabel': 'Način izgleda',
    'appearance.system': 'Sustav',
    'appearance.fixed': 'Fiksno',
    'appearance.lightPalette': 'Svijetla paleta',
    'appearance.darkPalette': 'Tamna paleta',
    'appearance.theme': 'Tema',
    'appearance.themeDesc': 'Odaberi boje i stil površina u Paneu.',
    'appearance.customTheme': 'Prilagođena tema',
    'appearance.reset': 'Vrati',
    'appearance.highContrast': 'Visoki kontrast',
    'appearance.reduceTransparency': 'Smanji prozirnost',
    'settings.language': 'Jezik',
    'settings.languageDesc': 'Jezik sučelja. Mijenjaju se samo dijelovi koji su već prevedeni.',
  },
} satisfies Record<Locale, Record<MessageKey, string>>;

const STORAGE_KEY = 'pane.locale';

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Type guard at the localStorage boundary.
function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'de' || value === 'hr';
}

function readStoredLocale(): Locale {
  try {
    const stored: unknown = window.localStorage.getItem(STORAGE_KEY);
    return isLocale(stored) ? stored : 'en';
  } catch {
    return 'en';
  }
}

let current: Locale = readStoredLocale();

export function getLocale(): Locale {
  return current;
}

export function setLocale(locale: Locale): void {
  current = locale;
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // Storage unavailable: the choice lasts until the window reloads.
  }
}

export function t(key: MessageKey): string {
  return messages[current][key];
}
