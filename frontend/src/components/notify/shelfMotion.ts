/**
 * The shelf's one motion: a critically damped spring fitted to the reference clip (Paul Bakaus's
 * "Impeccable Loop"). It never overshoots, is about 95% there by 150 ms and settles softly. Every
 * morph on the shelf uses it, so everything on the shelf shares one period.
 */
export interface Spring {
  duration: number;
  easing: string;
}

/** A critically damped spring with natural frequency `omega` (rad/s), as a CSS linear() easing. */
export function spring(omega: number): Spring {
  // Seconds until it is within 0.1% of rest.
  const settle = 9.23 / omega;
  const points = Array.from({ length: 41 }, (_, index) => {
    const t = (index / 40) * settle;
    return (1 - (1 + omega * t) * Math.exp(-omega * t)).toFixed(4);
  });
  points[40] = '1';
  return { duration: Math.round(settle * 1000), easing: `linear(${points.join(', ')})` };
}

/** Grow, slide, peek. */
export const OPEN = spring(30);
/** The card folding down to its Sent pill: a little softer. */
export const COLLAPSE = spring(26);
/** Shelf slots move one after another, this far apart. */
export const SLOT_STAGGER_MS = 16;
/** After Send, the emptied card holds its Sent line at full size this long, then folds onto it. */
export const FOLD_DELAY_MS = 330;
/** From the pick until the folded card goes back into its slot. */
export const SENT_HOLD_MS = 1_100;
/** From the folded card leaving to the next card starting to grow. */
export const NEXT_CARD_MS = 360;
/** Nothing happening for this long: the shelf sinks to its strip (D-48). */
export const IDLE_MS = 5_000;
/** The pointer rests on the strip this long before it expands, so passing to the Dock doesn't. */
export const EXPAND_DWELL_MS = 150;
/** The idle shrink: slot by slot into the screen edge. */
export const TUCK = { duration: 560, easing: 'cubic-bezier(.45,0,.2,1)', stagger: 24 } as const;
/** All clear holds this long before it fades. */
export const ALL_CLEAR_HOLD_MS = 3_000;
/** Reduced motion: every morph is a short crossfade. */
export const CROSSFADE_MS = 120;

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
