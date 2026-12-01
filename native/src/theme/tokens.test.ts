import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { select: (options: { default?: unknown }) => options.default } }));

const { colors } = await import('./tokens');

/** WCAG 2 relative luminance of a `#rrggbb` color. */
function luminance(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map(at => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(a: string, b: string): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('text colors', () => {
  // The surfaces small text sits on: pages, cards, grouped pages (Settings) and a pressed row.
  const surfaces = ['background', 'surface', 'surfaceRaised', 'surfacePressed', 'grouped', 'card'] as const;

  it.each(['light', 'dark'] as const)('keeps muted and secondary text at 4.5:1 on every surface in %s', scheme => {
    const palette = colors[scheme];
    for (const text of ['textMuted', 'textSecondary'] as const) {
      for (const surface of surfaces) {
        expect.soft(contrast(palette[text], palette[surface]), `${scheme} ${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps muted text a step quieter than secondary text', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const palette = colors[scheme];
      expect(contrast(palette.textMuted, palette.background)).toBeLessThan(contrast(palette.textSecondary, palette.background));
    }
  });
});
