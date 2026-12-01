/**
 * Tabs that can expand to fill Pane's window (T-161), and which one the shortcut acts on.
 * Each shown expandable tab registers its root element here; the shortcut picks the one with
 * focus, else the one last clicked, else the focused split's active tab.
 */

export interface ExpandTarget {
  /** The element drawn over the window while expanded; null when not mounted. */
  root(): Element | null;
}

const targets = new Map<string, ExpandTarget>();

/** Registers a tab that can expand; returns the unregister. */
export function registerExpandTarget(id: string, target: ExpandTarget): () => void {
  targets.set(id, target);
  return () => { if (targets.get(id) === target) targets.delete(id); };
}

export function expandTargets(): ReadonlyMap<string, ExpandTarget> {
  return targets;
}

export interface ExpandRouteInput<N> {
  /** The element with keyboard focus; null when focus is on the page body. */
  active: N | null;
  /** Shown targets, innermost first. */
  shown: Array<{ id: string; root: { contains(other: N): boolean } }>;
  /** The expandable tab last clicked or focused, if any. */
  lastInteractedId: string | null;
  /** The focused split's active tab, as an expand id. */
  fallbackId: string | null;
}

/** The tab the Expand shortcut acts on, or null when none is shown. */
export function resolveExpandTarget<N>(input: ExpandRouteInput<N>): string | null {
  const { active, shown } = input;
  if (active !== null) {
    const holder = shown.find(target => target.root.contains(active));
    if (holder) return holder.id;
  }
  const isShown = (id: string | null) => id !== null && shown.some(target => target.id === id);
  if (isShown(input.lastInteractedId)) return input.lastInteractedId;
  if (isShown(input.fallbackId)) return input.fallbackId;
  return shown.length === 1 ? shown[0].id : null;
}

/** Where an expanded tab is drawn, in window pixels. */
export interface ExpandedArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The title bar stays (the window still drags and its traffic lights sit there); the rest is the tab's. */
export function expandedArea(): ExpandedArea {
  const bar = document.querySelector('[data-testid="window-title-bar"]');
  const barBottom = bar && bar.getClientRects().length > 0 ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
  const top = Math.min(barBottom, window.innerHeight);
  return { left: 0, top, width: window.innerWidth, height: window.innerHeight - top };
}

/** Above every panel, overlay and terminal layer (z-fixed), below dropdowns, dialogs and tooltips. */
export const EXPANDED_Z_INDEX = 'var(--z-expanded)';
