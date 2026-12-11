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

/** Whether something whose top edge rests at `top` in the window sits beside the status column. */
export function restsBesideColumn(top: number): boolean {
  return top < STATUS_COLUMN_HEIGHT;
}
