import { describe, expect, it } from 'vitest';

import { columnRange, columnStops, columnWidth, homeColumnWidth, nearestStop, isWide, orientationOf, RAIL_WIDTH } from './windowRule';

describe('the window rule', () => {
  it('draws Home beside the open screen from 600 × 480 dp', () => {
    expect(isWide({ width: 600, height: 480 })).toBe(true);
    expect(isWide({ width: 852, height: 883 })).toBe(true);
    expect(isWide({ width: 1280, height: 800 })).toBe(true);
  });

  it('keeps the phone layout below either edge', () => {
    expect(isWide({ width: 599, height: 900 })).toBe(false);
    expect(isWide({ width: 900, height: 479 })).toBe(false);
    // A folded Pixel 9 Pro Fold, and a phone on its side.
    expect(isWide({ width: 443, height: 994 })).toBe(false);
    expect(isWide({ width: 994, height: 443 })).toBe(false);
  });

  it('gives Home 36% of the window, from 280 to 352 dp', () => {
    expect(columnWidth(600)).toBe(280);
    expect(columnWidth(756)).toBe(280);
    expect(columnWidth(800)).toBe(288);
    expect(columnWidth(852)).toBe(307);
    expect(columnWidth(883)).toBe(318);
    expect(columnWidth(1280)).toBe(352);
  });

  it('lets Home be dragged from 240 dp to 500 dp, leaving the open screen 320 dp', () => {
    expect(columnRange(600)).toEqual({ min: 240, max: 280 });
    expect(columnRange(852)).toEqual({ min: 240, max: 500 });
    expect(columnRange(1280)).toEqual({ min: 240, max: 500 });
  });

  it('rests Home on a few standard widths: compact, the default and half the window', () => {
    expect(columnStops(600)).toEqual([280]);
    expect(columnStops(700)).toEqual([280, 350]);
    // Compact is too close to the default here to be its own stop.
    expect(columnStops(852)).toEqual([307, 426]);
    expect(columnStops(1280)).toEqual([280, 352, 500]);
    for (const width of [600, 700, 852, 1280]) expect(columnStops(width)).toContain(homeColumnWidth(width, undefined));
  });

  it('lands a dragged width on the nearest stop, and uses the default until there is one', () => {
    expect(homeColumnWidth(852, undefined)).toBe(307);
    expect(homeColumnWidth(852, 420)).toBe(426);
    expect(homeColumnWidth(852, 340)).toBe(307);
    // Saved on a wider window: the open screen still keeps 320 dp.
    expect(homeColumnWidth(700, 420)).toBe(350);
    expect(homeColumnWidth(852, 100)).toBe(307);
    expect(nearestStop([280, 352, 500], 430)).toBe(500);
  });

  it('keeps any dragged width in range where the column does not snap (Android)', () => {
    expect(homeColumnWidth(852, undefined, false)).toBe(307);
    expect(homeColumnWidth(852, 420, false)).toBe(420);
    // Saved on a wider window: the open screen still keeps 320 dp.
    expect(homeColumnWidth(700, 420, false)).toBe(380);
    expect(homeColumnWidth(852, 100, false)).toBe(240);
  });

  it('collapses Home to a rail narrower than any column it can be dragged to', () => {
    for (const width of [600, 852, 1280]) expect(RAIL_WIDTH).toBeLessThan(columnRange(width).min);
  });

  it('keeps a width for each way the phone is held', () => {
    expect(orientationOf({ width: 852, height: 883 })).toBe('portrait');
    expect(orientationOf({ width: 883, height: 852 })).toBe('landscape');
  });
});
