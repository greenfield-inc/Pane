import { flushSync } from 'react-dom';

/**
 * The sidebar docks (glass plan, D4): opening, it slides in from the window's
 * edge and the content moves over beside it; closing, both go back. It never
 * sits on top of content. The content keeps its wide width while it moves and
 * changes width once, behind the terminal's loading overlay: at the end of an
 * open, at the start of a close (useSidebarDock).
 */

/** The collapsed sidebar's rail, in px. */
export const SIDEBAR_RAIL_WIDTH = 48;
export const DOCK_IN_MS = 220;
export const DOCK_OUT_MS = 170;

/**
 * A critically damped spring (round 2's motion), sampled as CSS `linear()` so
 * the compositor runs it: 1 - (1 + wt)e^(-wt) with w = 2π / duration, scaled to
 * land on 1 at the end.
 */
export const DOCK_EASING = `linear(${springSamples(20).join(', ')})`;

export function springSamples(steps: number): number[] {
  const spring = (x: number) => 1 - (1 + 2 * Math.PI * x) * Math.exp(-2 * Math.PI * x);
  const end = spring(1);
  return Array.from({ length: steps + 1 }, (_, i) => Math.round((spring(i / steps) / end) * 1000) / 1000);
}

export type DockPhase = 'rest' | 'opening' | 'closing';

/** Where the docking parts start and end, as an x offset in px (0 is the open layout). */
export function dockTravel(phase: Exclude<DockPhase, 'rest'>, distance: number): { from: number; to: number } {
  return phase === 'opening' ? { from: -distance, to: 0 } : { from: 0, to: -distance };
}

/** The x offset a computed `transform` holds, or null when it is not a plain translation. */
export function translateXOf(transform: string): number | null {
  if (!transform || transform === 'none') return 0;
  const match = /^matrix\(([^)]+)\)$/.exec(transform);
  if (!match) return null;
  const values = match[1].split(',').map(Number);
  return values.length === 6 && values.every(Number.isFinite) ? values[4] : null;
}

export function prefersReducedMotion(): boolean {
  return globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/**
 * Applies a sidebar open or close. With Reduce Motion on, nothing slides: the
 * old and new layouts crossfade over 120 ms (index.css, `::view-transition`).
 */
export function changeSidebarDock(apply: () => void): void {
  if (!prefersReducedMotion() || !('startViewTransition' in document)) {
    apply();
    return;
  }
  document.documentElement.dataset.dockCrossfade = '';
  const transition = document.startViewTransition(() => flushSync(apply));
  const done = () => { delete document.documentElement.dataset.dockCrossfade; };
  transition.finished.then(done, done);
}
