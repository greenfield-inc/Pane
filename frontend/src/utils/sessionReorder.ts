/** Where dragged Sessions land: just before or just after the Session under the pointer. */
export interface SessionDropTarget {
  targetId: string;
  edge: 'before' | 'after';
}

/** The list's order after moving `id` one place (`step` -1 up, 1 down), or null at either end. */
export function stepOrder(ids: readonly string[], id: string, step: -1 | 1): string[] | null {
  const from = ids.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** The Sessions from `anchor` to `id` in list order, both included; just `id` when the anchor is not in the list. */
export function rangeSelection(ids: readonly string[], anchor: string | null, id: string): string[] {
  const from = anchor === null ? -1 : ids.indexOf(anchor);
  const to = ids.indexOf(id);
  if (to < 0) return [];
  if (from < 0) return [id];
  return ids.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** The selection with `id` added, or taken out when it was in it. */
export function toggleSelection(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id];
}

/** The list's order after dropping the `movedIds` together at `drop`, keeping their list order, or null when nothing would move. */
export function dropOrder(ids: readonly string[], movedIds: readonly string[], drop: SessionDropTarget): string[] | null {
  const moved = ids.filter(id => movedIds.includes(id));
  if (moved.length === 0 || moved.includes(drop.targetId) || !ids.includes(drop.targetId)) return null;
  const rest = ids.filter(id => !moved.includes(id));
  const at = rest.indexOf(drop.targetId) + (drop.edge === 'after' ? 1 : 0);
  const order = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
  return order.every((id, index) => id === ids[index]) ? null : order;
}

/** Rows picked with Shift- or ⌘-click in one list, to drag together. `anchor` is the last row clicked. */
export interface RowSelection<List extends string = string> {
  list: List;
  ids: string[];
  anchor: string | null;
}

/**
 * The selection after a click on `id` in `list`, whose rows are `ids`: Shift selects from the anchor,
 * toggle (⌘, or Ctrl off a Mac) adds or takes out one, and a plain click clears it and becomes the anchor.
 */
export function clickSelection<List extends string>(current: RowSelection<List>, list: List, ids: readonly string[], id: string, keys: { shift: boolean; toggle: boolean }): RowSelection<List> {
  const same = current.list === list;
  if (keys.shift) {
    const anchor = same ? current.anchor ?? id : id;
    return { list, ids: rangeSelection(ids, anchor, id), anchor };
  }
  if (keys.toggle) return { list, ids: toggleSelection(same ? current.ids : [], id), anchor: id };
  return { list, ids: [], anchor: id };
}
