/**
 * When the app draws Home beside the open screen: a window at least 600 dp wide and 480 dp tall,
 * whatever the device, posture or orientation. Unfolded foldables, tablets, Chromebooks and wide
 * split-screen windows qualify; a folded phone, a phone on its side and a narrow split do not.
 */
const WIDE_MIN_WIDTH = 600;
const WIDE_MIN_HEIGHT = 480;
/** Home collapsed to its rail. */
export const RAIL_WIDTH = 64;

export interface WindowSize {
  width: number;
  height: number;
}

export function isWide({ width, height }: WindowSize): boolean {
  return width >= WIDE_MIN_WIDTH && height >= WIDE_MIN_HEIGHT;
}

/** Home's column: 36% of the window, from 280 to 352 dp. */
export function columnWidth(windowWidth: number): number {
  return Math.min(352, Math.max(280, Math.round(windowWidth * 0.36)));
}

/**
 * How far Home's column can go: from 240 dp to the desktop sidebar's 500 dp, always leaving the open
 * screen 320 dp (a small phone's width). The handle stretches past these while it is dragged.
 */
export function columnRange(windowWidth: number): { min: number; max: number } {
  const min = 240;
  return { min, max: Math.max(min, Math.min(500, windowWidth - 320)) };
}

/** Two stops closer than this are one. */
const STOP_APART = 40;

/**
 * The widths Home's column rests at, narrowest first: compact (280 dp), the default, and half the
 * window, each kept in range. Dragging the handle picks one of them; the column never rests between.
 * A stop too close to the default is dropped, so a small window has one or two and a tablet three.
 */
export function columnStops(windowWidth: number): number[] {
  const { min, max } = columnRange(windowWidth);
  const clamp = (width: number) => Math.round(Math.min(max, Math.max(min, width)));
  const standard = clamp(columnWidth(windowWidth));
  return [clamp(280), standard, clamp(windowWidth / 2)]
    .filter(stop => stop === standard || Math.abs(stop - standard) >= STOP_APART)
    .filter((stop, index, stops) => stops.indexOf(stop) === index)
    .sort((a, b) => a - b);
}

/** The stop nearest `width`. */
export function nearestStop(stops: readonly number[], width: number): number {
  'worklet';
  let nearest = stops[0] ?? width;
  for (const stop of stops) if (Math.abs(stop - width) < Math.abs(nearest - width)) nearest = stop;
  return nearest;
}

/**
 * Home's column: the default until the person drags it. Where the column `snaps` (iOS), the stop nearest
 * the dragged width; elsewhere (Android) the dragged width itself, kept in range.
 */
export function homeColumnWidth(windowWidth: number, dragged: number | undefined, snaps = true): number {
  if (snaps) return nearestStop(columnStops(windowWidth), dragged ?? columnWidth(windowWidth));
  if (dragged === undefined) return columnWidth(windowWidth);
  const { min, max } = columnRange(windowWidth);
  return Math.round(Math.min(max, Math.max(min, dragged)));
}

/** Widths are kept per orientation: an unfolded phone held either way has room for different columns. */
export type Orientation = 'portrait' | 'landscape';

export function orientationOf({ width, height }: WindowSize): Orientation {
  return width > height ? 'landscape' : 'portrait';
}
