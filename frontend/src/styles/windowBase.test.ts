import { describe, expect, it } from 'vitest';
import { THEME_PALETTES } from '../../../shared/theme/generatedThemePalettes';
import { windowBaseFor } from '../../../shared/theme/themeCatalog';
import type { ThemeColorToken } from '../../../shared/theme/resolveThemePalettes';
import { THEME_CLASSES, type Theme } from '../../../shared/types/appearance';

/**
 * The window base draws no dividing lines (glass plan, D1), so neighbouring
 * regions are told apart by tone alone. Over every theme's generated palette:
 * on the Hybrid (sharp themes) the sidebar's block against the content beside
 * it (the editor and the terminal; the tab bar is frame too, and may share its tone); on Layers (rounded themes) the
 * base against the platforms that sit on it (the sidebar, and the content's
 * tab bar, editor and details column). A theme that fails gets its own token value in colors.css.
 */

/** The smallest WCAG contrast ratio between two neighbouring regions. 1.05 is about Light's sidebar against its white editor. */
const MIN_TONE_STEP = 1.05;

// SAFETY: THEME_CLASSES is a closed object literal, so its keys are exactly Theme.
const THEMES = Object.keys(THEME_CLASSES) as Theme[];

function color(theme: Theme, token: ThemeColorToken): string {
  const value = THEME_PALETTES[theme][token];
  if (!value || !/^#[0-9a-f]{6}$/.test(value)) throw new Error(`${theme} ${token} is ${value}, not an opaque colour`);
  return value;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function toneStep(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** The pairs of regions that touch with no line between them, for one theme. */
function neighbours(theme: Theme): Array<[string, ThemeColorToken, ThemeColorToken]> {
  if (windowBaseFor(theme) === 'hybrid') {
    return [
      ['sidebar | editor', '--color-platform', '--color-bg-editor'],
      ['sidebar | terminal', '--color-platform', '--color-terminal-bg'],
    ];
  }
  const pairs: Array<[string, ThemeColorToken, ThemeColorToken]> = [['base | sidebar', '--color-window-base', '--color-platform']];
  // On a black theme the content platform is black on black: its own edge tells it apart, by design.
  if (color(theme, '--color-window-base') !== '#000000') {
    pairs.push(['base | tab bar', '--color-window-base', '--color-column'], ['base | editor', '--color-window-base', '--color-bg-editor'], ['base | details', '--color-window-base', '--color-surface-primary']);
  }
  return pairs;
}

/**
 * Inside the window (glass plan, D2): Approvals' list column sits on the base
 * between the sidebar and the open approval, and a side column (a Pane's or a
 * to-do's details, Settings' list on the Hybrid) sits beside the content, with
 * no line between them either.
 */
function insideNeighbours(theme: Theme): Array<[string, ThemeColorToken, ThemeColorToken]> {
  // The tab bar takes the side column's tone, over a chat or page, a file and a terminal.
  const pairs: Array<[string, ThemeColorToken, ThemeColorToken]> = [
    ['content | side column', '--color-bg-primary', '--color-column'],
    ['tab bar | editor', '--color-column', '--color-bg-editor'],
    ['tab bar | terminal', '--color-column', '--color-terminal-bg'],
  ];
  const black = color(theme, '--color-window-base') === '#000000';
  if (windowBaseFor(theme) === 'hybrid') pairs.push(['sidebar | approvals list', '--color-platform', '--color-window-base']);
  // On a black theme the open approval is black on black: its edge tells it apart, on both bases.
  if (!black) pairs.push(['approvals list | open approval', '--color-window-base', '--color-bg-primary']);
  return pairs;
}

describe('window base tones', () => {
  it.each(THEMES)('%s: neighbouring regions differ by a tone step', (theme) => {
    const failures = neighbours(theme)
      .map(([label, a, b]) => ({ label, step: toneStep(color(theme, a), color(theme, b)) }))
      .filter(({ step }) => step < MIN_TONE_STEP)
      .map(({ label, step }) => `${label}: ${step.toFixed(3)}`);
    expect(failures, `${theme} needs its own --color-window-base or --color-platform in colors.css`).toEqual([]);
  });

  it.each(THEMES)('%s: regions inside the window differ by a tone step', (theme) => {
    const failures = insideNeighbours(theme)
      .map(([label, a, b]) => ({ label, step: toneStep(color(theme, a), color(theme, b)) }))
      .filter(({ step }) => step < MIN_TONE_STEP)
      .map(({ label, step }) => `${label}: ${step.toFixed(3)}`);
    expect(failures, `${theme} needs its own --color-column or --color-window-base in colors.css`).toEqual([]);
  });

  it('draws plain black behind the platforms on black themes, with no wash', () => {
    const black = THEMES.filter((theme) => THEME_PALETTES[theme]['--color-bg-primary'] === '#000000');
    expect(black.sort()).toEqual(['dusk-oled', 'night-owl-oled', 'oled']);
    for (const theme of black) {
      expect(THEME_PALETTES[theme]['--color-window-base'], theme).toBe('#000000');
      expect(THEME_PALETTES[theme]['--color-window-wash'], theme).toBe('#000000');
    }
  });

  it('gives every theme an opaque base and platform (only the edge is translucent)', () => {
    for (const theme of THEMES) {
      for (const token of ['--color-window-base', '--color-window-wash', '--color-platform', '--color-column'] as const) color(theme, token);
    }
  });
});
