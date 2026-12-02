import type { ApprovalSurface } from '../../stores/approvalColumnStore';

/**
 * How the approval card moves when the column switches to another approval (prototype switch).
 * 0: today (the card cuts). 1: Glide, a short directional slide with slight depth. 2: Deck, the card
 * left tucks behind or flies off the stack. 3: Lift, a vertical crossfade with the count rolling.
 * Read from localStorage `pane.approvalMotion` ("0" to "3").
 */
export type ApprovalMotionOption = 0 | 1 | 2 | 3;

export function approvalMotionOption(): ApprovalMotionOption {
  let raw: string | null | undefined;
  try { raw = window.localStorage.getItem('pane.approvalMotion'); } catch { raw = null; }
  const value = Number(raw ?? 0);
  return value === 1 || value === 2 || value === 3 ? value : 0;
}

/** Why the card is changing: the side the next card comes from, and whether the one leaving is done. */
export interface SwitchIntent {
  to: string;
  dir: 1 | -1;
  done?: 'sent' | 'dismissed' | 'archived';
}

const intents = new Map<ApprovalSurface, SwitchIntent>();

/** Said by whatever moves the column (the pager, auto-advance, Archive) just before it does. */
export function noteSwitchIntent(surface: ApprovalSurface, intent: SwitchIntent): void {
  intents.set(surface, intent);
}

/** The intent for a switch to `to`, else the side it lies on in `order` from `from`. */
export function switchIntent(surface: ApprovalSurface, from: string, to: string, order: readonly string[]): SwitchIntent {
  const noted = intents.get(surface);
  if (noted && noted.to === to) return noted;
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  return { to, dir: a === -1 || b === -1 || b > a ? 1 : -1 };
}

/**
 * A critically damped spring's step response as a CSS `linear()` easing: no bounce, and it
 * settles (to 0.1 %) in about `response` × 1.47. Interruption is handled by starting the next
 * motion from where this one is, read off the element.
 */
/** A WAAPI easing and the duration it was sampled over, in ms. */
export interface Spring { easing: string; duration: number }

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

const ENTER = springEasing(0.14);
const EXIT = springEasing(0.12);
const REDUCED_MS = 120;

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

export const CARD_SELECTOR = '[data-testid="approval-qa"]';
const GHOST = 'data-approval-ghost';

/** Copies the card on screen in `root`, as it looks this frame (mid-flight included). */
export function snapshotCard(root: HTMLElement): CardSnapshot | null {
  const card = root.querySelector<HTMLElement>(CARD_SELECTOR);
  if (!card) return null;
  const style = getComputedStyle(card);
  // SAFETY: a deep clone of an HTMLElement is an HTMLElement.
  const clone = card.cloneNode(true) as HTMLElement;
  // A copy for the eye only: no ids, test ids, focus or clicks.
  for (const element of [clone, ...Array.from(clone.querySelectorAll<HTMLElement>('*'))]) {
    element.removeAttribute('id');
    element.removeAttribute('data-testid');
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

const DONE_WORDS = { sent: 'Sent', dismissed: 'Dismissed', archived: 'Archived' } as const;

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

/** One card's motion: travel on the spring; opacity on its own short curve, after `opacityDelay` ms. */
type Frames = { transform: [string, string]; opacity: [number, number]; opacityMs: number; opacityDelay?: number };

/** The two motions of one switch, per option: the card arriving and the one leaving. */
interface SwitchFrames { enter: Frames; exit: Frames; enterOnTop: boolean }

function framesFor(option: Exclude<ApprovalMotionOption, 0>, dir: 1 | -1, width: number): SwitchFrames {
  if (option === 1) {
    return {
      // The arriving card fades in as the leaving one is nearly gone: never two cards half-drawn on each other.
      enter: { transform: [`translateX(${28 * dir}px) scale(0.985)`, 'none'], opacity: [0, 1], opacityMs: 110, opacityDelay: 40 },
      exit: { transform: ['none', `translateX(${-28 * dir}px) scale(0.985)`], opacity: [1, 0], opacityMs: 70 },
      enterOnTop: false,
    };
  }
  if (option === 2) {
    const off = Math.round(width * 0.32);
    return dir === 1
      // Forward: the top card flies off to the left and the next rises from under it.
      ? {
        enter: { transform: ['translateY(10px) scale(0.95)', 'none'], opacity: [0.4, 1], opacityMs: 140 },
        exit: { transform: ['none', `translateX(${-off}px)`], opacity: [1, 0], opacityMs: 130 },
        enterOnTop: false,
      }
      // Back: the earlier card drops back on top from the left while this one tucks behind.
      : {
        enter: { transform: [`translateX(${-off}px)`, 'none'], opacity: [0, 1], opacityMs: 70 },
        exit: { transform: ['none', 'translateY(10px) scale(0.95)'], opacity: [1, 0], opacityMs: 140 },
        enterOnTop: true,
      };
  }
  return {
    enter: { transform: [`translateY(${12 * dir}px)`, 'none'], opacity: [0, 1], opacityMs: 130, opacityDelay: 25 },
    exit: { transform: ['none', `translateY(${-10 * dir}px)`], opacity: [1, 0], opacityMs: 70 },
    enterOnTop: false,
  };
}

/**
 * Plays one switch in `root`: the new card (already rendered) arrives and a copy of the old one
 * leaves. A switch mid-flight starts from where the old card was this frame, and any copy still
 * leaving from before fades out at once, so presses never queue.
 */
export function playSwitch(root: HTMLElement, snapshot: CardSnapshot, intent: SwitchIntent, option: Exclude<ApprovalMotionOption, 0>): void {
  const interrupted = Number(snapshot.opacity) < 0.98 || snapshot.transform !== 'none' || root.querySelector(`[${GHOST}]`) !== null;
  for (const old of Array.from(root.querySelectorAll<HTMLElement>(`[${GHOST}]`))) {
    old.getAnimations().forEach((animation) => animation.commitStyles?.());
    old.getAnimations().forEach((animation) => animation.cancel());
    const fade = old.animate([{ opacity: getComputedStyle(old).opacity }, { opacity: 0 }], { duration: 60, easing: 'ease-out', fill: 'forwards' });
    fade.onfinish = () => old.remove();
  }
  const card = root.querySelector<HTMLElement>(CARD_SELECTOR);
  const reduced = reducedMotion();
  const { enter, exit, enterOnTop } = framesFor(option, intent.dir, snapshot.width);
  const deck = option === 2;

  // The leaving copy, clipped to where the card was so it never crosses the reply box.
  const frame = document.createElement('div');
  frame.setAttribute(GHOST, '');
  frame.setAttribute('aria-hidden', 'true');
  const now = root.getBoundingClientRect();
  const left = snapshot.left + snapshot.rootLeft - now.left;
  const top = snapshot.top + snapshot.rootTop - now.top;
  frame.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${snapshot.width}px;height:${snapshot.height}px;overflow:hidden;pointer-events:none;z-index:${enterOnTop ? 1 : 3};`;
  const ghost = snapshot.clone;
  ghost.style.position = 'absolute';
  ghost.style.inset = '0';
  ghost.style.height = '100%';
  ghost.style.overflow = 'hidden';
  if (deck) {
    // A deck's cards are opaque, with an edge while they move.
    ghost.style.background = 'var(--color-bg-primary)';
    ghost.style.borderRadius = '12px';
    ghost.style.boxShadow = '0 6px 24px rgba(0,0,0,0.25)';
  }
  if (intent.done) ghost.appendChild(doneMark(intent.done));
  frame.appendChild(ghost);
  root.appendChild(frame);
  ghost.scrollTop = snapshot.scrollTop;

  const from = snapshot.transform === 'none' ? exit.transform[0] : snapshot.transform;
  const startOpacity = Number(snapshot.opacity);
  // A done card holds still a beat so its mark reads before it goes.
  const delay = intent.done && !reduced ? 90 : 0;
  if (reduced) {
    ghost.animate([{ opacity: startOpacity }, { opacity: 0 }], { duration: REDUCED_MS, easing: 'linear', fill: 'forwards' }).onfinish = () => frame.remove();
    card?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: REDUCED_MS, easing: 'linear', fill: 'backwards' });
    return;
  }
  ghost.animate([{ transform: from }, { transform: exit.transform[1] }], { duration: EXIT.duration, easing: EXIT.easing, delay, fill: 'both' });
  const leaving = ghost.animate([{ opacity: startOpacity }, { opacity: 0 }], { duration: Math.max(40, exit.opacityMs * startOpacity), easing: 'ease-out', delay, fill: 'both' });
  const remove = () => frame.remove();
  leaving.onfinish = remove;
  leaving.oncancel = remove;

  if (!card) return;
  if (enterOnTop) {
    card.style.position = 'relative';
    card.style.zIndex = '2';
    card.style.background = 'var(--color-bg-primary)';
    card.style.borderRadius = '12px';
    card.style.boxShadow = '0 6px 24px rgba(0,0,0,0.25)';
  }
  const arriving = card.animate([{ transform: enter.transform[0] }, { transform: enter.transform[1] }], { duration: ENTER.duration, easing: ENTER.easing, delay: delay / 2, fill: 'backwards' });
  // A switch that lands while the last is still arriving (quick presses): the next card starts
  // part-drawn and at once, so the column never goes pale between presses.
  const opacityFrom = interrupted ? Math.max(enter.opacity[0], 0.5) : enter.opacity[0];
  const opacityDelay = interrupted ? 0 : delay / 2 + (enter.opacityDelay ?? 0);
  card.animate([{ opacity: opacityFrom }, { opacity: enter.opacity[1] }], { duration: interrupted ? 80 : enter.opacityMs, easing: 'ease-out', delay: opacityDelay, fill: 'backwards' });
  arriving.onfinish = () => {
    card.style.zIndex = '';
    card.style.background = '';
    card.style.borderRadius = '';
    card.style.boxShadow = '';
  };
}

/** The count in the pager rolls with the switch (option 3): the old number leaves, the new one comes in. */
export function rollCount(box: HTMLElement, previous: string, dir: 1 | -1): void {
  if (reducedMotion()) return;
  box.querySelectorAll('[data-count-ghost]').forEach((old) => old.remove());
  const text = box.firstElementChild;
  if (!(text instanceof HTMLElement)) return;
  const ghost = document.createElement('span');
  ghost.setAttribute('data-count-ghost', '');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.textContent = previous;
  ghost.style.cssText = 'position:absolute;left:0;top:0;';
  box.appendChild(ghost);
  ghost.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${-70 * dir}%)`, opacity: 0 }], { duration: EXIT.duration, easing: EXIT.easing, fill: 'forwards' }).onfinish = () => ghost.remove();
  text.animate([{ transform: `translateY(${70 * dir}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: ENTER.duration, easing: ENTER.easing, fill: 'backwards' });
}
