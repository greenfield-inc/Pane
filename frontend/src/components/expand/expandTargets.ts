/**
 * Tabs that can expand to fill Pane's main content (T-161), and which one the shortcut acts on.
 * Each shown expandable tab registers its root element here; the shortcut picks the one with
 * focus, else the one last clicked, else the focused split's active tab.
 */

export interface ExpandTarget {
  /** The element drawn over the main content while expanded; null when not mounted. */
  root(): Element | null;
  /**
   * Where it sits in the layout, when that isn't its root: a browser tab's slot (its page is drawn
   * from the app-level layer). Null when the tab isn't in view.
   */
  slot?(): Element | null;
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

/**
 * A tab whose place in the layout is inert can't expand: a maximized sidebar, right panel or Session
 * sidebar covers it (K-3), and an expanded tab would be drawn over the maximized region.
 */
export function coveredByMaximize(target: ExpandTarget): boolean {
  const place = target.slot ? target.slot() : target.root();
  return place?.closest('[inert]') != null;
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

/**
 * The main content an expanded tab fills: a view's splits area (a Pane's panels, a Session's splits
 * and its approval column, Approvals, a to-do page, Autopilot). The left sidebar is outside it, and
 * so is the title bar.
 */
const EXPAND_STAGE = '[data-expand-stage]';
/**
 * A right-hand sidebar inside a stage (a Pane's details, a Session's details, a to-do's details): it
 * stays visible and usable beside an expanded tab, which stops at its edge.
 */
const EXPAND_KEEP = '[data-expand-keep]';
const MAIN = '[data-pane-part="main"]';

/**
 * The stage `from` sits in: the outermost one, so a Pane shown beside an approval expands over all
 * of Approvals, not only its own panels. Without one, Pane's main area.
 */
export function expandStage(from: Element): Element | null {
  let stage: Element | null = null;
  for (let node = from.closest(EXPAND_STAGE); node; node = node.parentElement?.closest(EXPAND_STAGE) ?? null) stage = node;
  return stage ?? from.closest(MAIN);
}

/** Sidebars kept beside a tab expanded in `stage`: its own, not those of a view nested in it. */
export function keptBeside(stage: Element): Element[] {
  return [...stage.querySelectorAll(EXPAND_KEEP)].filter((keep) => keep.parentElement?.closest(EXPAND_STAGE) === stage || (!stage.matches(EXPAND_STAGE) && !keep.parentElement?.closest(EXPAND_STAGE)));
}

/** The window below the title bar: where a tab outside any stage expands. */
function windowArea(): ExpandedArea {
  const bar = document.querySelector('[data-testid="window-title-bar"]');
  const barBottom = bar && bar.getClientRects().length > 0 ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
  const top = Math.min(barBottom, window.innerHeight);
  return { left: 0, top, width: window.innerWidth, height: window.innerHeight - top };
}

/**
 * Where the tab at `from` is drawn expanded: its stage, short of the sidebars kept on its right (or,
 * for one docked along the bottom, above it).
 */
export function expandedArea(from: Element): ExpandedArea {
  const stage = expandStage(from);
  if (!stage || stage.getClientRects().length === 0) return windowArea();
  const box = stage.getBoundingClientRect();
  let right = box.right;
  let bottom = box.bottom;
  for (const keep of keptBeside(stage)) {
    if (keep.getClientRects().length === 0) continue;
    const kept = keep.getBoundingClientRect();
    if (kept.width <= 0 || kept.height <= 0) continue;
    if (kept.right >= box.right - 1 && kept.left > box.left + 1) right = Math.min(right, kept.left);
    else if (kept.bottom >= box.bottom - 1 && kept.top > box.top + 1) bottom = Math.min(bottom, kept.top);
  }
  return { left: box.left, top: box.top, width: Math.max(0, right - box.left), height: Math.max(0, bottom - box.top) };
}

/**
 * Calls `onChange` whenever the area for `from` may have moved: the window resized, a sidebar
 * dragged, collapsed or shown, the stage's own layout changed. Returns the stop.
 */
export function watchExpandedArea(from: Element, onChange: () => void): () => void {
  const stage = expandStage(from);
  const sizes = new ResizeObserver(onChange);
  const observeAll = () => {
    sizes.disconnect();
    if (!stage) return;
    sizes.observe(stage);
    // A sidebar shown or resized inside the stage moves its edge, though the stage keeps its size.
    for (const child of stage.children) sizes.observe(child);
    for (const keep of keptBeside(stage)) sizes.observe(keep);
  };
  observeAll();
  const children = new MutationObserver(() => { observeAll(); onChange(); });
  if (stage) children.observe(stage, { childList: true });
  window.addEventListener('resize', onChange);
  return () => {
    sizes.disconnect();
    children.disconnect();
    window.removeEventListener('resize', onChange);
  };
}

/** Above every panel, overlay and terminal layer (z-fixed), below dropdowns, dialogs and tooltips. */
export const EXPANDED_Z_INDEX = 'var(--z-expanded)';
