import { describe, expect, it } from 'vitest';

import { cornersAround, groupCorners } from './groupShape';

const R = 14;
const shape = (count: number) => Array.from({ length: count }, (_, index) => groupCorners(index, count, R));
const round = { borderTopLeftRadius: R, borderTopRightRadius: R, borderBottomLeftRadius: R, borderBottomRightRadius: R };
const top = { borderTopLeftRadius: R, borderTopRightRadius: R, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 };
const bottom = { borderTopLeftRadius: 0, borderTopRightRadius: 0, borderBottomLeftRadius: R, borderBottomRightRadius: R };
const square = { borderTopLeftRadius: 0, borderTopRightRadius: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 };

describe('a grouped list’s corners', () => {
  it('rounds a group of one on all four corners', () => {
    expect(shape(1)).toEqual([round]);
  });

  it('rounds a group of two on its outer corners only', () => {
    expect(shape(2)).toEqual([top, bottom]);
  });

  it('squares every middle row of a group of five', () => {
    expect(shape(5)).toEqual([top, square, square, square, bottom]);
  });

  it('gives the focus ring the row’s shape, grown by its padding, with square corners kept square', () => {
    expect(shape(5).map(corners => cornersAround(corners, 3))).toEqual([
      { ...top, borderTopLeftRadius: R + 3, borderTopRightRadius: R + 3 },
      square, square, square,
      { ...bottom, borderBottomLeftRadius: R + 3, borderBottomRightRadius: R + 3 },
    ]);
  });
});
