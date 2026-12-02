import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { select: (options: { default?: unknown }) => options.default } }));

const { colors, machineColors } = await import('@/theme/tokens');
const { machineDetailName, machineRowTint } = await import('./machineTint');

type Rgb = [number, number, number];

function parseHex(hex: string): Rgb {
  return [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
}

/** An `rgba(r, g, b, a)` colour drawn over an opaque `#rrggbb` one. */
function over(rgba: string, hex: string): Rgb {
  const [red, green, blue, alpha] = (/rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(rgba) ?? []).slice(1).map(Number) as [number, number, number, number];
  const under = parseHex(hex);
  return [red, green, blue].map((channel, at) => channel * alpha + (under[at] ?? 0) * (1 - alpha)) as Rgb;
}

/** WCAG 2 relative luminance. */
function luminance(rgb: Rgb): number {
  const [red, green, blue] = rgb.map(value => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(a: Rgb, b: Rgb): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}

describe('machineRowTint', () => {
  it('gives each machine slot its own colour, and wraps past the last', () => {
    const palette = machineColors.dark;
    expect(machineRowTint(palette, 0, 'dark').edge).toBe('#c4b5fd');
    expect(machineRowTint(palette, 1, 'dark').edge).toBe('#67e8f9');
    expect(machineRowTint(palette, palette.length, 'dark').edge).toBe('#c4b5fd');
    expect(machineRowTint(palette, 0, 'dark').wash).toBe('rgba(196, 181, 253, 0.09)');
    expect(machineRowTint(machineColors.light, 0, 'light').wash).toBe('rgba(124, 58, 237, 0.05)');
  });

  // A row rests on the page (a swiping row) or on a card (Recent), and is washed there.
  const surfaces = ['background', 'surfaceRaised'] as const;

  it.each(['light', 'dark'] as const)('keeps a washed row readable in %s: title and detail at 4.5:1', scheme => {
    const palette = colors[scheme];
    machineColors[scheme].forEach((_, slot) => {
      const { wash } = machineRowTint(machineColors[scheme], slot, scheme);
      for (const surface of surfaces) {
        const washed = over(wash, palette[surface]);
        for (const text of ['text', 'textMuted'] as const) {
          expect.soft(contrast(parseHex(palette[text]), washed), `${scheme} ${text} on ${surface}, slot ${slot}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  });

  it.each(['light', 'dark'] as const)('draws the edge bar at 3:1 against the row in %s', scheme => {
    const palette = colors[scheme];
    machineColors[scheme].forEach((edge, slot) => {
      const { wash } = machineRowTint(machineColors[scheme], slot, scheme);
      for (const surface of surfaces) {
        expect.soft(contrast(parseHex(edge), over(wash, palette[surface])), `${scheme} edge on ${surface}, slot ${slot}`).toBeGreaterThanOrEqual(3);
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
