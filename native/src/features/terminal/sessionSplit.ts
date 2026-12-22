import type { PanelLayoutNode, PanelOpenPlacement, SessionPanelLayout } from '@shared/types/panels';

import type { TabView } from './panels';

/**
 * Two tabs side by side in a wide Pane or Session: `left` is the route's tab, `right` the one
 * beside it, and `focus` the side the tab strip picks into. The phone keeps its own; it reads
 * the desktop's but never writes it.
 */
export interface SplitState {
  left: string | null;
  right: string | null;
  focus: 'left' | 'right';
}

/** Each column's narrowest width, in dp. A split shows only when two fit. */
const MIN_COLUMN_WIDTH = 320;

export function splitFits(contentWidth: number): boolean {
  return contentWidth >= MIN_COLUMN_WIDTH * 2;
}

/**
 * The desktop's side-by-side split as two tabs this phone draws: the left and right halves of a
 * row split, each showing its focused group's tab (else its first group's). Null when the desktop
 * shows one group, stacks them, or a half's tab isn't one the phone draws.
 */
export function splitFromLayout(layout: SessionPanelLayout | null | undefined, shown: ReadonlySet<string>): SplitState | null {
  const root = layout?.root;
  if (!root || root.type !== 'split' || root.direction !== 'row' || root.children.length < 2) return null;
  const halves = [root.children[0], root.children[root.children.length - 1]];
  const [leftGroups, rightGroups] = halves.map(groupsIn);
  const tabOf = (groups: GroupLike[]) => (groups.find(group => group.id === layout.focusedGroupId) ?? groups[0])?.activePanelId ?? null;
  const left = tabOf(leftGroups);
  const right = tabOf(rightGroups);
  if (!left || !right || left === right || !shown.has(left) || !shown.has(right)) return null;
  return { left, right, focus: rightGroups.some(group => group.id === layout.focusedGroupId) ? 'right' : 'left' };
}

type GroupLike = Extract<PanelLayoutNode, { type: 'group' }>;

function groupsIn(node: PanelLayoutNode): GroupLike[] {
  return node.type === 'group' ? [node] : node.children.flatMap(groupsIn);
}

/** The tab the screen shows when only one fits: the focused side's. */
export function focusedTab(state: SplitState): string | null {
  return state.focus === 'right' && state.right ? state.right : state.left;
}

export type Column = 'left' | 'right';

/**
 * The column a tab opens in where Home is docked, as on the desktop: agents and terminals on the
 * left, and pages, files, Explorer, Diff and every other tab beside them on the right.
 */
export function homeColumn(view: TabView): Column {
  return view === 'chat' || view === 'terminal' ? 'left' : 'right';
}

/**
 * The tab that keeps the left column while a screen's own tab (an approval) shows on the right,
 * where Home is docked: the Session's chat, else the Pane's first chat or terminal. Null when the
 * Pane has neither, and the screen's own tab then shows alone.
 */
export function besideOwnTab(tabs: ReadonlyArray<{ id: string; view: TabView }>, chatId?: string): string | null {
  const left = tabs.filter(tab => homeColumn(tab.view) === 'left');
  return (left.find(tab => tab.id === chatId) ?? left[0])?.id ?? null;
}

/**
 * Showing a tab. One already in a column focuses that column, wherever the person put it. Another
 * replaces the tab in `column` (its `homeColumn` where Home is docked) and takes focus; with no
 * column, on a phone, it replaces the focused column's tab. With no left tab (an approval showing
 * its own card, which draws no right column) every tab opens on the left.
 */
export function selectTab(state: SplitState, id: string, column?: Column): SplitState {
  if (id === state.left) return { ...state, focus: 'left' };
  if (id === state.right) return { ...state, focus: 'right' };
  const side = state.left === null ? 'left' : column ?? (state.focus === 'right' && state.right ? 'right' : 'left');
  return side === 'right' ? { ...state, right: id, focus: 'right' } : { ...state, left: id, focus: 'left' };
}

/**
 * On the Duo a row or the rail picks the left side's tab. The tab already on the right swaps over,
 * and the left one takes its place there.
 */
export function pickLeft(state: SplitState, id: string): SplitState {
  if (id === state.right && state.left) return { left: id, right: state.left, focus: 'left' };
  return selectTab(state, id, 'left');
}

/** A column draws its tab, or stays mounted out of sight: its box's recording carries on until it shows again. */
export type ColumnPart = 'shown' | 'hidden';

/**
 * What each column of a screen draws: both in a split, else the side on screen (`shownSide`). The
 * other is hidden rather than removed, since a column owns its box's dictation. No right tab, no right column.
 */
export function splitColumns({ right, twoColumns, shownSide }: { right: boolean; twoColumns: boolean; shownSide: Column }): { left: ColumnPart; right: ColumnPart | null } {
  const part = (side: Column): ColumnPart => (twoColumns || shownSide === side ? 'shown' : 'hidden');
  return { left: part('left'), right: right ? part('right') : null };
}

/** Opens a tab in the right column; focus stays where it is. The left tab opened beside itself swaps places with the right one. */
export function openBeside(state: SplitState, id: string): SplitState {
  if (id === state.right) return state;
  if (id === state.left) return state.right ? { left: state.right, right: id, focus: state.focus === 'left' ? 'right' : 'left' } : state;
  return { ...state, right: id };
}

/**
 * The host or an agent brought a tab forward. Where Home is docked (`column` is the tab's), a split
 * open goes beside the left tab, which keeps its draft and keyboard, and any other goes to its
 * column; on a phone the tab shows as before.
 */
export function followOpen(state: SplitState, id: string, placement: PanelOpenPlacement | undefined, column: Column | undefined): SplitState {
  return column && placement === 'split' ? openBeside(state, id) : selectTab(state, id, column);
}

export function closeBeside(state: SplitState): SplitState {
  return { ...state, right: null, focus: 'left' };
}

/** What a screen with two tabs draws, and whether it offers the side panel's full-screen button. */
export interface SidePanelView {
  /** Both columns show. */
  split: boolean;
  /** The full-screen button shows: there is a side panel here to expand or shrink. */
  offered: boolean;
  /** The button reads as pressed, and Back shrinks the panel. */
  expanded: boolean;
}

/**
 * The side panel's full screen. It is offered only where two columns would show (`fits`, and a
 * second tab to put beside the first); expanded, the screen draws one column, as it does folded.
 * Where no split fits, the person's choice is kept but changes nothing and shows no button.
 */
export function sidePanelView({ fits, beside, expanded }: { fits: boolean; beside: boolean; expanded: boolean }): SidePanelView {
  const offered = fits && beside;
  return { split: offered && !expanded, offered, expanded: offered && expanded };
}

/** Expanding shows the right tab: the one column an expanded screen draws is the focused side's. */
export function expandSide(state: SplitState): SplitState {
  return state.right && state.focus !== 'right' ? { ...state, focus: 'right' } : state;
}

/**
 * The split an expanded screen shows. Expanded draws the focused side alone, and a split the phone
 * didn't pick itself (the desktop's, mirrored on opening a Pane, or a tab an agent opened beside the
 * left one) arrives focused left, which would hide the side panel: so the right tab takes focus.
 * `picked` is the side of a tab the person picked in the strip, or a link or alert named, since the
 * panel was expanded: the left one stays in view, also when the desktop's split changes under it.
 * In split view the state is shown as it is.
 */
export function sidePanelFocus(state: SplitState, expanded: boolean, picked: Column | null): SplitState {
  if (!expanded) return state;
  if (picked === 'left') return state.focus === 'left' ? state : { ...state, focus: 'left' };
  return expandSide(state);
}
