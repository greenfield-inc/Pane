/** The window's safe-area insets that say whether it has a status column. */
export interface ColumnInsets {
  top: number;
  left: number;
  right: number;
}

/**
 * How far down the window the iPhone Duo's status column reaches, in points. iOS reports the column
 * only as a right inset as tall as the window: it gives no height (the status bar's frame reads 2pt,
 * `expo-constants` reads 0). Measured on the iPhone Duo simulator's cover display (iOS 27.1, 466 x 678pt):
 * the column's pill runs from y = 20 to y = 156, its last mark (the dots under the Wi-Fi ring) ends at
 * y = 150, and 8pt is left under it.
 */
export const STATUS_COLUMN_HEIGHT = 164;

/**
 * Whether the window has a status column: the iPhone Duo draws its clock and signal down the top
 * right and reports them as a right inset with no top inset. A phone on its side has no top inset
 * either, but keeps a left inset as wide as the right one.
 */
export function hasStatusColumn(insets: ColumnInsets): boolean {
  return insets.top === 0 && insets.left === 0 && insets.right > 0;
}

/**
 * The width the app keeps clear beside the status column, or 0 where it pads the window's sides as a
 * whole. On the folded Duo the right inset is the column alone, so screens run the full width and
 * only what rests beside the column keeps clear of it (`BesideColumn`). A wide window (unfolded, a
 * tablet) and a phone on its side keep their side padding.
 */
export function columnWidth(insets: ColumnInsets, wide: boolean): number {
  return hasStatusColumn(insets) && !wide ? insets.right : 0;
}

/**
 * How far down the column reaches while the pill at its top shows a Live Activity: the clock and the
 * Wi-Fi ring move down under the pill. Measured on an iPhone Duo's cover display (iOS 27.3): the pill
 * ends at y = 147 and the ring's dots at y = 235. Nothing tells the app which state the column is in,
 * so what must never be covered is placed for this one.
 */
export const STATUS_COLUMN_TALL = 240;

/**
 * The control strip: on the Duo iOS stacks a screen's toolbar and navigation controls under the
 * status column, Back first, and the app's own bars do the same (`ControlStrip`). A button is the
 * size of the native Back button (a 48pt circle, its centre 48pt from the window's right edge, on the
 * column's axis) and the strip starts under the tall column, so a Live Activity never covers it;
 * without one there is a gap between the Wi-Fi ring and the first button.
 */
export const STRIP_BUTTON = 48;
export const STRIP_TOP = STATUS_COLUMN_TALL + 6;
export const STRIP_GAP = 8;
/** From the window's right edge to the strip's buttons. */
export const STRIP_TRAILING = 24;

/** How far down the window the status column and `controls` strip buttons under it reach, in points. */
export function stripBottom(controls: number): number {
  if (controls <= 0) return STATUS_COLUMN_TALL;
  return STRIP_TOP + controls * STRIP_BUTTON + (controls - 1) * STRIP_GAP + STRIP_GAP;
}

/**
 * Whether something whose top edge rests at `top` in the window sits beside the status column or the
 * strip's first control: every screen has one there (Back, or Home's Settings).
 */
export function restsBesideColumn(top: number): boolean {
  return top < stripBottom(1);
}
