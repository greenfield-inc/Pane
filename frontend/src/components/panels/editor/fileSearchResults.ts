import { matchPath, pathSearchSegments } from '../../../../../shared/pathSearch';

/** The most results the Files search lists. */
export const FILE_SEARCH_LIMIT = 100;

export interface FileSearchResults<File> {
  files: File[];
  /** More files match than `files` lists. */
  capped: boolean;
}

/**
 * The Files search's results, best first: main's matches, which leave out gitignored files, and the
 * matching files among those the tree has `listed`, such as a root .env. On Windows the tree's paths
 * use `\`, while search results use `/`.
 */
export function fileSearchResults<File extends { path: string }>(found: File[], listed: File[], query: string): FileSearchResults<File> {
  const segments = pathSearchSegments(query);
  const paths = new Set(found.map(file => file.path));
  const added = listed
    .filter(file => !paths.has(file.path))
    .map(file => ({ ...file, path: file.path.replace(/\\/g, '/') }))
    .filter(file => !paths.has(file.path));
  const ranked = [...found, ...added]
    .flatMap(file => {
      const match = matchPath(file.path, segments);
      return match ? [{ file, score: match.score }] : [];
    })
    .sort((a, b) => a.score - b.score);
  return {
    files: ranked.slice(0, FILE_SEARCH_LIMIT).map(({ file }) => file),
    capped: found.length >= FILE_SEARCH_LIMIT || ranked.length > FILE_SEARCH_LIMIT,
  };
}
