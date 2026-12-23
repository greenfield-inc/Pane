import { describe, expect, it } from 'vitest';
import { THEME_PALETTES } from '../../../shared/theme/generatedThemePalettes';
import type { ThemeColorToken } from '../../../shared/theme/resolveThemePalettes';
import { THEME_CLASSES, type Theme } from '../../../shared/types/appearance';

/**
 * Floating glass (glass plan, D3): the palette, menus, popovers, dialogs and
 * toasts draw --color-glass, a translucent tint of the raised surface, over a
 * 20 px blur of whatever is behind them. Every text colour glass carries
 * (primary, secondary, and tertiary hints and section headers) must keep 4.5:1
 * over both the lightest and the darkest region that can sit behind it in the
 * theme: any part of the window or the terminal. Text behind the glass is not a
 * backdrop of its own: a 20 px blur averages a run of glyphs into the region
 * they sit on. Muted text (placeholders) is drawn in the tertiary colour inside
 * glass (index.css, "Floating glass"), because in several themes it is under
 * 4.5:1 even on the solid surface. A theme that fails gets its own
 * --color-glass in colors.css.
 */

const AA_TEXT = 4.5;

// SAFETY: THEME_CLASSES is a closed object literal, so its keys are exactly Theme.
const THEMES = Object.keys(THEME_CLASSES) as Theme[];

/** What can sit behind floating glass: every region of the window and the terminal. */
const BACKDROPS: readonly ThemeColorToken[] = [
  '--color-bg-primary', '--color-bg-secondary', '--color-bg-tertiary', '--color-bg-chrome', '--color-bg-editor',
  '--color-surface-primary', '--color-surface-secondary', '--color-surface-tertiary',
  '--color-window-base', '--color-window-wash', '--color-platform',
  '--color-terminal-bg',
];

/** The text glass carries: labels, their secondary lines, hints and section headers, and placeholders (as tertiary). */
const TEXT: readonly ThemeColorToken[] = ['--color-text-primary', '--color-text-secondary', '--color-text-tertiary'];

type Rgba = [number, number, number, number];

function parse(theme: Theme, token: ThemeColorToken): Rgba {
  const value = THEME_PALETTES[theme][token];
  const hex = value?.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const channel = (at: number): number => Number.parseInt(hex[1].slice(at, at + 2), 16);
    return [channel(0), channel(2), channel(4), 1];
  }
  const rgba = value?.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] === undefined ? 1 : Number(rgba[4])];
  throw new Error(`${theme} ${token} is ${value}, not a colour this test reads`);
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  const mix = (i: number): number => top[i] * a + bottom[i] * (1 - a);
  return [mix(0), mix(1), mix(2), 1];
}

function luminance([r, g, b]: Rgba): number {
  const [lr, lg, lb] = [r, g, b].map((channel) => channel / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a: Rgba, b: Rgba): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** The lightest and the darkest opaque colour that can sit behind glass in a theme. */
function extremes(theme: Theme): Array<[ThemeColorToken, Rgba]> {
  const opaque = BACKDROPS.map((token): [ThemeColorToken, Rgba] => [token, parse(theme, token)]).filter(([, color]) => color[3] === 1);
  const sorted = [...opaque].sort((a, b) => luminance(a[1]) - luminance(b[1]));
  return [sorted[0], sorted[sorted.length - 1]];
}

describe('floating glass contrast', () => {
  it.each(THEMES)('%s: text on glass keeps 4.5:1 over the lightest and darkest backdrop', (theme) => {
    const glass = parse(theme, '--color-glass');
    const failures: string[] = [];
    for (const [backdropToken, backdrop] of extremes(theme)) {
      const surface = over(glass, backdrop);
      for (const textToken of TEXT) {
        const ratio = contrast(over(parse(theme, textToken), surface), surface);
        if (ratio < AA_TEXT) failures.push(`${textToken} over glass on ${backdropToken}: ${ratio.toFixed(2)}`);
      }
    }
    expect(failures, `${theme} needs its own --color-glass in colors.css`).toEqual([]);
  });

  it('keeps glass translucent (so it blurs what is behind) but mostly opaque, in every theme', () => {
    for (const theme of THEMES) {
      const alpha = parse(theme, '--color-glass')[3];
      expect(alpha, theme).toBeGreaterThanOrEqual(0.7);
      expect(alpha, theme).toBeLessThan(1);
    }
  });
});
