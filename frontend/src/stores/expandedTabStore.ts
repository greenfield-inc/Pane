import { create } from 'zustand';

/**
 * The one tab expanded to fill Pane's window (T-161), or none. Expanding never changes the layout
 * underneath: the tab's own element is drawn over the window with CSS and drawn back over its place
 * when it collapses. Split sizes, the sidebar, the open approval and every scroll position stay as
 * they were, and the page is never moved in the DOM, so a <webview> keeps its page, sign-ins and
 * scroll (moving one reloads it).
 *
 * Ids: `browser:<panelId>` for a browser or HTML tab in a Pane, `approval:<surface>:<itemId>:<tab>`
 * for a page or file shown in an approval.
 */
interface ExpandedTabState {
  expandedId: string | null;
  expand(id: string): void;
  collapse(): void;
  /** Expands `id`, or collapses when `id` is the one expanded. */
  toggle(id: string): void;
}

export const useExpandedTabStore = create<ExpandedTabState>((set, get) => ({
  expandedId: null,
  expand: (id) => set({ expandedId: id }),
  collapse: () => { if (get().expandedId !== null) set({ expandedId: null }); },
  toggle: (id) => set({ expandedId: get().expandedId === id ? null : id }),
}));

export function browserExpandId(panelId: string): string {
  return `browser:${panelId}`;
}

export function approvalExpandId(surface: string, itemId: string, tab: string): string {
  return `approval:${surface}:${itemId}:${tab}`;
}

export function toggleExpandedTab(id: string): void {
  useExpandedTabStore.getState().toggle(id);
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
