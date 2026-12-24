import { describe, expect, it } from 'vitest';
import { FILE_SEARCH_LIMIT, fileSearchResults } from './fileSearchResults';

const files = (...paths: string[]) => paths.map(path => ({ path }));
const paths = (found: string[], listed: string[], query: string) => fileSearchResults(files(...found), files(...listed), query).files.map(file => file.path);

describe('fileSearchResults', () => {
  it('adds a gitignored file the tree has listed, ranked with the rest', () => {
    expect(paths(['env.ts', 'docs/my-environment.md'], ['.env', 'README.md'], 'env')).toEqual(['env.ts', '.env', 'docs/my-environment.md']);
  });

  it("lists a file once when the tree's path uses Windows separators, and finds its folder by /", () => {
    expect(paths(['src/config.ts'], ['src\\config.ts'], 'config')).toEqual(['src/config.ts']);
    expect(paths([], ['src\\.env'], 'src/.env')).toEqual(['src/.env']);
  });

  it('lists at most the limit, and says when it left some out', () => {
    const many = Array.from({ length: FILE_SEARCH_LIMIT + 1 }, (_, index) => `logs/run-${index}.log`);
    const over = fileSearchResults([], files(...many), 'run');
    expect([over.files.length, over.capped]).toEqual([FILE_SEARCH_LIMIT, true]);
    expect(fileSearchResults([], files(...many.slice(1)), 'run').capped).toBe(false);
  });
});
