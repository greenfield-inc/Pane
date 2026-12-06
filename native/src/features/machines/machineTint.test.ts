import { describe, expect, it } from 'vitest';

import { THEME_CLASSES, type Theme } from '@shared/types/appearance';

import { contrast as themeContrast, flatten, phoneTheme } from '@/theme/themePalettes';

import { machineDetailName, machineRowWash } from './machineTint';

// SAFETY: THEME_CLASSES is a closed object literal, so its keys are exactly Theme.
const THEMES = Object.keys(THEME_CLASSES) as Theme[];

describe('machineRowWash', () => {
  it('gives each machine slot its own colour, and wraps past the last', () => {
    const palette = phoneTheme('dark').machine;
    expect(machineRowWash(palette, 0, 'dark')).toBe('rgba(196, 181, 253, 0.09)');
    expect(machineRowWash(palette, 1, 'dark')).toBe('rgba(103, 232, 249, 0.09)');
    expect(machineRowWash(palette, palette.length, 'dark')).toBe('rgba(196, 181, 253, 0.09)');
    expect(machineRowWash(phoneTheme('light').machine, 0, 'light')).toBe('rgba(124, 58, 237, 0.05)');
  });

  // A row rests on the page (a swiping row) or on a card (Recent), and is washed there.
  const surfaces = ['background', 'surfaceRaised'] as const;

  it.each(THEMES)('keeps a washed row readable in %s: title and detail at 4.5:1', theme => {
    const { colors, machine, scheme } = phoneTheme(theme);
    machine.forEach((_, slot) => {
      const wash = machineRowWash(machine, slot, scheme);
      for (const surface of surfaces) {
        for (const text of ['text', 'textMuted'] as const) {
          // The wash over the surface over the page, as the row draws it.
          const washed = flatten(wash, flatten(colors[surface], colors.background));
          expect.soft(themeContrast(colors[text], washed), `${text} on ${surface}, slot ${slot}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  });
});

describe('machineDetailName', () => {
  it('keeps a short name whole', () => {
    expect(machineDetailName('studio-mac')).toBe('studio-mac');
    expect(machineDetailName('sixteen-letters-')).toBe('sixteen-letters-');
  });

  it('cuts a long name to 16 characters, ending in an ellipsis', () => {
    expect(machineDetailName("Parsa's MacBook Pro (work, 16-inch)")).toBe("Parsa's MacBook…");
    expect(machineDetailName('desktop-4f9a2c71b3e8')).toBe('desktop-4f9a2c7…');
  });
});
