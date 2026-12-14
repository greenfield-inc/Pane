import { expect, it, vi } from 'vitest';

import { CHAT_LINE_HEIGHT, MARKDOWN_LINES } from './chatLine';

vi.mock('react-native', () => ({ StyleSheet: { create: (styles: object) => styles, flatten: (styles: object[]) => Object.assign({}, ...styles) } }));
const { default: libraryStyles } = await vi.importActual<{ default: (styles: object) => Record<string, { lineHeight?: number }> }>('react-native-marked/src/theme/styles');

/** iOS's text layout still fits a line that is short of room by about this much (measured with UIKit on a Mac). */
const FITS_WITHIN = 0.00003;

/** The height React Native gives a text of `height` at `top`, as Yoga rounds text (PixelGrid.cpp): whole pixels, kept as 32-bit floats. */
function boxHeight(height: number, top: number, density: number): number {
  const measured = Math.ceil(height * density - 1e-9);
  const pixel = Math.floor(top * density + 0.0001);
  return Math.fround(Math.fround((pixel + measured) / density) - Math.fround(pixel / density));
}

/** Where a text of two to 40 lines gets a box its last line doesn't fit in, in a chat up to 40,000 pt long. */
function cutOff(lineHeight: number): string[] {
  const cut: string[] = [];
  for (const density of [2, 3]) for (const scale of [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5]) for (let lines = 2; lines <= 40; lines++) {
    const height = lines * lineHeight * scale;
    // The float's precision changes at these positions, so only a text across one is rounded unevenly.
    for (const edge of [1024, 2048, 4096, 8192, 16384, 32768]) for (let pixel = -Math.ceil(height * density); pixel <= 0; pixel++) {
      const top = edge + pixel / density;
      if (boxHeight(height, top, density) < height - FITS_WITHIN) { cut.push(`${lines} lines at ${top}, ${scale}x, @${density}x`); break; }
    }
  }
  return cut;
}

it('leaves room for the last line of a message wherever it sits in a long chat', () => {
  expect(cutOff(24)).toContainEqual(expect.stringContaining('2 lines at 20'));
  expect(cutOff(CHAT_LINE_HEIGHT)).toEqual([]);
});

it('leaves that room in every part of a reply the Markdown library gives a line', () => {
  const lines = (styles: object) => Object.entries(libraryStyles(styles))
    .flatMap(([name, style]) => style.lineHeight !== undefined ? [{ name, height: style.lineHeight }] : []);
  expect(lines({}).map(({ name }) => name)).toEqual(expect.arrayContaining(['strong', 'em', 'link', 'codespan', 'codeText', 'li', 'h1', 'h6']));
  for (const { name, height } of lines({ ...MARKDOWN_LINES, text: { lineHeight: CHAT_LINE_HEIGHT } })) expect.soft(cutOff(height), name).toEqual([]);
  // Their size stays the library's own, but for the hundredth.
  for (const [name, { lineHeight }] of Object.entries(MARKDOWN_LINES)) expect.soft(lines({}).find(own => own.name === name)?.height, name).toBe(Math.round(lineHeight));
});
