import { expect, it } from 'vitest';

import { CHAT_LINE_HEIGHT } from './chatLine';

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
