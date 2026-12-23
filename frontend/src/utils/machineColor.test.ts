import { describe, expect, it } from 'vitest';
import { assignMachineColorSlots, MACHINE_COLOR_COUNT, MACHINE_COLOR_NAMES, machineColorsClose, preferredMachineColorSlot, settleMachineColorSlots } from '../../../shared/utils/machineColor';
import { THEME_PALETTES } from '../../../shared/theme/generatedThemePalettes';
import { THEME_CLASSES } from '../../../shared/types/appearance';
import type { ThemeColorToken } from '../../../shared/theme/resolveThemePalettes';

// FNV-1a 32-bit reference vectors: "a" = 0xe40c292c, "foobar" = 0xbf9cf968.
// Both are 4 mod 6, which makes them a ready-made clash.
describe('machine colour slots', () => {
  it('derives the slot from the name, ignoring case and spaces', () => {
    expect(preferredMachineColorSlot('a')).toBe(4);
    expect(preferredMachineColorSlot('foobar')).toBe(4);
    expect(preferredMachineColorSlot(' FooBar ')).toBe(4);
  });

  it("settles a clash in sorted order, whatever order the names arrive in, clear of the earlier colour's neighbours", () => {
    // Orange is taken, so foobar takes the next slot every other place round the wheel from it:
    // Rose (5) and Violet (0) are on the other half, Cyan (1) is on Orange's.
    const expected = new Map([['a', 4], ['foobar', 1]]);
    expect(assignMachineColorSlots(['a', 'foobar'])).toEqual(expected);
    expect(new Map([...assignMachineColorSlots(['foobar', 'a'])].sort())).toEqual(expected);
  });

  it('gives six machines six different colours', () => {
    const names = ['studio-mac', 'build-box', 'office-pc', 'travel-laptop', 'cloud-vm', 'a'];
    const slots = assignMachineColorSlots(names);
    expect(new Set(slots.values()).size).toBe(6);
  });
});

/** OKLab of an `#rrggbb` colour. */
function oklab(hex: string): [number, number, number] {
  // SAFETY: mapping a three-element array gives three channels.
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808595498 * s,
  ];
}

function distance(a: string, b: string): number {
  const [x, y] = [oklab(a), oklab(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** How far apart (OKLab) any two machine colours are at least: well past a just-visible step of about 0.02. */
const MIN_MACHINE_COLOR_DISTANCE = 0.1;
/** How far apart two colours that are not neighbours on the wheel are at least: what up to three machines get. */
const MIN_APART_COLOR_DISTANCE = 0.2;

/** How far (OKLab) a machine colour stays from the theme's error colour, so a tinted row never reads as a failure. */
const MIN_ERROR_COLOR_DISTANCE = 0.07;

const slotColors = (theme: keyof typeof THEME_PALETTES) => Array.from({ length: MACHINE_COLOR_COUNT }, (_, slot) => {
  // SAFETY: every generated palette carries the six machine colours.
  const value = THEME_PALETTES[theme][`--color-machine-${slot + 1}` as ThemeColorToken];
  if (!value || !/^#[0-9a-f]{6}$/.test(value)) throw new Error(`${theme} machine ${slot + 1} is ${value}`);
  return value;
});

// SAFETY: THEME_PALETTES is a generated object literal, so its keys are exactly its theme ids.
const THEMES = Object.keys(THEME_PALETTES) as Array<keyof typeof THEME_PALETTES>;
// SAFETY: every generated palette's theme id is a THEME_CLASSES key, whose value is a list of class names.
const LIGHT_THEMES = THEMES.filter((theme) => (THEME_CLASSES[theme] as readonly string[]).includes('light'));

describe('machine colours are clearly apart (D-42)', () => {
  it.each(THEMES)('%s: every two machine colours are at least 0.1 apart in OKLab', (theme) => {
    const colors = slotColors(theme);
    const close: string[] = [];
    colors.forEach((a, i) => colors.slice(i + 1).forEach((b, offset) => {
      const apart = distance(a, b);
      if (apart < MIN_MACHINE_COLOR_DISTANCE) close.push(`${i + 1} and ${i + offset + 2}: ${apart.toFixed(3)}`);
    }));
    expect(close).toEqual([]);
  });

  // Light themes, where a soft red wash reads as a failure; on dark themes the deeper wash does not (D-42).
  it.each(LIGHT_THEMES)('%s: no machine colour reads as the error colour', (theme) => {
    const error = THEME_PALETTES[theme]['--color-status-error'];
    if (!error || !/^#[0-9a-f]{6}$/.test(error)) throw new Error(`${theme} error colour is ${error}`);
    const close = slotColors(theme)
      .map((color, slot) => [slot + 1, distance(color, error)] as const)
      .filter(([, apart]) => apart < MIN_ERROR_COLOR_DISTANCE)
      .map(([slot, apart]) => `${slot}: ${apart.toFixed(3)}`);
    expect(close).toEqual([]);
  });

  it.each(THEMES)('%s: two colours that are not neighbours on the wheel are at least 0.2 apart', (theme) => {
    const colors = slotColors(theme);
    const close: string[] = [];
    colors.forEach((a, i) => colors.forEach((b, j) => {
      if (j <= i || machineColorsClose(i, j)) return;
      const apart = distance(a, b);
      if (apart < MIN_APART_COLOR_DISTANCE) close.push(`${i + 1} and ${j + 1}: ${apart.toFixed(3)}`);
    }));
    expect(close).toEqual([]);
  });

  it('never gives up to three machines neighbouring colours, whatever their names', () => {
    const names = ['parsa-devbox', 'Parsas-MacBook-Pro', 'Mac.localdomain', 'studio-mac', 'build-box', 'travel-laptop', 'a', 'foobar', 'office-pc'];
    for (const first of names) for (const second of names) for (const third of names) {
      if (new Set([first, second, third]).size < 3) continue;
      const slots = [...assignMachineColorSlots([first, second, third]).values()];
      for (const [i, a] of slots.entries()) for (const b of slots.slice(i + 1)) expect(machineColorsClose(a, b), `${first}, ${second}, ${third}`).toBe(false);
    }
  });

  // The listing names more than the person's machines: an offline one, a VM, a teammate's Pane (F-1).
  const EXTRA_NAMES = ['ci-runner', 'old-nas', 'teammate-mbp', 'gpu-vm', 'zz-build', 'aa-kiosk'];

  it('keeps three own machines apart however many other machines the listing names', () => {
    const own = ['parsa-devbox', 'Parsas-MacBook-Pro', 'Mac.localdomain'];
    for (let count = 3; count <= EXTRA_NAMES.length; count += 1) {
      for (let start = 0; start + count <= EXTRA_NAMES.length; start += 1) {
        const extra = EXTRA_NAMES.slice(start, start + count);
        const slots = assignMachineColorSlots([...extra, ...own], own);
        const mine = own.map((name) => slots.get(name) ?? -1);
        for (const [i, x] of mine.entries()) for (const y of mine.slice(i + 1)) expect(machineColorsClose(x, y), extra.join(', ')).toBe(false);
      }
    }
  });

  it('never recolours an own machine when one more other machine is listed', () => {
    const names = ['parsa-devbox', 'Parsas-MacBook-Pro', 'Mac.localdomain', 'studio-mac', 'build-box', 'travel-laptop', 'a', 'foobar', 'office-pc'];
    for (const first of names) for (const second of names) for (const third of names) {
      const own = [...new Set([first, second, third])];
      const before = assignMachineColorSlots(own, own);
      for (const extra of EXTRA_NAMES) {
        const after = assignMachineColorSlots([...own, extra], own);
        for (const name of own) expect(after.get(name), `${own.join(', ')} + ${extra}`).toBe(before.get(name));
      }
    }
  });

  it("gives the person's three machines Violet, Lime and Rose, with an old offline machine listed too", () => {
    const own = ['parsa-devbox', 'Parsas-MacBook-Pro', 'Mac.localdomain'];
    const slots = assignMachineColorSlots(['ci-runner', ...own], own);
    expect(own.map((name) => MACHINE_COLOR_NAMES[slots.get(name) ?? -1])).toEqual(['Violet', 'Lime', 'Rose']);
  });

  it("gives the person's three machines three different colours, apart in light and dark", () => {
    const names = ['parsa-devbox', 'Parsas-MacBook-Pro', 'Mac.localdomain'];
    const auto = assignMachineColorSlots(names);
    const settled = settleMachineColorSlots(names.map((name) => ({ id: name, name, auto: auto.get(name) ?? 0, own: true })));
    const slots = names.map((name) => settled.get(name)?.slot ?? -1);
    expect(new Set(slots).size).toBe(3);
    for (const theme of ['light', 'dark'] as const) {
      const colors = slots.map((slot) => slotColors(theme)[slot] ?? '');
      expect(distance(colors[0] ?? '', colors[1] ?? '')).toBeGreaterThanOrEqual(MIN_APART_COLOR_DISTANCE);
      expect(distance(colors[0] ?? '', colors[2] ?? '')).toBeGreaterThanOrEqual(MIN_APART_COLOR_DISTANCE);
      expect(distance(colors[1] ?? '', colors[2] ?? '')).toBeGreaterThanOrEqual(MIN_APART_COLOR_DISTANCE);
    }
  });
});

describe('settleMachineColorSlots', () => {
  it('leaves machines that are already apart as they are, picks included', () => {
    const settled = settleMachineColorSlots([
      { id: 'a', name: 'a', auto: 0, own: true },
      { id: 'b', name: 'b', auto: 1, picked: 3, own: true },
      { id: 'c', name: 'c', auto: 5 },
    ]);
    expect(settled).toEqual(new Map([
      ['b', { slot: 3, repaired: false }],
      ['a', { slot: 0, repaired: false }],
      ['c', { slot: 5, repaired: false }],
    ]));
  });

  it('moves the later of two hand-picked colours to a free one, and says so to be saved', () => {
    const settled = settleMachineColorSlots([
      { id: 'zed', name: 'zed', auto: 4, picked: 2, own: true },
      { id: 'amy', name: 'amy', auto: 0, picked: 2, own: true },
    ]);
    expect(settled.get('amy')).toEqual({ slot: 2, repaired: false });
    expect(settled.get('zed')).toEqual({ slot: 3, repaired: true });
  });

  it('keeps a hand-picked colour and moves the automatic one that had it', () => {
    const settled = settleMachineColorSlots([
      { id: 'auto', name: 'auto', auto: 5, own: true },
      { id: 'picked', name: 'picked', auto: 1, picked: 5, own: true },
    ]);
    expect(settled.get('picked')).toEqual({ slot: 5, repaired: false });
    expect(settled.get('auto')).toEqual({ slot: 0, repaired: false });
  });

  it('a pick moves no other machine unless the two would be one colour, so the rest match the phone', () => {
    // Cyan (1) is picked; Violet (0) and Lime (3) sit next to it on the wheel and stay.
    const settled = settleMachineColorSlots([
      { id: 'picked', name: 'picked', auto: 5, picked: 1, own: true },
      { id: 'violet', name: 'violet', auto: 0, own: true },
      { id: 'lime', name: 'lime', auto: 3, own: true },
      { id: 'cyan', name: 'cyan', auto: 1, own: true },
    ]);
    expect(settled.get('violet')?.slot).toBe(0);
    expect(settled.get('lime')?.slot).toBe(3);
    expect(settled.get('cyan')?.slot).not.toBe(1);
  });

  it("settles the person's own machines before ones only seen on Tailscale", () => {
    const settled = settleMachineColorSlots([
      { id: 'seen', name: 'aaa-seen', auto: 2 },
      { id: 'mine', name: 'zzz-mine', auto: 2, own: true },
    ]);
    expect(settled.get('mine')?.slot).toBe(2);
    expect(settled.get('seen')?.slot).toBe(3);
  });

  it('past six machines, one with no free colour keeps its own', () => {
    const claims = Array.from({ length: 7 }, (_, index) => ({ id: `m${index}`, name: `m${index}`, auto: index % MACHINE_COLOR_COUNT, own: true }));
    const settled = settleMachineColorSlots(claims);
    expect(new Set([...settled.values()].map((color) => color.slot)).size).toBe(MACHINE_COLOR_COUNT);
    expect(settled.get('m6')).toEqual({ slot: 0, repaired: false });
  });
});
