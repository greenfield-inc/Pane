import { createContext, use, type ReactNode } from 'react';
import { View, type ViewProps } from 'react-native';

/**
 * The width to keep clear beside the status column (`columnWidth`), from `WideFrame`. 0 outside it and
 * wherever the window's sides are padded as a whole.
 */
export const StatusColumnWidth = createContext(0);

/**
 * Whether a screen reaches the window's right edge, where the control strip goes. Home over a Pane
 * stops short of it, so its buttons stay in its bar.
 */
export const ReachesColumn = createContext(true);

/**
 * Whether the screen already keeps the whole sidebar clear (`useSidebarInset`): what is inside it has
 * nothing to step aside from.
 */
const SidebarKept = createContext(false);

/**
 * On the folded iPhone Duo, the room a screen leaves for the sidebar (the status column and the
 * controls under it), as Notes does. It goes on the screen's root view, so the content stops at the
 * sidebar while the background runs on under it. Null everywhere else.
 */
export function useSidebarInset(): { paddingRight: number } | null {
  const column = use(StatusColumnWidth);
  const reaches = use(ReachesColumn);
  return column > 0 && reaches ? { paddingRight: column } : null;
}

/** Whether the screen is on the folded iPhone Duo and reaches its status column. */
export function useFolded(): boolean {
  return useSidebarInset() !== null;
}

/** Wraps a screen whose root view keeps the sidebar (`useSidebarInset`). */
export function KeepsSidebar({ children }: { children: ReactNode }) {
  const kept = useSidebarInset() !== null;
  return <SidebarKept value={kept}>{children}</SidebarKept>;
}

/**
 * A block that stops at the sidebar by itself, in a screen whose root can't take the inset: `Screen`,
 * whose scroll view has to be the root under a native header, and the file viewer, whose pictures run
 * the full width. A plain `View` on every other window and inside `KeepsSidebar`.
 */
export function BesideColumn({ style, ...props }: ViewProps) {
  const column = use(SidebarKept) ? 0 : use(StatusColumnWidth);
  return <View {...props} style={[style, column > 0 ? { paddingRight: column } : null]} />;
}
