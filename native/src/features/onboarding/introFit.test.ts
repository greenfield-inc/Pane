import { describe, expect, it } from 'vitest';

import { introFit, type IntroSpace } from './introFit';

const MARK = 132;
const WORDS_TOP = MARK + 44;

/** Where the group's top and bottom land after the fit: the mark scales about its own center. */
function placed(space: IntroSpace) {
  const { shift, scale } = introFit(space);
  const center = space.height / 2;
  return {
    shift,
    scale,
    top: center + shift - (MARK / 2) * scale,
    bottom: center + shift + (WORDS_TOP - MARK / 2 + space.words) * scale,
  };
}

describe('introFit', () => {
  it('leaves the mark where the splash drew it when the words fit under it', () => {
    // A tall phone: 900 high, the words end well above Get started.
    expect(introFit({ height: 900, top: 68, bottom: 800, mark: MARK, wordsTop: WORDS_TOP, words: 110 })).toEqual({ shift: 0, scale: 1 });
  });

  it('moves the mark and words up just enough to clear Get started', () => {
    // 640 high with large text: the words would end at 320 + 110 + 200 = 630, under the footer at 560.
    const space = { height: 640, top: 68, bottom: 560, mark: MARK, wordsTop: WORDS_TOP, words: 200 };
    const fit = placed(space);
    expect(fit.scale).toBe(1);
    expect(fit.shift).toBeCloseTo(-70, 5);
    expect(fit.bottom).toBeCloseTo(560, 5);
    expect(fit.top).toBeGreaterThanOrEqual(68);
  });

  it('scales the group down when moving it up to the top is not enough', () => {
    // Landscape, 360 high: room for 236 of a 176 + 120 group.
    const space = { height: 360, top: 68, bottom: 304, mark: MARK, wordsTop: WORDS_TOP, words: 120 };
    const fit = placed(space);
    expect(fit.scale).toBeCloseTo(236 / 296, 5);
    expect(fit.top).toBeCloseTo(68, 5);
    expect(fit.bottom).toBeCloseTo(304, 5);
  });

  it('never scales up, and holds still until the words have been measured', () => {
    expect(introFit({ height: 2000, top: 68, bottom: 1900, mark: MARK, wordsTop: WORDS_TOP, words: 100 })).toEqual({ shift: 0, scale: 1 });
    expect(introFit({ height: 360, top: 68, bottom: 304, mark: MARK, wordsTop: WORDS_TOP, words: 0 })).toEqual({ shift: 0, scale: 1 });
  });
});
