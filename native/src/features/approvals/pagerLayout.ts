/**
 * The narrowest bar that fits "Previous", the count and "Next" side by side at the default text
 * size: two 132 dp buttons, the count's 100 dp, their gaps and the bar's padding, with a little air.
 */
const LABELS_MIN_WIDTH = 420;

/**
 * Whether the approval pager spells out Previous and Next, or shows their arrows alone. A phone
 * always gets the arrows (folded, on its side, small or large). A wide window gets the words only
 * while the bar has room for them at the current text size, so a label is never squeezed into
 * wrapping: beside a wide Home column the open screen can be as narrow as a small phone.
 */
export function pagerShowsLabels({ wide, barWidth, textScale }: {
  /** The window rule's answer: Home sits in a column beside the open screen. */
  wide: boolean;
  /** The bar's laid-out width in dp, or null before its first layout. */
  barWidth: number | null;
  /** The app's UI scale times the system's font scale. */
  textScale: number;
}): boolean {
  if (!wide) return false;
  return barWidth === null || barWidth >= LABELS_MIN_WIDTH * Math.max(1, textScale);
}
