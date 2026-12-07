import { create } from 'zustand';

/**
 * The one tab expanded to fill Pane's main content (T-161), or none: its view's splits area,
 * between the left sidebar and the right sidebars, which stay. Expanding never changes the layout
 * underneath: the tab's own element is drawn over that area with CSS and drawn back over its place
 * when it collapses. Split sizes, the sidebar, the open approval and every scroll position stay as
 * they were, and the page is never moved in the DOM, so a <webview> keeps its page, sign-ins and
 * scroll (moving one reloads it).
 *
 * Ids: `browser:<panelId>` for a browser or HTML tab in a Pane, `approval:<surface>:<itemId>:<tab>`
 * for a page or file shown in an approval, `todo:<n>:<attachment>` for a to-do's attachment and
 * `autopilot:<entry>:<tab>` for a page or file on the Autopilot stack.
 */
interface ExpandedTabState {
  expandedId: string | null;
  expand(id: string): void;
  collapse(): void;
  /** Expands `id`, or collapses when `id` is the one expanded. */
  toggle(id: string): void;
}

/** Where focus was when a tab expanded: it goes back there on collapse, when nothing else took it. */
let returnFocus: HTMLElement | null = null;

function noteFocus(): void {
  if (!globalThis.document) return;
  const active = document.activeElement;
  returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
}

/**
 * A collapse can take the focused control with it (the expanded bar's Collapse unmounts): focus
 * goes back to where it was before expanding, unless something else already has it.
 */
function restoreFocus(): void {
  const target = returnFocus;
  returnFocus = null;
  if (!target || !globalThis.document) return;
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    if (target.isConnected) target.focus({ preventScroll: true });
  });
}

export const useExpandedTabStore = create<ExpandedTabState>((set, get) => ({
  expandedId: null,
  expand: (id) => {
    if (get().expandedId === null) noteFocus();
    set({ expandedId: id });
  },
  collapse: () => {
    if (get().expandedId === null) return;
    set({ expandedId: null });
    restoreFocus();
  },
  toggle: (id) => { if (get().expandedId === id) get().collapse(); else get().expand(id); },
}));

export function browserExpandId(panelId: string): string {
  return `browser:${panelId}`;
}

export function approvalExpandId(surface: string, itemId: string, tab: string): string {
  return `approval:${surface}:${itemId}:${tab}`;
}

/** A to-do attachment's page or file, in its to-do's split. */
export function todoAttachmentExpandId(todo: number, attachmentId: string | number): string {
  return `todo:${todo}:${attachmentId}`;
}

/** A file or page tab of an Autopilot stack entry. */
export function autopilotExpandId(entryId: string, tab: number): string {
  return `autopilot:${entryId}:${tab}`;
}

/** What a tab does just before it expands, such as its page noting where it is scrolled. */
const preparers = new Map<string, Set<() => Promise<void>>>();
/** The longest an expand waits for its tab to prepare. */
const PREPARE_LIMIT_MS = 200;

/** Registers what `id` does before it expands; returns the unregister. */
export function registerExpandPreparer(id: string, prepare: () => Promise<void>): () => void {
  const forId = preparers.get(id) ?? new Set();
  forId.add(prepare);
  preparers.set(id, forId);
  return () => {
    forId.delete(prepare);
    if (forId.size === 0 && preparers.get(id) === forId) preparers.delete(id);
  };
}

/** Expands `id` once it has prepared (or a moment has passed), or collapses it when it is the one expanded. */
export async function toggleExpandedTab(id: string): Promise<void> {
  const state = useExpandedTabStore.getState();
  if (state.expandedId === id) {
    state.collapse();
    return;
  }
  const forId = [...(preparers.get(id) ?? [])];
  if (forId.length > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const prepared = Promise.all(forId.map((prepare) => prepare().catch(() => undefined)));
    await Promise.race([prepared, new Promise<void>((resolve) => { timer = setTimeout(resolve, PREPARE_LIMIT_MS); })]);
    clearTimeout(timer);
  }
  useExpandedTabStore.getState().expand(id);
}

export function collapseExpandedTab(): void {
  useExpandedTabStore.getState().collapse();
}

export function isExpandedTab(id: string): boolean {
  return useExpandedTabStore.getState().expandedId === id;
}

/** Whether `id` is the tab expanded now; re-renders when that changes. */
export function useIsExpanded(id: string): boolean {
  return useExpandedTabStore(state => state.expandedId === id);
}
