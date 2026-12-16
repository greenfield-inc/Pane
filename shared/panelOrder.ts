import type { PanelLayoutNode } from './types/panels';
import { boundary, type BoundarySchema } from './validation/boundaryDecoder';

/**
 * A Pane's tab order, shared by every screen that shows it: each tab's `metadata.position`. Phones
 * and the web app sort their strips by it. A desktop keeps its own order per split group in its
 * layout, so a move made elsewhere reaches it as a `panel:moved` event and it moves the tab there too.
 */
export interface TabMove {
  /** The tab that moves. */
  panelId: string;
  /** The tab it lands beside, in the same Pane. */
  anchorId: string;
  side: 'before' | 'after';
}

/** `panels:move`'s request, and with the Pane's id the payload of `panel:moved`. */
export const tabMoveSchema: BoundarySchema<TabMove> = boundary.object({
  panelId: boundary.string,
  anchorId: boundary.string,
  side: boundary.enumeration('before', 'after'),
});

export interface TabMoved extends TabMove {
  sessionId: string;
}

/** `ids` with the moved tab beside its anchor, or null when either is missing or they are the same tab. */
function placedBeside(ids: readonly string[], move: TabMove): string[] | null {
  if (move.panelId === move.anchorId || !ids.includes(move.panelId) || !ids.includes(move.anchorId)) return null;
  const rest = ids.filter(id => id !== move.panelId);
  const at = rest.indexOf(move.anchorId) + (move.side === 'after' ? 1 : 0);
  return [...rest.slice(0, at), move.panelId, ...rest.slice(at)];
}

/**
 * The new `position` of each tab whose place changes when a Pane's tabs, taken in position order
 * (listed order between equals), are numbered again from 0 with the moved tab beside its anchor.
 * Null when either tab is not in the list.
 */
export function movedPositions(tabs: ReadonlyArray<{ id: string; position: number }>, move: TabMove): Map<string, number> | null {
  const ordered = tabs.map((tab, listed) => ({ ...tab, listed })).sort((a, b) => a.position - b.position || a.listed - b.listed);
  const placed = placedBeside(ordered.map(tab => tab.id), move);
  if (!placed) return null;
  const before = new Map(ordered.map(tab => [tab.id, tab.position]));
  return new Map(placed.flatMap((id, position): Array<[string, number]> => (before.get(id) === position ? [] : [[id, position]])));
}

/**
 * A layout with the moved tab beside its anchor, when one group holds both. Tabs in different
 * groups stay where they are (a move never changes a desktop's split), and the same tree comes
 * back when nothing changes.
 */
export function moveTabBeside(root: PanelLayoutNode, move: TabMove): PanelLayoutNode {
  if (root.type === 'group') {
    const placed = placedBeside(root.panelIds, move);
    return !placed || placed.every((id, index) => id === root.panelIds[index]) ? root : { ...root, panelIds: placed };
  }
  const children = root.children.map(child => moveTabBeside(child, move));
  return children.every((child, index) => child === root.children[index]) ? root : { ...root, children };
}
