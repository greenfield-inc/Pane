import { hasStatusColumn, type ColumnInsets } from '../layout/statusColumn';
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
export const THUMB_BOTTOM = 24;

/**
 * Whether the window is the unfolded iPhone Duo on its side: a wide window with the Duo's status
 * column (`hasStatusColumn`) that is wider than tall. Folded, upright, other phones, iPads and
 * Android keep their layouts.
 */
export function isDuoLandscape(insets: ColumnInsets, window: WindowSize, wide: boolean): boolean {
  return wide && hasStatusColumn(insets) && window.width > window.height;
}
