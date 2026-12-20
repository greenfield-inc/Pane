import { describe, expect, it } from 'vitest';

import { THEME_PALETTES } from '@shared/theme/generatedThemePalettes';
import { ALL_THEME_OPTIONS } from '@shared/theme/themeCatalog';
import { THEME_CLASSES, themeBase, type Theme } from '@shared/types/appearance';

import { contrast, desktopTokenFor, flatten, GLASS_ALPHA, glassAlpha, glassBackdrops, MIN_SYMBOL_CONTRAST, MIN_TEXT_CONTRAST, phoneTheme, SOLID_SCRIM, symbolOn, TEXT_SURFACES, WASH_ACCENT, withOpacity, type ThemeColors } from './themePalettes';

/** A token every shipped theme sets. */
function desktopToken(palette: (typeof THEME_PALETTES)[Theme], token: '--color-interactive-primary' | '--color-status-warning' | '--color-status-error' | '--color-interactive-text' | '--color-surface-hover'): string {
  const value = palette[token];
  if (value === null) throw new Error(`${token} is not set`);
  return value;
}

// SAFETY: THEME_CLASSES is a closed object literal, so its keys are exactly Theme.
const THEMES = Object.keys(THEME_CLASSES) as Theme[];

describe('the phone has every desktop theme', () => {
  it('builds all 28, in the desktop picker order', () => {
    expect(ALL_THEME_OPTIONS).toHaveLength(28);
    expect(new Set(ALL_THEME_OPTIONS.map(option => option.id))).toEqual(new Set(THEMES));
    for (const theme of THEMES) expect(phoneTheme(theme).scheme).toBe(themeBase(theme));
  });
});

describe('colours equal the desktop tokens', () => {
  // The criterion's colours: background, surfaces, text and status. The pressed surface, the
  // accent, link text, warning and danger are checked below: each moves only where it must.
  const exact: Array<keyof ThemeColors> = ['background', 'surface', 'surfaceRaised', 'text', 'onAccent', 'onWarning', 'success', 'info', 'neutral', 'border', 'autopilot'];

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

  it.each(THEMES)('keeps the accent, warning, link and error colours the desktop’s wherever those read, in %s', theme => {
    const { colors } = phoneTheme(theme);
    const palette = THEME_PALETTES[theme];
    const desktop = (token: Parameters<typeof desktopToken>[1]) => desktopToken(palette, token);
    if (contrast(colors.onAccent, desktop('--color-interactive-primary')) >= MIN_TEXT_CONTRAST) expect.soft(colors.accent, 'accent').toBe(desktop('--color-interactive-primary'));
    if (contrast(colors.onWarning, desktop('--color-status-warning')) >= MIN_TEXT_CONTRAST) expect.soft(colors.warning, 'warning').toBe(desktop('--color-status-warning'));
    const surfaces = TEXT_SURFACES.map(name => flatten(colors[name], colors.background));
    const reads = (color: string) => surfaces.every(surface => contrast(color, surface) >= MIN_TEXT_CONTRAST);
    if (reads(desktop('--color-status-error'))) expect.soft(colors.danger, 'danger').toBe(desktop('--color-status-error'));
    if (reads(desktop('--color-interactive-text'))) expect.soft(colors.accentText, 'accentText').toBe(desktop('--color-interactive-text'));
  });

  it.each(THEMES)(`draws the symbol on Autopilot’s fill at ${MIN_SYMBOL_CONTRAST}:1 in %s`, theme => {
    const { colors } = phoneTheme(theme);
    expect(contrast(symbolOn(colors.autopilot), colors.autopilot)).toBeGreaterThanOrEqual(MIN_SYMBOL_CONTRAST);
  });

  it.each(THEMES)('draws the pressed surface opaque, as the desktop’s hover over a raised surface, in %s', theme => {
    const { colors } = phoneTheme(theme);
    expect(colors.surfacePressed).toMatch(/^#[0-9a-f]{6}$/);
    expect(colors.surfacePressed).toBe(flatten(desktopToken(THEME_PALETTES[theme], '--color-surface-hover'), colors.surfaceRaised));
  });

  it('draws light themes with a light terminal', () => {
    for (const theme of THEMES.filter(candidate => themeBase(candidate) === 'light')) {
      const { terminal } = phoneTheme(theme);
      expect(contrast('#000000', terminal.background), theme).toBeGreaterThan(contrast('#ffffff', terminal.background));
    }
  });
});

it.each(THEMES)('shows a chat\'s loading bones, code and buttons against its page in %s', theme => {
  const { chat } = phoneTheme(theme);
  expect(contrast(chat.muted, chat.background, chat.background)).toBeGreaterThanOrEqual(1.07);
});

it.each(THEMES)('shows an approval\'s quiet buttons, notes and links against its page in %s', theme => {
  const { colors } = phoneTheme(theme);
  expect(contrast(colors.skeleton, colors.background, colors.background)).toBeGreaterThanOrEqual(1.07);
});

it.each(THEMES)('marks file and skill names in a sent message against its bubble in %s', theme => {
  const { chat, colors } = phoneTheme(theme);
  expect(contrast(chat.mark, colors.skeleton, colors.skeleton)).toBeGreaterThanOrEqual(1.2);
  expect(contrast(chat.foreground, chat.mark, colors.skeleton)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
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

  it.each(THEMES)(`keeps every other text pair at ${MIN_TEXT_CONTRAST}:1 in %s`, theme => {
    const { colors, chat, syntax } = phoneTheme(theme);
    const check = (text: string, surface: string, name: string) => expect.soft(contrast(text, surface, colors.background), name).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    check(colors.onAccent, colors.accent, 'button label on accent');
    check(colors.onWarning, colors.warning, 'badge count on warning');
    check(chat.onPrimary, chat.primary, 'chat send label on primary');
    for (const surface of TEXT_SURFACES) {
      check(colors.danger, colors[surface], `danger on ${surface}`);
      check(colors.accentText, colors[surface], `accentText on ${surface}`);
    }
    for (const surface of ['background', 'muted', 'card'] as const) check(chat.danger, flatten(chat[surface], chat.background), `chat danger on ${surface}`);
    for (const [scope, color] of Object.entries(syntax)) {
      check(color, colors.background, `code ${scope} on the page`);
      check(color, colors.surfaceRaised, `code ${scope} in a code block`);
    }
  });

  it.each(THEMES)('keeps muted text no louder than secondary text in %s', theme => {
    const { colors } = phoneTheme(theme);
    expect(contrast(colors.textMuted, colors.background)).toBeLessThanOrEqual(contrast(colors.textSecondary, colors.background) + 0.01);
  });
});

describe('the wash behind the platforms (Layers, muted)', () => {
  const BLACK_THEMES: Theme[] = ['oled', 'dusk-oled', 'night-owl-oled'];

  it.each(BLACK_THEMES)('stays pure black behind the platforms in %s', theme => {
    const { colors } = phoneTheme(theme);
    for (const name of ['background', 'grouped', 'wash', 'washGrouped'] as const) expect.soft(colors[name], name).toBe('#000000');
  });

  it.each(THEMES.filter(theme => !BLACK_THEMES.includes(theme) && theme !== 'high-legibility' && theme !== 'graphite'))('is made only of the page and the theme’s accent in %s', theme => {
    const { colors, scheme } = phoneTheme(theme);
    const accent = desktopToken(THEME_PALETTES[theme], '--color-interactive-primary');
    expect(colors.wash).toBe(flatten(withOpacity(accent, WASH_ACCENT[scheme]), colors.background));
    expect(colors.washGrouped).toBe(flatten(withOpacity(accent, WASH_ACCENT[scheme]), colors.grouped));
  });

  it('keeps Graphite neutral: page, sidebar, panels and rows are grays, each a step lighter', () => {
    const { colors } = phoneTheme('graphite');
    expect(colors.wash).toBe(colors.background);
    const steps = (['background', 'sidebar', 'card', 'skeleton'] as const).map(name => colors[name]);
    for (const gray of steps) expect(gray).toMatch(/^#([0-9a-f]{2})\1\1$/);
    for (let index = 1; index < steps.length; index++) expect(contrast(steps[index], steps[index - 1]), steps[index]).toBeGreaterThanOrEqual(1.07);
    for (const name of ['text', 'textMuted'] as const) expect(contrast(colors[name], colors.bubble)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    for (const backdrop of glassBackdrops(colors)) expect(contrast(colors.text, colors.glassControl, backdrop), backdrop).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });

  it('leaves High Legibility’s page plain', () => {
    const { colors } = phoneTheme('high-legibility');
    expect(colors.wash).toBe(colors.background);
    expect(colors.washGrouped).toBe(colors.grouped);
  });
});

describe('glass (Layers, muted): the island, the pager and sheets', () => {
  it.each(THEMES)(`keeps text, secondary and muted text (a placeholder) at ${MIN_TEXT_CONTRAST}:1 on glass over the busiest content in %s`, theme => {
    const { colors } = phoneTheme(theme);
    for (const backdrop of glassBackdrops(colors)) {
      for (const text of ['text', 'textSecondary', 'textMuted'] as const) {
        expect.soft(contrast(colors[text], colors.glass, backdrop), `${text} on glass over ${backdrop}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    }
  });

  it.each(THEMES.filter(theme => theme !== 'high-legibility'))('lets content show through in %s', theme => {
    const { colors } = phoneTheme(theme);
    const alpha = Number(/,\s*([\d.]+)\)$/.exec(colors.glass)?.[1]);
    expect(alpha).toBeGreaterThanOrEqual(GLASS_ALPHA[phoneTheme(theme).scheme]);
    expect(alpha).toBeLessThan(1);
  });

  it('is opaque in High Legibility, with its border drawn', () => {
    const { colors } = phoneTheme('high-legibility');
    expect(colors.glass).toMatch(/, 1\)$/);
    expect(colors.glassEdge).toBe(colors.border);
  });

  it('turns opaque when nothing translucent reads', () => {
    expect(glassAlpha('#ffffff', ['#777777'], ['#000000'], 0.5)).toBe(1);
    expect(glassAlpha('#ffffff', ['#000000'], ['#ffffff'], 0.5)).toBe(0.5);
  });

  it.each(THEMES)('dims a receding screen with a 92%% scrim of the page under Reduce transparency in %s', theme => {
    const { colors } = phoneTheme(theme);
    expect(colors.scrimSolid).toBe(withOpacity(colors.background, SOLID_SCRIM));
  });
});
