import { describe, expect, it } from 'vitest';

import { THEME_PALETTES } from '@shared/theme/generatedThemePalettes';
import { ALL_THEME_OPTIONS } from '@shared/theme/themeCatalog';
import { THEME_CLASSES, themeBase, type Theme } from '@shared/types/appearance';

import { contrast, desktopTokenFor, MIN_TEXT_CONTRAST, phoneTheme, TEXT_SURFACES, type ThemeColors } from './themePalettes';

// SAFETY: THEME_CLASSES is a closed object literal, so its keys are exactly Theme.
const THEMES = Object.keys(THEME_CLASSES) as Theme[];

describe('the phone has every desktop theme', () => {
  it('builds all 27, in the desktop picker order', () => {
    expect(ALL_THEME_OPTIONS).toHaveLength(27);
    expect(new Set(ALL_THEME_OPTIONS.map(option => option.id))).toEqual(new Set(THEMES));
    for (const theme of THEMES) expect(phoneTheme(theme).scheme).toBe(themeBase(theme));
  });
});

describe('colours equal the desktop tokens', () => {
  // The criterion's colours: background, surfaces, text, accent and status.
  const exact: Array<keyof ThemeColors> = ['background', 'surface', 'surfaceRaised', 'surfacePressed', 'text', 'accent', 'accentText', 'onAccent', 'success', 'warning', 'danger', 'info', 'neutral', 'border', 'autopilot'];

  it.each(THEMES)('%s', theme => {
    const { colors, terminal, machine } = phoneTheme(theme);
    const palette = THEME_PALETTES[theme];
    for (const name of exact) {
      const token = desktopTokenFor(name);
      expect(token, name).not.toBeNull();
      if (token) expect.soft(colors[name], `${name} from ${token}`).toBe(palette[token]);
    }
    expect(terminal.background).toBe(palette['--color-terminal-bg']);
    expect(terminal.foreground).toBe(palette['--color-terminal-fg']);
    expect(terminal.brightWhite).toBe(palette['--color-terminal-bright-white']);
    expect(machine).toEqual([palette['--color-machine-1'], palette['--color-machine-2'], palette['--color-machine-3'], palette['--color-machine-4'], palette['--color-machine-5'], palette['--color-machine-6']]);
  });

  it('draws light themes with a light terminal', () => {
    for (const theme of THEMES.filter(candidate => themeBase(candidate) === 'light')) {
      const { terminal } = phoneTheme(theme);
      expect(contrast('#000000', terminal.background), theme).toBeGreaterThan(contrast('#ffffff', terminal.background));
    }
  });
});

describe('text colors', () => {
  it.each(THEMES)(`keeps text, secondary and muted text at ${MIN_TEXT_CONTRAST}:1 on every surface in %s`, theme => {
    const { colors, chat } = phoneTheme(theme);
    for (const text of ['text', 'textSecondary', 'textMuted'] as const) {
      for (const surface of TEXT_SURFACES) {
        expect.soft(contrast(colors[text], colors[surface], colors.background), `${text} on ${surface}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    }
    for (const surface of ['background', 'muted', 'card'] as const) {
      expect.soft(contrast(chat.mutedForeground, chat[surface], chat.background), `chat muted on ${surface}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      expect.soft(contrast(chat.foreground, chat[surface], chat.background), `chat text on ${surface}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
  });

  it.each(THEMES)('keeps muted text no louder than secondary text in %s', theme => {
    const { colors } = phoneTheme(theme);
    expect(contrast(colors.textMuted, colors.background)).toBeLessThanOrEqual(contrast(colors.textSecondary, colors.background) + 0.01);
  });
});
