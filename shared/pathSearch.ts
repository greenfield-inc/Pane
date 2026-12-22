/**
 * Matches a search box's text against a file's relative path, for the Files inspector's search.
 *
 * The text is split at spaces into segments, and every segment must match somewhere in the path:
 * `api appsettings` finds `ProjectA.API/appsettings.json`. A segment matches, best first, as text in
 * the file's name, as text anywhere in its path, as letters in order in its name, then as letters in
 * order in its path (`appset` finds `appsettings.json`). Within each kind an earlier, shorter match
 * ranks first, and a shorter path breaks ties.
 */

/** A path's match: a lower `score` ranks first; `positions` are the matched characters' indexes in the path. */
export interface PathSearchMatch {
  score: number;
  positions: number[];
}

interface SegmentMatch {
  score: number;
  positions: number[];
}

const NAME_BOUNDARIES = '-_. ';
const PATH_BOUNDARIES = '/-_. ';
/** Each kind of match scores inside its own band, so a worse kind never outranks a better one. */
const PATH_TEXT = 1000;
const NAME_LETTERS = 2000;
const PATH_LETTERS = 3000;
const BAND = 999;

/** The query's segments: lowercased, `\` read as `/`, a leading `./` and trailing `/` dropped. */
export function pathSearchSegments(query: string): string[] {
  return query.toLowerCase().replaceAll('\\', '/').split(/\s+/)
    .map(segment => segment.replace(/^\.\//, '').replace(/\/+$/, ''))
    .filter(Boolean);
}

/** How `path` matches every segment, or null when one does not match. */
export function matchPath(path: string, segments: readonly string[]): PathSearchMatch | null {
  if (segments.length === 0) return null;
  const lower = path.toLowerCase();
  const nameStart = lower.lastIndexOf('/') + 1;
  let score = 0;
  const positions = new Set<number>();
  for (const segment of segments) {
    const found = matchSegment(lower, nameStart, segment);
    if (!found) return null;
    score += found.score;
    for (const position of found.positions) positions.add(position);
  }
  // A fraction below one: the shorter path wins only when everything else is equal.
  return { score: score + Math.min(path.length, 1023) / 1024, positions: [...positions].sort((a, b) => a - b) };
}

function matchSegment(lower: string, nameStart: number, segment: string): SegmentMatch | null {
  const name = lower.slice(nameStart);
  const inName = segment.includes('/') ? undefined : occurrence(name, segment, NAME_BOUNDARIES);
  if (inName) {
    const kind = inName.at === 0 ? (name.length === segment.length ? 0 : 100) : inName.boundary ? 200 : 300;
    return { score: kind + Math.min(inName.at, 63) + Math.min(name.length - segment.length, 64), positions: range(nameStart + inName.at, segment.length) };
  }
  const inPath = occurrence(lower, segment, PATH_BOUNDARIES);
  if (inPath) return { score: PATH_TEXT + (inPath.boundary ? 0 : 300) + Math.min(inPath.at, 255), positions: range(inPath.at, segment.length) };
  const nameLetters = segment.includes('/') ? null : letters(name, segment);
  if (nameLetters) return { score: NAME_LETTERS + Math.min(nameLetters.score, BAND), positions: nameLetters.positions.map(at => nameStart + at) };
  const pathLetters = letters(lower, segment);
  return pathLetters ? { score: PATH_LETTERS + Math.min(pathLetters.score, BAND), positions: pathLetters.positions } : null;
}

/** The first place `text` holds `segment` at a word's start, else its first place at all. */
function occurrence(text: string, segment: string, boundaries: string): { at: number; boundary: boolean } | undefined {
  const first = text.indexOf(segment);
  if (first < 0) return undefined;
  for (let at = first; at >= 0; at = text.indexOf(segment, at + 1)) {
    if (at === 0 || boundaries.includes(text[at - 1])) return { at, boundary: true };
  }
  return { at: first, boundary: false };
}

/**
 * The segment's letters in order in `text`, in the tightest window that ends where the first
 * in-order match ends. Scored by the gaps between letters, then by how late the match starts.
 */
function letters(text: string, segment: string): SegmentMatch | null {
  let at = 0;
  let end = -1;
  for (let index = 0; index < text.length && at < segment.length; index += 1) {
    if (text[index] === segment[at]) {
      at += 1;
      end = index;
    }
  }
  if (at < segment.length) return null;
  const positions: number[] = [];
  for (let index = end, wanted = segment.length - 1; wanted >= 0; index -= 1) {
    if (text[index] === segment[wanted]) {
      positions.push(index);
      wanted -= 1;
    }
  }
  positions.reverse();
  const gaps = positions[positions.length - 1] - positions[0] + 1 - segment.length;
  return { score: gaps * 3 + Math.min(positions[0], 255), positions };
}

function range(start: number, length: number): number[] {
  return Array.from({ length }, (_, index) => start + index);
}
