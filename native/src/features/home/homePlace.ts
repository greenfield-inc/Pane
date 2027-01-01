/** A row that was in view: where it was in the list, and its top measured from the list's top edge. */
interface SeenRow {
  key: string;
  index: number;
  top: number;
}

/**
 * Where one of Home's lists was. The rows in view are kept, not only an offset: opening a Session on
 * another machine mounts Home again, at first from what that machine's neighbours last sent, so
 * rows can be missing, arrive late or have moved.
 */
export interface HomePlace {
  rows: readonly SeenRow[];
}

/** The place to save for a list scrolled to `offset`; undefined at the top, where a list starts anyway. */
export function placeAt(keys: readonly string[], offset: number, height: number, positionOf: (index: number) => number | undefined): HomePlace | undefined {
  if (offset <= 0) return undefined;
  const rows: SeenRow[] = [];
  for (const [index, key] of keys.entries()) {
    const position = positionOf(index);
    if (position === undefined || position >= offset + height) break;
    const next = positionOf(index + 1);
    if (next === undefined || next > offset) rows.push({ key, index, top: position - offset });
  }
  return rows.length > 0 ? { rows } : undefined;
}

/**
 * The row to hold, and where its top goes, so the list shows what it showed. Rows move by
 * themselves (the Session just written to goes to the top), so it holds the one that moved as far
 * as the middle one of those that were in view. Undefined while none of them is in the list.
 */
export function rowToHold(place: HomePlace | undefined, keys: readonly string[]): { index: number; viewOffset: number } | undefined {
  if (!place) return undefined;
  const indexes = new Map(keys.map((key, index) => [key, index]));
  const found = place.rows.flatMap(row => {
    const index = indexes.get(row.key);
    return index === undefined ? [] : [{ index, viewOffset: row.top, moved: index - row.index }];
  }).sort((a, b) => a.moved - b.moved);
  const held = found[Math.floor((found.length - 1) / 2)];
  return held && { index: held.index, viewOffset: held.viewOffset };
}

/** Scroll positions this close are the same one. */
const SAME = 2;

/** Whether a list scrolled to `offset` is where holding `place` puts it: at its end when it is too short to go that far, at its top while none of the rows is listed. */
export function showsPlace(place: HomePlace | undefined, keys: readonly string[], offset: number, list: { contentLength: number; scrollLength: number; positionAtIndex(index: number): number | undefined }): boolean {
  if (!place) return false;
  const row = rowToHold(place, keys);
  const target = row ? (list.positionAtIndex(row.index) ?? 0) - row.viewOffset : 0;
  const end = Math.max(0, list.contentLength - list.scrollLength);
  return Math.abs(offset - target) <= SAME || (target > end && Math.abs(offset - end) <= SAME);
}

/**
 * The rows that didn't move by themselves when the list went from `before` to `after`. The rest
 * changed order with them: the Session just written to goes to the top. The most rows that kept
 * their order are the ones that stayed.
 */
export function rowsThatStayed(before: readonly string[], after: readonly string[]): ReadonlySet<string> {
  const indexes = new Map(after.map((key, index) => [key, index]));
  const left = before.flatMap(key => {
    const now = indexes.get(key);
    return now === undefined ? [] : [{ key, now }];
  });
  // The longest run in order that ends at each row. Of two that only changed places, the one that rose moved.
  const runs: { length: number; from: number }[] = [];
  let last = -1;
  for (const [at, row] of left.entries()) {
    let from = -1;
    for (let above = 0; above < at; above++) {
      if (left[above].now < row.now && runs[above].length > (runs[from]?.length ?? 0)) from = above;
    }
    runs.push({ length: (runs[from]?.length ?? 0) + 1, from });
    if (runs[at].length > (runs[last]?.length ?? 0)) last = at;
  }
  const stayed = new Set<string>();
  for (let at = last; at >= 0; at = runs[at].from) stayed.add(left[at].key);
  return stayed;
}
