import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ALL_THEME_OPTIONS, getThemeCorners } from '../../../shared/theme/themeCatalog';
import { cardRadiusPx, themeCornerMismatches } from '../../../shared/theme/themeCorners';

const EFFECTS_CSS = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'tokens/effects.css'), 'utf8');

describe('theme shape', () => {
  it('marks the 4 px and 6 px themes sharp and the rest rounded (D-30)', () => {
    const sharp = ALL_THEME_OPTIONS.filter((option) => option.corners === 'sharp').map((option) => option.id).sort();
    expect(sharp).toEqual([
      'acid', 'dark', 'dot-matrix', 'folio', 'forge', 'light', 'newsprint', 'night-owl', 'night-owl-oled', 'oled', 'terracotta',
    ]);
    expect(ALL_THEME_OPTIONS.filter((option) => option.corners === 'rounded')).toHaveLength(16);
  });

  it("agrees with every theme's card corners in effects.css", () => {
    expect(themeCornerMismatches(EFFECTS_CSS)).toEqual([]);
  });

  it('reads card corners through the cascade, including themes with no block of their own', () => {
    expect(cardRadiusPx(EFFECTS_CSS, 'folio')).toBe(4);
    expect(cardRadiusPx(EFFECTS_CSS, 'light')).toBe(6);
    expect(cardRadiusPx(EFFECTS_CSS, 'dusk-oled')).toBe(8);
    expect(cardRadiusPx(EFFECTS_CSS, 'light-rounded')).toBe(12);
  });

  it('names the theme when its corners cross the line without its shape changing', () => {
    const rounder = EFFECTS_CSS.replace(/(:root\.folio \{[^}]*?--card-radius:\s*)[^;]+;/, '$1var(--radius-lg);');
    expect(rounder).not.toBe(EFFECTS_CSS);
    expect(themeCornerMismatches(rounder)).toEqual([
      expect.stringMatching(/^folio is marked sharp but its card corners are 8 px, which is rounded/),
    ]);
  });

  it('names the theme when its shape changes without its corners', () => {
    const mismatches = themeCornerMismatches(EFFECTS_CSS, (theme) => (theme === 'dusk' ? 'sharp' : getThemeCorners(theme)));
    expect(mismatches).toEqual([expect.stringMatching(/^dusk is marked sharp but its card corners are 8 px/)]);
  });
});
