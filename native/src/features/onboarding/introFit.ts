/** The intro's room, in dp from the top of the window. */
export interface IntroSpace {
  /** The window's height. The mark is centered in it, where the splash drew it. */
  height: number;
  /** The highest the mark may go: under the status bar and Skip. */
  top: number;
  /** The lowest the words may reach: above Get started. */
  bottom: number;
  mark: number;
  /** From the mark's top to the words' top. */
  wordsTop: number;
  /** The words' height, 0 until measured. */
  words: number;
}

/**
 * How far to move the mark (and the words under it) and how much to scale them about the mark's
 * center, so the words end above Get started. They stay where the splash drew them when they fit,
 * move up only as far as needed, and shrink only when even the top of the window is not enough
 * (a phone in landscape, or the largest text).
 */
export function introFit({ height, top, bottom, mark, wordsTop, words }: IntroSpace): { shift: number; scale: number } {
  if (words <= 0) return { shift: 0, scale: 1 };
  const center = height / 2;
  const above = mark / 2;
  const below = wordsTop - mark / 2 + words;
  const scale = Math.min(1, (bottom - top) / (above + below));
  // The group fits between `top` and `bottom` for any shift in this range; take the one nearest 0.
  const highest = top - center + above * scale;
  const lowest = bottom - center - below * scale;
  return { shift: Math.min(Math.max(0, highest), lowest), scale };
}
