/**
 * The approval card as a deck (D-12): the plain logic behind `ApprovalDeck`, no React Native.
 *
 * The approvals are a stack. Next: the card on top slides off to the left and the next rises from
 * under it. Previous: the earlier card drops back on top from the left while this one tucks
 * behind. A flick does the same at the finger's speed. Every time here is 0.7× the prototype's
 * (D-12, "like 30 % faster"); distances are unchanged, so it reads as the same motion.
 */

/** A critically damped spring that settles in about `response` × 1.2 s (Reanimated's physics form). */
export interface SpringConfig { stiffness: number; damping: number; mass: number }

export function criticalSpring(response: number): SpringConfig {
  const omega = (2 * Math.PI) / response;
  return { stiffness: Math.round(omega * omega), damping: Math.round(2 * omega * 10) / 10, mass: 1 };
}

/** How much faster than the prototype (0.16 s / 0.13 s springs, 130 / 90 ms fades). */
export const DECK_SPEED = 0.7;

export const DECK = {
  /** The card arriving, and the card leaving. */
  enter: criticalSpring(0.16 * DECK_SPEED),
  exit: criticalSpring(0.13 * DECK_SPEED),
  /** A drag let go short of a flip, back to rest. */
  back: criticalSpring((2 * Math.PI / 30) * DECK_SPEED),
  fadeIn: Math.round(130 * DECK_SPEED),
  fadeOut: Math.round(90 * DECK_SPEED),
  /** A flicked card keeps its speed and fades on a straight line. */
  flickFade: Math.round(160 * DECK_SPEED),
  /** An answered card stays readable a little longer, so its "Sent" is seen as it goes. */
  doneFade: Math.round(170 * DECK_SPEED),
  /** A card still leaving from an earlier step clears this fast when another step lands. */
  clear: Math.round(60 * DECK_SPEED),
  /** Reduce motion: a crossfade in place. */
  reduced: Math.round(120 * DECK_SPEED),
  /** How far the top card slides off on Next, and where the earlier card drops in from on Previous, as a share of the width. */
  travel: 0.4,
  /** The card under the top one: this much smaller, this far down, this faint. */
  underScale: 0.95,
  underDrop: 10,
  underOpacity: 0.4,
} as const;

export interface Pose { x: number; y: number; s: number; o: number }
export const REST: Pose = { x: 0, y: 0, s: 1, o: 1 };
export const HIDDEN: Pose = { x: 0, y: 0, s: 1, o: 0 };

/** Where a card arriving from `dir` starts (1: Next, it rises from under; -1: Previous, it drops in from the left). */
export function enterPose(dir: 1 | -1, width: number, reduced: boolean): Pose {
  'worklet';
  if (reduced) return { x: 0, y: 0, s: 1, o: 0 };
  if (dir === 1) return { x: 0, y: DECK.underDrop, s: DECK.underScale, o: DECK.underOpacity };
  return { x: -DECK.travel * width, y: 0, s: 1, o: 0 };
}

/** Where the card leaving goes: off to the left (all the way when flicked), or tucked under. */
export function exitPose(dir: 1 | -1, width: number, flicked: boolean, reduced: boolean): Omit<Pose, 'o'> | null {
  'worklet';
  if (reduced) return null;
  if (dir === 1) return { x: flicked ? -width : -DECK.travel * width, y: 0, s: 1 };
  return { x: 0, y: DECK.underDrop, s: DECK.underScale };
}

/**
 * Which card draws on top: the earlier in the list. That is the whole stacking rule: on Next the
 * card leaving (earlier) slides off over the one rising; on Previous the card arriving (earlier)
 * drops on top; a drag left lifts the top card off the next, a drag right brings the earlier card
 * over this one. A card no longer listed (answered elsewhere) leaves on top. Set as a plain prop, so
 * a step never changes it: changing zIndex from the UI thread costs a whole-tree commit there.
 */
export function stackOrder(index: number, count: number): number {
  return index < 0 ? count + 1 : count - index;
}

/**
 * The deck while a finger drags it sideways by `dx`. Left: the top card follows the finger and
 * the next rises under it as it goes. Right: the earlier card slides in on top, following the
 * finger, while this one tucks. With nothing that way the card drags stiffly.
 */
export interface DragPoses { front: Pose; next: Pose | null; previous: Pose | null }

export function dragPoses(dx: number, width: number, hasNext: boolean, hasPrevious: boolean): DragPoses {
  'worklet';
  const w = Math.max(1, width);
  const p = Math.min(1, Math.abs(dx) / w);
  if (dx < 0 && hasNext) {
    return {
      front: { x: dx, y: 0, s: 1, o: 1 },
      next: { x: 0, y: DECK.underDrop * (1 - p), s: DECK.underScale + (1 - DECK.underScale) * p, o: DECK.underOpacity + (1 - DECK.underOpacity) * p },
      previous: null,
    };
  }
  if (dx > 0 && hasPrevious) {
    return {
      front: { x: 0, y: DECK.underDrop * p, s: 1 - (1 - DECK.underScale) * p, o: 1 - 0.6 * p },
      next: null,
      previous: { x: dx - w, y: 0, s: 1, o: 1 },
    };
  }
  return { front: { x: dx / 4, y: 0, s: 1, o: 1 }, next: null, previous: null };
}

/** The index a step from `at` lands on, or null past either end: presses never queue, they move the deck or do nothing. */
export function stepTarget(at: number, dir: 1 | -1, count: number): number | null {
  'worklet';
  const to = at + dir;
  return at < 0 || to < 0 || to >= count ? null : to;
}

/** A card that starts its arrival while another is still on its way: at least half drawn, so the deck never goes pale. */
export function arrivalOpacity(start: number, interrupted: boolean): number {
  'worklet';
  return interrupted ? Math.max(start, 0.5) : start;
}

/**
 * How many cards the deck keeps mounted: the one on screen, two either side (so a third quick
 * press still finds its card drawn), and one spare for a card leaving that is no longer listed.
 */
export const DECK_SLOTS = 6;
const REACH = 2;

/**
 * Which approval each slot holds. A slot keeps its approval while it is wanted or still on screen
 * (`busy`: drawn, mid-motion); a wanted approval takes a free slot, else the quietest one. The
 * card on screen is never moved to another slot, so nothing on screen ever remounts.
 */
export function assignSlots(slots: readonly (string | null)[], order: readonly string[], shown: string, busy: (slot: number) => boolean): readonly (string | null)[] {
  const at = order.indexOf(shown);
  const wanted = new Set<string>([shown]);
  if (at >= 0) for (let i = Math.max(0, at - REACH); i <= Math.min(order.length - 1, at + REACH); i += 1) wanted.add(order[i]);
  const next = [...slots];
  const free: number[] = [];
  next.forEach((id, slot) => {
    if (id !== null && wanted.has(id)) wanted.delete(id);
    else if (id === null || !busy(slot)) free.push(slot);
  });
  // Wanted nearest the card on screen first, so if slots run short the far ones wait.
  const missing = [...wanted].sort((a, b) => Math.abs(order.indexOf(a) - at) - Math.abs(order.indexOf(b) - at));
  for (const id of missing) {
    const slot = free.shift();
    if (slot === undefined) break;
    next[slot] = id;
  }
  return next.every((id, slot) => id === slots[slot]) ? slots : next;
}
