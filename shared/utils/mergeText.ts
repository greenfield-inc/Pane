/**
 * Three-way text merge for documents a person and an agent change at once. Saving (main) merges what
 * is on disk with what was typed, and the open editor (renderer) merges what came back with what was
 * typed since. Text is LF only; line endings are the saver's business.
 */

export interface MergeResult {
  text: string;
  /** Places both sides changed differently, resolved to the preferred side. */
  conflicts: number;
}

export interface TextEdit { start: number; end: number; text: string }

export interface MergeOptions {
  /** The side that wins where both changed the same words. */
  prefer?: 'mine' | 'theirs';
  /** Keep both when each side only added lines in one place (default), or count that as a conflict. */
  union?: boolean;
}

/** `a[a0, a1)` became `b[b0, b1)`. */
export interface Hunk { a0: number; a1: number; b0: number; b1: number }

/** Past this many differences, the differing middle counts as one change: still correct, only coarser. */
const MAX_DIFFERENCES = 1000;
/** Changes to one line merge only with at least this many unchanged words and marks between them. */
const WORD_GAP = 4;

export const splitLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
const splitWords = (text: string): string[] => text.match(/[\p{L}\p{N}_]+|[^\p{L}\p{N}_]/gu) ?? [];

/** Myers' shortest edit script, as the hunks that turn `a` into `b`. */
export function diffTokens(a: readonly string[], b: readonly string[]): Hunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  if (start === endA && start === endB) return [];
  const whole = [{ a0: start, a1: endA, b0: start, b1: endB }];
  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0) return whole;

  const limit = Math.min(n + m, MAX_DIFFERENCES);
  const furthest = new Int32Array(2 * limit + 3);
  const center = limit + 1;
  const trace: Int32Array[] = [];
  for (let d = 0; d <= limit; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && furthest[center + k - 1] < furthest[center + k + 1])
        ? furthest[center + k + 1] : furthest[center + k - 1] + 1;
      while (x < n && x - k < m && a[start + x] === b[start + x - k]) x += 1;
      furthest[center + k] = x;
      if (x >= n && x - k >= m) return backtrack(trace, d, n, m, start);
    }
    trace.push(furthest.slice(center - d - 1, center + d + 2));
  }
  return whole;
}

function backtrack(trace: readonly Int32Array[], steps: number, n: number, m: number, offset: number): Hunk[] {
  const hunks: Hunk[] = [];
  let x = n;
  let y = m;
  for (let d = steps; d > 0; d -= 1) {
    // trace[d - 1] holds diagonals -d..d after d - 1 steps; `at(k)` is how far diagonal k reached.
    const at = (k: number) => trace[d - 1][k + d];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const fromX = down ? at(k + 1) : at(k - 1);
    const fromY = fromX - (down ? k + 1 : k - 1);
    const edit = { a0: offset + fromX, a1: offset + fromX + (down ? 0 : 1), b0: offset + fromY, b1: offset + fromY + (down ? 1 : 0) };
    const next = hunks[0];
    if (next && next.a0 === edit.a1 && next.b0 === edit.b1) hunks[0] = { ...edit, a1: next.a1, b1: next.b1 };
    else hunks.unshift(edit);
    x = fromX;
    y = fromY;
  }
  return hunks;
}

/** What a side has in place of `base[lo, hi)`, given its hunks there. */
function sideText(tokens: readonly string[], hunks: readonly Hunk[], lo: number, hi: number): string {
  const first = hunks[0];
  const last = hunks[hunks.length - 1];
  return tokens.slice(first.b0 - (first.a0 - lo), last.b1 + (hi - last.a1)).join('');
}

function mergeTokens(
  base: readonly string[], mine: readonly string[], theirs: readonly string[], gap: number,
  resolve: (base: string, mine: string, theirs: string) => MergeResult,
): MergeResult {
  const hunks = [
    ...diffTokens(base, mine).map(hunk => ({ ...hunk, side: 'mine' as const })),
    ...diffTokens(base, theirs).map(hunk => ({ ...hunk, side: 'theirs' as const })),
  ].sort((x, y) => x.a0 - y.a0 || x.a1 - y.a1);
  const out: string[] = [];
  let conflicts = 0;
  let position = 0;
  for (let index = 0; index < hunks.length;) {
    const lo = hunks[index].a0;
    let hi = hunks[index].a1;
    const group = [hunks[index]];
    for (index += 1; index < hunks.length; index += 1) {
      const next = hunks[index];
      const samePoint = lo === hi && next.a0 === lo && next.a1 === lo;
      if (next.a0 >= hi + gap && !samePoint) break;
      group.push(next);
      hi = Math.max(hi, next.a1);
    }
    out.push(base.slice(position, lo).join(''));
    position = hi;
    const [ours, others] = [group.filter(hunk => hunk.side === 'mine'), group.filter(hunk => hunk.side === 'theirs')];
    const mineText = ours.length ? sideText(mine, ours, lo, hi) : null;
    const theirsText = others.length ? sideText(theirs, others, lo, hi) : null;
    if (mineText === null || theirsText === null || mineText === theirsText) {
      out.push(mineText ?? theirsText ?? '');
      continue;
    }
    const resolved = resolve(base.slice(lo, hi).join(''), mineText, theirsText);
    out.push(resolved.text);
    conflicts += resolved.conflicts;
  }
  out.push(base.slice(position).join(''));
  return { text: out.join(''), conflicts };
}

/** Lines both sides added in one place: both, unless one side already has the other's. Null when they can't sit together. */
function bothAdditions(mine: string, theirs: string): string | null {
  const holds = (whole: string, part: string) => {
    const wanted = splitLines(part);
    let found = 0;
    for (const line of splitLines(whole)) if (line === wanted[found]) found += 1;
    return found === wanted.length;
  };
  if (holds(mine, theirs)) return mine;
  if (holds(theirs, mine)) return theirs;
  if (mine.endsWith('\n')) return mine + theirs;
  return theirs.endsWith('\n') ? theirs + mine : null;
}

/** Applies both `base → mine` and `base → theirs`: by line, then by word within a line both changed. */
export function mergeText(base: string, mine: string, theirs: string, { prefer = 'mine', union = true }: MergeOptions = {}): MergeResult {
  if (mine === theirs || theirs === base) return { text: mine, conflicts: 0 };
  if (mine === base) return { text: theirs, conflicts: 0 };
  return mergeTokens(splitLines(base), splitLines(mine), splitLines(theirs), 0, (baseText, mineText, theirsText) => {
    const both = union && baseText === '' ? bothAdditions(mineText, theirsText) : null;
    if (both !== null) return { text: both, conflicts: 0 };
    const unresolved = { text: prefer === 'mine' ? mineText : theirsText, conflicts: 1 };
    const words = mergeTokens(splitWords(baseText), splitWords(mineText), splitWords(theirsText), WORD_GAP, () => ({ text: '', conflicts: 1 }));
    // One clash makes the whole place one side's: half of each reads as neither.
    return words.conflicts ? unresolved : words;
  });
}

/** Whether `index` falls inside a two-unit character, such as an emoji. */
const splitsPair = (text: string, index: number) => (text.charCodeAt(index - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(index) & 0xfc00) === 0xdc00;

/** The smallest edits that turn `from` into `to`, in order, as offsets into `from`. An editor that applies them keeps its cursor. */
export function textEdits(from: string, to: string): TextEdit[] {
  const a = splitLines(from);
  const b = splitLines(to);
  const edits: TextEdit[] = [];
  let line = 0;
  let offset = 0;
  for (const hunk of diffTokens(a, b)) {
    for (; line < hunk.a0; line += 1) offset += a[line].length;
    const old = a.slice(hunk.a0, hunk.a1).join('');
    const text = b.slice(hunk.b0, hunk.b1).join('');
    let head = 0;
    while (head < old.length && head < text.length && old[head] === text[head]) head += 1;
    if (splitsPair(old, head) || splitsPair(text, head)) head -= 1;
    let tail = 0;
    while (tail < old.length - head && tail < text.length - head && old[old.length - 1 - tail] === text[text.length - 1 - tail]) tail += 1;
    if (tail > 0 && (splitsPair(old, old.length - tail) || splitsPair(text, text.length - tail))) tail -= 1;
    edits.push({ start: offset + head, end: offset + old.length - tail, text: text.slice(head, text.length - tail) });
  }
  return edits;
}
