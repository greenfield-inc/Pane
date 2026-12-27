import { normalizeSearchQuery, scoreSubsequenceMatch } from './searchRanking';

export type MatchRange = [start: number, end: number];

/** Compile once per sidebar query. Only the visible rows need highlight ranges. */
export function filePathMatcher(input: string) {
  const query = normalizeSearchQuery(input).replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
  // A slash must match a directory boundary. Spaces just separate ordered terms.
  const terms = query.match(/[^/\s]+|\//g) ?? [];
  const letters = terms.join('');

  return (lower: string, nameStart: number, ranges?: MatchRange[]): number | null => {
    if (!letters || letters.length > lower.length) return null;
    const name = lower.slice(nameStart);
    const inName = name.indexOf(query);
    if (inName >= 0) {
      ranges?.push([nameStart + inName, nameStart + inName + query.length]);
      if (name === query) return 0;
      return (inName === 0 ? 100 : 200) + Math.min(90, name.length - query.length);
    }

    const inPath = lower.indexOf(query);
    if (inPath >= 0) {
      ranges?.push([inPath, inPath + query.length]);
      if (lower === query) return 0;
      return (inPath === 0 || lower[inPath - 1] === '/' ? 300 : 400) + Math.min(90, lower.length - query.length);
    }

    if (terms.length > 1) {
      let offset = 0;
      for (let index = 0; index < terms.length; index++) {
        const term = terms[index];
        const last = index === terms.length - 1;
        const at = last && offset <= nameStart && name.includes(term)
          ? lower.indexOf(term, nameStart) : lower.indexOf(term, offset);
        if (at < 0) break;
        offset = at + term.length;
        ranges?.push([at, offset]);
        if (last) {
          const base = at === nameStart ? 500 : at > nameStart ? 600 : 700;
          return base + Math.min(90, lower.length - letters.length);
        }
      }
      if (ranges) ranges.length = 0;
    }

    const nameScore = scoreSubsequenceMatch(name, letters);
    const score = nameScore ?? scoreSubsequenceMatch(lower, letters);
    if (score === null) return null;
    if (ranges) {
      let offset = nameScore === null ? 0 : nameStart;
      for (const letter of letters) {
        const at = lower.indexOf(letter, offset);
        offset = at + letter.length;
        ranges.push([at, offset]);
      }
    }
    return (nameScore === null ? 2000 : 1000) + Math.min(999, score);
  };
}
