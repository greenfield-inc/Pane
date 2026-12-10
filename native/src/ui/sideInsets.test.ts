import { describe, expect, it } from 'vitest';

import { bleedSides, columnSides, NO_SIDES, routeSides, hasStatusColumn } from './sideInsets';

// The iPhone Duo: a status column down the top right, reported as a right inset with no top inset.
const duo = { left: 0, right: 84 };
// A phone on its side, with the sensor housing on the left.
const sideways = { left: 59, right: 0 };
const screen = { overlay: false, fullBleed: false, wide: false, docked: false };

describe('routeSides', () => {
  it('pads a screen on both sides, so nothing sits under the Duo status column', () => {
    expect(routeSides(duo, screen)).toEqual({ left: 0, right: 84 });
    expect(routeSides(sideways, screen)).toEqual({ left: 59, right: 0 });
  });

  it('leaves the left to the docked Home beside the screen', () => {
    expect(routeSides({ left: 59, right: 84 }, { ...screen, wide: true, docked: true })).toEqual({ left: 0, right: 84 });
  });

  it('pads a sheet in a phone-sized window and not the card it is in a wide one', () => {
    expect(routeSides(duo, { ...screen, overlay: true })).toEqual(duo);
    expect(routeSides(duo, { ...screen, overlay: true, wide: true })).toEqual(NO_SIDES);
  });

  it('pads nothing for a route that fills the display itself', () => {
    expect(routeSides(duo, { ...screen, overlay: true, fullBleed: true })).toEqual(NO_SIDES);
  });
});

describe('columnSides', () => {
  it('gives each column of a split only the side it touches', () => {
    const sides = { left: 59, right: 84 };
    expect(columnSides(sides, 'left')).toEqual({ left: 59, right: 0 });
    expect(columnSides(sides, 'right')).toEqual({ left: 0, right: 84 });
    expect(columnSides(sides, 'only')).toEqual(sides);
  });
});

describe('bleedSides', () => {
  it('runs a background to the edges and keeps its content where it was', () => {
    expect(bleedSides(duo)).toEqual({ marginLeft: 0, marginRight: -84, paddingLeft: 0, paddingRight: 84 });
    expect(bleedSides(duo, 12)).toEqual({ marginLeft: 0, marginRight: -84, paddingLeft: 12, paddingRight: 96 });
  });

  it('changes nothing where no side is kept clear', () => {
    expect(bleedSides(NO_SIDES, 8)).toEqual({ marginLeft: 0, marginRight: 0, paddingLeft: 8, paddingRight: 8 });
  });
});

describe('hasStatusColumn', () => {
  it('is the iPhone Duo: a right inset with no top or left one', () => {
    expect(hasStatusColumn({ top: 0, left: 0, right: 84 })).toBe(true);
  });

  it('is not a phone held upright or on its side, nor a tablet', () => {
    expect(hasStatusColumn({ top: 62, left: 0, right: 0 })).toBe(false);
    expect(hasStatusColumn({ top: 0, left: 62, right: 62 })).toBe(false);
    expect(hasStatusColumn({ top: 24, left: 0, right: 0 })).toBe(false);
  });
});
