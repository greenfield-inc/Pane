/**
 * The approval card as a deck (D-12): the plain logic behind `ApprovalDeck`, no React Native.
 *
 * The approvals are a stack. Next: the card on top slides off to the left and the next rises from
 * under it. Previous: the earlier card drops back on top from the left while this one tucks
 * behind. A flick does the same at the finger's speed. Every time here is 0.7× the prototype's
 * (D-12, "like 30 % faster"); distances are unchanged, so it reads as the same motion.
 */

/** A critically damped spring with this `response` (seconds per radian cycle); it is visibly still after about 1.5 × `response`. */
export interface SpringConfig { stiffness: number; damping: number; mass: number }

export function criticalSpring(response: number): SpringConfig {
  const omega = (2 * Math.PI) / response;
  return { stiffness: Math.round(omega * omega), damping: Math.round(2 * omega * 10) / 10, mass: 1 };
}

/** How much faster than the prototype (0.16 s / 0.13 s springs, 130 / 90 ms fades). */
const DECK_SPEED = 0.7;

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

/** Where a card arriving from `dir` starts (1: Next, it rises from under; -1: Previous, it drops in from the left). */
export function enterPose(dir: 1 | -1, width: number, reduced: boolean): Pose {
  'worklet';
  if (reduced) return { x: 0, y: 0, s: 1, o: 0 };
  if (dir === 1) return { x: 0, y: DECK.underDrop, s: DECK.underScale, o: DECK.underOpacity };
  return { x: -DECK.travel * width, y: 0, s: 1, o: 0 };
}

/**
 * Where the card leaving goes: on Next, off to the left (all the way when flicked); on Previous,
 * tucked under, or off to the right with the finger when flicked.
 */
export function exitPose(dir: 1 | -1, width: number, flicked: boolean, reduced: boolean): Omit<Pose, 'o'> | null {
  'worklet';
  if (reduced) return null;
  if (dir === 1) return { x: flicked ? -width : -DECK.travel * width, y: 0, s: 1 };
  return flicked ? { x: width, y: 0, s: 1 } : { x: 0, y: DECK.underDrop, s: DECK.underScale };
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
 * The deck while a finger drags it sideways by `dx`. The top card follows the finger either way.
 * Left: the next card rises under it as it goes. Right: the earlier card comes in on its left
 * edge. With nothing that way the card drags stiffly. Under Reduce Motion the card still follows
 * the finger, and its neighbours stay out of sight until the step's crossfade.
 */
export interface DragPoses { front: Pose; next: Pose | null; previous: Pose | null }

export function dragPoses(dx: number, width: number, hasNext: boolean, hasPrevious: boolean, reduced = false): DragPoses {
  'worklet';
  const w = Math.max(1, width);
  if (reduced) return { front: { x: (dx < 0 ? hasNext : hasPrevious) ? dx : dx / 4, y: 0, s: 1, o: 1 }, next: null, previous: null };
  const p = Math.min(1, Math.abs(dx) / w);
  if (dx < 0 && hasNext) {
    return {
      front: { x: dx, y: 0, s: 1, o: 1 },
      next: { x: 0, y: DECK.underDrop * (1 - p), s: DECK.underScale + (1 - DECK.underScale) * p, o: DECK.underOpacity + (1 - DECK.underOpacity) * p },
      previous: null,
    };
  }
  if (dx > 0 && hasPrevious) {
    return { front: { x: dx, y: 0, s: 1, o: 1 }, next: null, previous: { x: dx - w, y: 0, s: 1, o: 1 } };
  }
  return { front: { x: dx / 4, y: 0, s: 1, o: 1 }, next: null, previous: null };
}

/** The index a step from `at` lands on, or null past either end: presses never queue, they move the deck or do nothing. */
export function stepTarget(at: number, dir: 1 | -1, count: number): number | null {
  'worklet';
  const to = at + dir;
  return at < 0 || to < 0 || to >= count ? null : to;
}

/**
 * A step from index `at` one card toward `dir`, to the slot already holding that card. Null past
 * either end, and null when that card isn't mounted yet: a press then does nothing rather than
 * slide the card on screen away with nothing to take its place.
 */
export function deckStep(at: number, dir: 1 | -1, count: number, mounted: readonly number[]): { to: number; slot: number } | null {
  'worklet';
  const to = stepTarget(at, dir, count);
  if (to === null) return null;
  for (let slot = 0; slot < mounted.length; slot += 1) if (mounted[slot] === to) return { to, slot };
  return null;
}

/**
 * Whether a Next or Previous press that reaches JavaScript should step. A finger's press already
 * stepped on its touch-down (on the UI thread), however long it rested before lifting; a screen
 * reader's, a controller's or a keyboard's press never touched down, so it steps here.
 */
export function pressStepsFromJs({ playedOnTouch }: { playedOnTouch: boolean }): boolean {
  return !playedOnTouch;
}

/**
 * Where a card out of sight waits: far off the deck, so it can't take a tap meant for the card on
 * screen. Moving it there is a transform, which the UI thread applies without a React commit.
 */
export const PARKED_X = 100_000;

/**
 * How long taps on the deck are held after a step: longer than any way a card leaves, so a tap
 * never reaches a card on its way out. A flick still works through it.
 */
export const TAP_SHIELD_MS = Math.max(DECK.fadeOut, DECK.flickFade, DECK.doneFade, DECK.reduced, DECK.clear) + 17;

/**
 * How long taps on the deck are held after a drag is let go short of a flip: longer than its
 * neighbours take to fade away (the previous card fades over twice DECK.fadeIn).
 */
export const SETTLE_SHIELD_MS = DECK.fadeIn * 2 + 17;

/**
 * Whether a pan ending without success should settle the cards back. Only a pan that started
 * moved them; a plain tap on the card also ends the pan, and must not raise the tap shield.
 */
export function settlesOnFinalize({ started, success }: { started: boolean; success: boolean }): boolean {
  'worklet';
  return started && !success;
}

/** A card that starts its arrival while another is still on its way: at least half drawn, so the deck never goes pale. */
export function arrivalOpacity(start: number, interrupted: boolean): number {
  'worklet';
  return interrupted ? Math.max(start, 0.5) : start;
}

/**
 * How many cards the deck keeps mounted: the one on screen, two either side, and one spare for a
 * card leaving that is no longer listed. Two quick presses find their cards drawn; a third waits
 * for its card to mount (deckStep).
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

/**
 * Whether a sideways drag may flip the card. Not while the keyboard is up: the person is typing a
 * reply, and a drag in the box moves its caret.
 */
export function flickAllowed({ keyboardVisible }: { keyboardVisible: boolean }): boolean {
  return !keyboardVisible;
}

/**
 * When a drag on the card is the deck's: once it has gone this far sideways before it went
 * `failY` up or down, so at least twice as sideways as vertical (Android's ViewPager rule). A
 * drag that goes up or down first is the card's scroll. The card starts following the finger
 * from there, so it never jumps.
 */
export const DRAG_LOCK = { activeX: 24, failY: 12 } as const;

/** A flick must be at least this far sideways to count, however fast. */
const FLICK_MIN_DISTANCE = 24;
/** Points a second: a drag released faster than this flips without reaching the distance. */
const FLICK_VELOCITY = 600;

/**
 * What a sideways drag on the card does when the finger lifts. `dx` is how far the card travelled
 * with the finger, `dy` how far the finger went up or down. Left flips to the next card and right
 * to the one before, once the card travelled a quarter of its width (at most 96 points) or was
 * flicked that way. Only a drag more sideways than vertical flips, and a flick only when it is
 * thrown more sideways than vertically: a scroll that drifted sideways stays. `refused`: it would
 * have flipped past the first or last card.
 */
export function flickOutcome({ dx, dy, vx, vy, width }: { dx: number; dy: number; vx: number; vy: number; width: number }, { previous, next }: { previous: boolean; next: boolean }): 'next' | 'previous' | 'refused' | 'stay' {
  'worklet';
  const distance = Math.abs(dx);
  const sideways = distance > Math.abs(dy);
  const far = sideways && distance >= Math.min(96, width / 4);
  const fast = sideways && distance >= FLICK_MIN_DISTANCE && Math.abs(vx) >= FLICK_VELOCITY && Math.abs(vx) > Math.abs(vy) && Math.sign(vx) === Math.sign(dx);
  if (!far && !fast) return 'stay';
  if (dx < 0) return next ? 'next' : 'refused';
  return previous ? 'previous' : 'refused';
}
