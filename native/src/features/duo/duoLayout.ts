import { hasStatusColumn, STRIP_BOTTOM, type ColumnInsets } from '../layout/statusColumn';
import type { WindowSize } from '../layout/windowRule';

/** The sidebar's width (round 4). */
export const DUO_SIDE = 296;
/** What an item opens beside (the chat or a list) narrows to this width on the left. */
export const DUO_LEFT = 404;

/**
 * Every move on this layout takes one period (round 4), on cubic-bezier(.32, .72, 0, 1): a quick start
 * and a long, soft stop, close to iOS's own sheet and sidebar springs (`duoTiming`).
 */
export const DUO_MOTION = { duration: 340, bezier: [0.32, 0.72, 0, 1] } as const;

/** Thumb buttons: 48 pt glass circles in a capsule 56 pt wide, centred in the status column's width. */
export const THUMB = 48;
export const THUMB_CAPSULE = 56;
/** Level with the folded strip's last button. */
export const THUMB_BOTTOM = STRIP_BOTTOM;
export const THUMB_SPACING = 6;
export const CAPSULE_PADDING = 4;

/**
 * How `count` thumb buttons stand in a capsule at most `maxHeight` tall: with their usual gap, closer
 * together (touching at most, as in the folded strip), or scrolling when even that is too tall.
 */
export function fitThumbs(count: number, maxHeight: number): { gap: number; scrolls: boolean } {
  const spare = maxHeight - 2 * CAPSULE_PADDING - count * THUMB;
  if (spare < 0) return { gap: THUMB_SPACING, scrolls: true };
  return { gap: count > 1 ? Math.min(THUMB_SPACING, spare / (count - 1)) : 0, scrolls: false };
}

/**
 * Whether the window is the unfolded iPhone Duo on its side: a wide window with the Duo's status
 * column (`hasStatusColumn`) that is wider than tall. Folded, upright, other phones, iPads and
 * Android keep their layouts.
 */
export function isDuoLandscape(insets: ColumnInsets, window: WindowSize, wide: boolean): boolean {
  return wide && hasStatusColumn(insets) && window.width > window.height;
}

/**
 * What the window reports and the layout it picks, in one line, for Settings' version row (a long
 * press): it lets a real Duo say why it shows the layout it does.
 */
export function describeWindow(window: WindowSize, screen: WindowSize, scale: number, insets: ColumnInsets & { bottom: number }, wide: boolean): string {
  const n = (value: number) => String(Math.round(value * 10) / 10);
  const yes = (value: boolean) => (value ? 'yes' : 'no');
  return [
    `window ${n(window.width)}×${n(window.height)} @${n(scale)}x`,
    `screen ${n(screen.width)}×${n(screen.height)}`,
    `insets t${n(insets.top)} l${n(insets.left)} r${n(insets.right)} b${n(insets.bottom)}`,
    `wide ${yes(wide)}`,
    `status column ${yes(hasStatusColumn(insets))}`,
    `Duo on its side ${yes(isDuoLandscape(insets, window, wide))}`,
  ].join(' · ');
}
