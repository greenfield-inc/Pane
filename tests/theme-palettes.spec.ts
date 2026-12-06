import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { THEME_PALETTES } from '../shared/theme/generatedThemePalettes';
import { THEME_CLASSES } from '../shared/types/appearance';

/**
 * shared/theme/generatedThemePalettes.ts resolves colors.css without a browser
 * (shared/theme/resolveThemePalettes.ts). This checks every colour against what
 * Chromium computes for the same theme classes, so a resolver that drifts from
 * the browser (a new color-mix form, a rounding change) fails here, not on a phone.
 * Channels may differ by one step: the two convert through OKLab with
 * matrices rounded differently.
 */

const COLORS_CSS = readFileSync(path.join(__dirname, '..', 'frontend', 'src', 'styles', 'tokens', 'colors.css'), 'utf8');
const UNSET = 'rgba(1, 2, 3, 0.5)';

type Rgba = [number, number, number, number];

function parseGenerated(value: string): Rgba {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(value);
  if (hex) return [Number.parseInt(hex[1], 16), Number.parseInt(hex[2], 16), Number.parseInt(hex[3], 16), 1];
  const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value);
  if (!rgba) throw new Error(`not a generated colour: ${value}`);
  return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
}

test('every generated palette colour matches what Chromium computes from colors.css', async ({ page }) => {
  await page.setContent(`<style>${COLORS_CSS}</style><div id="probe"></div>`);
  const problems: string[] = [];
  for (const [theme, palette] of Object.entries(THEME_PALETTES)) {
    // SAFETY: THEME_PALETTES is generated with exactly the THEME_CLASSES keys.
    const classes = THEME_CLASSES[theme as keyof typeof THEME_CLASSES];
    const computed = await page.evaluate(({ classes: themeClasses, tokens, unset }) => {
      document.documentElement.className = themeClasses.join(' ');
      const probe = document.getElementById('probe');
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!probe || !context) throw new Error('probe page did not load');
      return tokens.map((token) => {
        probe.style.color = `var(${token}, ${unset})`;
        const color = getComputedStyle(probe).color;
        // Alpha from the computed value; channels from painting it opaque, clipped to sRGB as a screen shows them.
        const rgbaAlpha = /^rgba\(\d+, \d+, \d+, ([\d.]+)\)$/.exec(color);
        const slashAlpha = /\s\/\s([\d.]+)\)$/.exec(color);
        const alpha = Number(rgbaAlpha?.[1] ?? slashAlpha?.[1] ?? 1);
        context.fillStyle = rgbaAlpha
          ? color.replace(/^rgba\((\d+, \d+, \d+), [\d.]+\)$/, 'rgb($1)')
          : color.replace(/\s\/\s[\d.]+\)$/, ')');
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
        return { token, color, rgba: [r, g, b, alpha] };
      });
    }, { classes, tokens: Object.keys(palette), unset: UNSET });

    for (const { token, color, rgba } of computed) {
      // SAFETY: token came from Object.keys(palette) above.
      const generated = palette[token as keyof typeof palette];
      if (generated === null) {
        if (color !== UNSET) problems.push(`${theme} ${token}: generated null, Chromium ${color}`);
        continue;
      }
      const expected = parseGenerated(generated);
      const channel = Math.max(...[0, 1, 2].map((index) => Math.abs(expected[index] - rgba[index])));
      if (channel > 1 || Math.abs(expected[3] - rgba[3]) > 0.001) {
        problems.push(`${theme} ${token}: generated ${generated}, Chromium ${color} (${rgba.join(', ')})`);
      }
    }
  }
  expect(problems).toEqual([]);
});
