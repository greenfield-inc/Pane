import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { THEME_PALETTES } from '../../../shared/theme/generatedThemePalettes';
import {
  renderThemePalettesModule,
  resolveThemePalettes,
  staleThemePalettes,
} from '../../../shared/theme/resolveThemePalettes';
import { THEME_CLASSES } from '../../../shared/types/appearance';
import { THEME_COLOR_TOKENS } from '../../../shared/types/customTheme';

/**
 * shared/theme/generatedThemePalettes.ts is generated from tokens/colors.css
 * (`pnpm generate-theme-palettes`). colors.css stays the authored source; these
 * tests fail when the checked-in copy falls behind it.
 */

const here = dirname(fileURLToPath(import.meta.url));
const COLORS_CSS = readFileSync(resolve(here, 'tokens/colors.css'), 'utf8');
const GENERATED_FILE = readFileSync(resolve(here, '../../../shared/theme/generatedThemePalettes.ts'), 'utf8');
const REGENERATE = 'colors.css changed without regenerating: run `pnpm generate-theme-palettes` and commit the result';

describe('generated theme palettes', () => {
  it('matches colors.css token for token', () => {
    expect(staleThemePalettes(THEME_PALETTES, resolveThemePalettes(COLORS_CSS)), REGENERATE).toEqual([]);
  });

  it('is exactly what the generator writes', () => {
    expect(GENERATED_FILE, REGENERATE).toBe(renderThemePalettesModule(resolveThemePalettes(COLORS_CSS)));
  });

  it('names the theme and token when a colour changes without regenerating', () => {
    const edited = COLORS_CSS.replace(
      /(:root\.folio \{[^}]*?--color-bg-primary:\s*)[^;]+;/,
      '$1#123456;',
    );
    expect(edited).not.toBe(COLORS_CSS);
    // Tokens mixed from it (a side column's tone) go stale with it.
    expect(staleThemePalettes(THEME_PALETTES, resolveThemePalettes(edited))).toContain(
      `folio --color-bg-primary: generated file has ${THEME_PALETTES.folio['--color-bg-primary']}, colors.css gives #123456`,
    );
  });

  it('holds every shipped theme and every Custom-settable token as a plain colour', () => {
    expect(Object.keys(THEME_PALETTES).sort()).toEqual(Object.keys(THEME_CLASSES).sort());
    expect(Object.keys(THEME_PALETTES)).toHaveLength(27);
    const plain = /^(#[0-9a-f]{6}|rgba\(\d{1,3}, \d{1,3}, \d{1,3}, (0|0?\.\d+)\))$/;
    for (const [theme, palette] of Object.entries(THEME_PALETTES)) {
      expect(Object.keys(palette).sort(), theme).toEqual([...THEME_COLOR_TOKENS].sort());
      for (const [token, value] of Object.entries(palette)) {
        if (value !== null) expect(value, `${theme} ${token}`).toMatch(plain);
      }
    }
  });

  it('leaves a token null only where the theme never sets it', () => {
    // The bare :root blocks set the dark base's tokens, so every theme has them.
    const base = new Set<string>();
    for (const match of COLORS_CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|\})\s*:root\s*\{([^}]*)\}/g)) {
      for (const declaration of match[1].matchAll(/(--color-[\w-]+)\s*:/g)) base.add(declaration[1]);
    }
    for (const [theme, palette] of Object.entries(THEME_PALETTES)) {
      for (const [token, value] of Object.entries(palette)) {
        if (base.has(token)) expect(value, `${theme} ${token}`).not.toBeNull();
      }
    }
    expect(THEME_PALETTES.oled['--color-diff-add-bg']).toBeNull();
    expect(THEME_PALETTES['high-legibility']['--color-diff-add-bg']).toBe('#d3f2da');
  });

  // Expected values were read from Chromium (a 1x1 canvas painted with the computed colour),
  // not worked out the way the resolver works them out.
  it.each([
    ['folio', '--color-bg-primary', '#f6f0e4'],
    ['folio', '--color-surface-selected', 'rgba(31, 27, 23, 0.09)'],
    ['light', '--color-autopilot', '#7250c4'],
    ['dark', '--color-status-success-on-tint', '#84cd88'],
    // A mix of a mix that leaves sRGB in between: the inner result is not clipped.
    ['dot-matrix', '--color-autopilot-on-tint', '#00bef0'],
    ['understory', '--color-status-snoozed-on-tint', '#00b4e0'],
    // #rrggbb40 prints as 0.25, as Chromium prints it.
    ['walnut', '--color-terminal-selection-bg', 'rgba(201, 162, 77, 0.25)'],
  ] as const)('resolves %s %s as the browser does', (theme, token, expected) => {
    expect(resolveThemePalettes(COLORS_CSS)[theme][token]).toBe(expected);
  });
});
