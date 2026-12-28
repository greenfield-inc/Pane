import type { ApprovalSurface } from '../../stores/approvalColumnStore';

/**
 * How the approval card moves when the column switches to another approval: Deck (D-12). The
 * approvals are a stack. Forward, the card on top slides off to the left and the next rises from
 * under it; back, the earlier card drops back on top from the left while this one tucks behind.
 * Only the card body moves: the header, pager and reply box stay still.
 */

/**
 * How the person left a card: Send (an answer or a reply), Close (with a reason or none), Dismiss, or
 * Next approval, on one that waits on its agent.
 */
export type ApprovalDone = 'sent' | 'closed' | 'dismissed' | 'next';

/** Why the card is changing: the side the next card comes from, and whether the one leaving is done. */
export interface SwitchIntent {
  to: string;
  dir: 1 | -1;
  done?: Exclude<ApprovalDone, 'next'> | 'archived';
}

const intents = new Map<ApprovalSurface, SwitchIntent>();

/** Said by whatever moves the column (the pager, auto-advance, Archive) just before it does. */
export function noteSwitchIntent(surface: ApprovalSurface, intent: SwitchIntent): void {
  intents.set(surface, intent);
}

/**
 * The intent for a switch to `to`, else the side it lies on in `order` from `from`. Reading it
 * uses it up: it was said for the next switch only, and a later switch (a list click, Undo) to the
 * same card must not inherit its "Sent".
 */
export function switchIntent(surface: ApprovalSurface, from: string, to: string, order: readonly string[]): SwitchIntent {
  const noted = intents.get(surface);
  intents.delete(surface);
  if (noted && noted.to === to) return noted;
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  return { to, dir: a === -1 || b === -1 || b > a ? 1 : -1 };
}

/** A WAAPI easing and the duration it was sampled over, in ms. */
export interface Spring { easing: string; duration: number }

/**
 * A critically damped spring's step response as a CSS `linear()` easing: no bounce, and it
 * settles (to 0.1 %) in about `response` × 1.47. Interruption is handled by starting the next
 * motion from where this one is, read off the element.
 */
export function springEasing(response: number): Spring {
  const omega = (2 * Math.PI) / response;
  // 1 - (1 + ωt)e^(-ωt) < 0.001 at ωt ≈ 9.23.
  const end = 9.23 / omega;
  const samples: string[] = [];
  const steps = 24;
  for (let i = 0; i <= steps; i += 1) {
    const t = (end * i) / steps;
    const value = i === steps ? 1 : 1 - (1 + omega * t) * Math.exp(-omega * t);
    samples.push(value.toFixed(4));
  }
  return { easing: `linear(${samples.join(', ')})`, duration: Math.round(end * 1000) };
}

/**
 * Every time in the Deck, in ms. D-12 asked for the prototype about 30 % faster: each spring's
 * response and each fade is 0.7× the prototype's (0.14 s / 0.12 s springs, 140 / 130 / 70 ms fades,
 * a 90 ms done hold, a 120 ms reduced crossfade). Distances are unchanged, so it is the same motion.
 */
export const DECK = {
  enter: springEasing(0.098),
  exit: springEasing(0.084),
  /** Forward: the card rising from under the stack, and the one sliding off it. */
  riseFade: 98,
  slideOffFade: 91,
  /** Back: the earlier card dropping on top, and the one tucking behind. */
  dropFade: 49,
  tuckFade: 98,
  /** A done card holds still this long so its mark reads before it goes. */
  doneHold: 63,
  /** An older leaving copy fades out this fast when a new switch lands. */
  clearGhost: 42,
  /** The next card's fade when a switch lands mid-flight (it starts part-drawn). */
  interruptedFade: 56,
  minFade: 28,
  reduced: 84,
  /** How far the card slides off (forward) or drops in from (back), as a share of the column's width. */
  travel: 0.32,
} as const;

function reducedMotion(): boolean {
  return 'matchMedia' in window && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** What the card looked like as it was swapped out: a copy, where it sat, and how it was moving. */
export interface CardSnapshot {
  clone: HTMLElement;
  left: number;
  top: number;
  width: number;
  height: number;
  scrollTop: number;
  transform: string;
  opacity: string;
  /** Where the column body was on screen, so the copy stays put if something above it moved. */
  rootTop: number;
  rootLeft: number;
}

const CARD_SELECTOR = '[data-testid="approval-qa"]';
const GHOST = 'data-approval-ghost';

/** Copies the card on screen in `root`, as it looks this frame (mid-flight included). */
export function snapshotCard(root: HTMLElement): CardSnapshot | null {
  const card = root.querySelector<HTMLElement>(CARD_SELECTOR);
  if (!card) return null;
  const style = getComputedStyle(card);
  // SAFETY: a deep clone of an HTMLElement is an HTMLElement.
  const clone = card.cloneNode(true) as HTMLElement;
  // A copy for the eye only: no ids, test ids, focus or clicks. Roles and tab stops go too, so
  // focus code looking for "the first option" (focusFirstQuestion) finds the real card, not this.
  for (const element of [clone, ...Array.from(clone.querySelectorAll<HTMLElement>('*'))]) {
    for (const name of ['id', 'data-testid', 'role', 'tabindex', 'name', 'for']) element.removeAttribute(name);
  }
  clone.setAttribute('inert', '');
  clone.setAttribute('aria-hidden', 'true');
  clone.style.transform = '';
  clone.style.opacity = '';
  const rootBox = root.getBoundingClientRect();
  // Its layout box, not the transformed one: the transform is carried separately.
  return {
    rootTop: rootBox.top,
    rootLeft: rootBox.left,
    clone,
    ...offsetWithin(card, root),
    width: card.offsetWidth,
    height: card.offsetHeight,
    scrollTop: card.scrollTop,
    transform: style.transform === 'none' ? 'none' : style.transform,
    opacity: style.opacity,
  };
}

/** Its layout position in `root` (which must be positioned), ignoring any transform on it. */
interface Offset { left: number; top: number }

function offsetWithin(element: HTMLElement, root: HTMLElement): Offset {
  let left = 0;
  let top = 0;
  let node: HTMLElement | null = element;
  while (node && node !== root) {
    left += node.offsetLeft;
    top += node.offsetTop;
    // SAFETY: an HTMLElement's offsetParent is an HTMLElement (or null).
    node = node.offsetParent as HTMLElement | null;
  }
  return { left, top };
}

const DONE_WORDS = { sent: 'Sent', closed: 'Closed', dismissed: 'Dismissed', archived: 'Archived' } as const;

/** The leaving card, done: a green edge and a pill saying what happened to it. */
function doneMark(done: NonNullable<SwitchIntent['done']>): HTMLElement {
  const mark = document.createElement('div');
  mark.style.cssText = 'position:absolute;inset:0;pointer-events:none;border-radius:inherit;';
  mark.style.boxShadow = done === 'sent' ? 'inset 0 0 0 2px var(--color-status-success)' : 'inset 0 0 0 2px var(--color-border-hover)';
  const pill = document.createElement('div');
  pill.textContent = `✓ ${DONE_WORDS[done]}`;
  pill.style.cssText = 'position:absolute;top:14px;right:16px;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600;';
  pill.style.background = done === 'sent' ? 'var(--color-status-success)' : 'var(--color-surface-tertiary)';
  pill.style.color = done === 'sent' ? 'var(--color-text-on-interactive, #fff)' : 'var(--color-text-secondary)';
  mark.appendChild(pill);
  return mark;
}

/** One card's motion in a switch: travel on the spring, opacity on its own short curve. */
interface CardMotion {
  transform: [string, string];
  travelMs: number;
  travelDelay: number;
  opacity: [number, number];
  opacityMs: number;
  opacityDelay: number;
}

/** Everything one switch plays: the card arriving, the copy leaving, and which is drawn on top. */
export interface SwitchPlan { enter: CardMotion; exit: CardMotion; enterOnTop: boolean; reduced: boolean }

/** What a switch starts from: the card leaving as it is this frame, and whether a copy is still leaving from before. */
export interface SwitchStart {
  dir: 1 | -1;
  width: number;
  /** The leaving card's transform and opacity this frame ('none' and 1 at rest). */
  transform: string;
  opacity: number;
  ghostOnScreen: boolean;
  done?: SwitchIntent['done'];
  reduced: boolean;
}

/**
 * The Deck for one switch. Forward, the top card slides off to the left and the next rises from
 * under it; back, the earlier card drops back on top from the left while this one tucks behind.
 * A switch that lands mid-flight starts the leaving card from where it is and the next card
 * part-drawn at once: presses retarget, never queue.
 */
export function planSwitch(start: SwitchStart): SwitchPlan {
  const { dir, width, transform, opacity, ghostOnScreen, done, reduced } = start;
  if (reduced) {
    const fade = (from: number, to: number): CardMotion => ({ transform: ['none', 'none'], travelMs: 0, travelDelay: 0, opacity: [from, to], opacityMs: DECK.reduced, opacityDelay: 0 });
    return { enter: fade(0, 1), exit: fade(opacity, 0), enterOnTop: false, reduced: true };
  }
  const off = Math.round(width * DECK.travel);
  const forward = dir === 1;
  const interrupted = opacity < 0.98 || transform !== 'none' || ghostOnScreen;
  const hold = done ? DECK.doneHold : 0;
  const exitTo = forward ? `translateX(${-off}px)` : 'translateY(10px) scale(0.95)';
  const enterFrom = forward ? 'translateY(10px) scale(0.95)' : `translateX(${-off}px)`;
  const enterOpacity = forward ? 0.4 : 0;
  return {
    exit: {
      transform: [transform, exitTo], travelMs: DECK.exit.duration, travelDelay: hold,
      opacity: [opacity, 0], opacityMs: Math.max(DECK.minFade, (forward ? DECK.slideOffFade : DECK.tuckFade) * opacity), opacityDelay: hold,
    },
    enter: {
      transform: [enterFrom, 'none'], travelMs: DECK.enter.duration, travelDelay: hold / 2,
      // Mid-flight the next card starts at least half drawn, so the column never goes pale between presses.
      opacity: [interrupted ? Math.max(enterOpacity, 0.5) : enterOpacity, 1],
      opacityMs: interrupted ? DECK.interruptedFade : forward ? DECK.riseFade : DECK.dropFade,
      opacityDelay: interrupted ? 0 : hold / 2,
    },
    enterOnTop: !forward,
    reduced: false,
  };
}

/** A card on the move has an edge, so the stack reads; at rest it is the column again. */
function liftCard(element: HTMLElement): void {
  element.style.background = 'var(--color-bg-primary)';
  element.style.borderRadius = '12px';
  element.style.boxShadow = '0 6px 24px rgba(0,0,0,0.25)';
}

/** Plays one card's motion; returns whichever of its two animations ends last. */
function play(element: HTMLElement, motion: CardMotion, spring: Spring, fill: FillMode): Animation {
  const fade = element.animate([{ opacity: motion.opacity[0] }, { opacity: motion.opacity[1] }], { duration: motion.opacityMs, easing: motion.travelMs > 0 ? 'ease-out' : 'linear', delay: motion.opacityDelay, fill });
  if (motion.travelMs === 0) return fade;
  const travel = element.animate([{ transform: motion.transform[0] }, { transform: motion.transform[1] }], { duration: motion.travelMs, easing: spring.easing, delay: motion.travelDelay, fill });
  return motion.travelDelay + motion.travelMs >= motion.opacityDelay + motion.opacityMs ? travel : fade;
}

/**
 * Plays one switch in `root`: the new card (already rendered) arrives and a copy of the old one
 * leaves. Any copy still leaving from before fades out at once.
 */
export function playSwitch(root: HTMLElement, snapshot: CardSnapshot, intent: SwitchIntent): void {
  const ghosts = Array.from(root.querySelectorAll<HTMLElement>(`[${GHOST}]`));
  const plan = planSwitch({
    dir: intent.dir, width: snapshot.width, transform: snapshot.transform, opacity: Number(snapshot.opacity),
    ghostOnScreen: ghosts.length > 0, done: intent.done, reduced: reducedMotion(),
  });
  for (const old of ghosts) {
    old.getAnimations().forEach((animation) => animation.commitStyles?.());
    old.getAnimations().forEach((animation) => animation.cancel());
    const fade = old.animate([{ opacity: getComputedStyle(old).opacity }, { opacity: 0 }], { duration: DECK.clearGhost, easing: 'ease-out', fill: 'forwards' });
    fade.onfinish = () => old.remove();
  }
  const card = root.querySelector<HTMLElement>(CARD_SELECTOR);

  // The leaving copy, clipped to where the card was so it never crosses the reply box.
  const frame = document.createElement('div');
  frame.setAttribute(GHOST, '');
  frame.setAttribute('aria-hidden', 'true');
  const now = root.getBoundingClientRect();
  const left = snapshot.left + snapshot.rootLeft - now.left;
  const top = snapshot.top + snapshot.rootTop - now.top;
  frame.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${snapshot.width}px;height:${snapshot.height}px;overflow:hidden;pointer-events:none;z-index:${plan.enterOnTop ? 1 : 3};`;
  const ghost = snapshot.clone;
  ghost.style.position = 'absolute';
  ghost.style.inset = '0';
  ghost.style.height = '100%';
  ghost.style.overflow = 'hidden';
  if (!plan.reduced) liftCard(ghost);
  if (intent.done && !plan.reduced) ghost.appendChild(doneMark(intent.done));
  frame.appendChild(ghost);
  root.appendChild(frame);
  ghost.scrollTop = snapshot.scrollTop;

  const leaving = play(ghost, plan.exit, DECK.exit, 'both');
  const remove = () => frame.remove();
  leaving.onfinish = remove;
  leaving.oncancel = remove;

  if (!card) return;
  if (plan.enterOnTop) {
    card.style.position = 'relative';
    card.style.zIndex = '2';
    liftCard(card);
  }
  const arriving = play(card, plan.enter, DECK.enter, 'backwards');
  const settle = () => {
    card.style.position = '';
    card.style.zIndex = '';
    card.style.background = '';
    card.style.borderRadius = '';
    card.style.boxShadow = '';
  };
  arriving.onfinish = settle;
  arriving.oncancel = settle;
}
