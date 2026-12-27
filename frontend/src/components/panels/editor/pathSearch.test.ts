import { describe, expect, it } from 'vitest';
import { matchPath, pathSearchSegments } from '../../../../../shared/pathSearch';

const rank = (paths: string[], query: string) => {
  const segments = pathSearchSegments(query);
  return paths
    .map(path => ({ path, match: matchPath(path, segments) }))
    .filter((entry): entry is { path: string; match: NonNullable<typeof entry.match> } => entry.match !== null)
    .sort((a, b) => a.match.score - b.match.score || a.path.localeCompare(b.path))
    .map(entry => entry.path);
};

const monorepo = [
  'ProjectA.API/appsettings.json',
  'ProjectA.API/appsettings.Development.json',
  'ProjectB.Worker/appsettings.json',
  'ProjectB.Worker/Program.cs',
  'README.md',
];

describe('pathSearchSegments', () => {
  it('splits at spaces, lowercases, and reads backslashes as slashes', () => {
    expect(pathSearchSegments('  API  AppSettings ')).toEqual(['api', 'appsettings']);
    expect(pathSearchSegments('src\\Chat ./docs/ build/')).toEqual(['src/chat', 'docs', 'build']);
    expect(pathSearchSegments('   ')).toEqual([]);
  });
});

describe('matchPath', () => {
  it('finds a name in every nested folder', () => {
    expect(rank(monorepo, 'appsettings')).toEqual([
      'ProjectA.API/appsettings.json',
      'ProjectB.Worker/appsettings.json',
      'ProjectA.API/appsettings.Development.json',
    ]);
  });

  it('matches letters in order', () => {
    expect(matchPath('ProjectA.API/appsettings.Development.json', pathSearchSegments('appset'))).not.toBeNull();
    expect(rank(monorepo, 'apdev')).toEqual(['ProjectA.API/appsettings.Development.json']);
  });

  it('needs every space-separated segment to match somewhere in the path', () => {
    // `api` holds only as loose letters in ProjectB's `appsettings`, so that file ranks last.
    expect(rank(monorepo, 'api appsettings')).toEqual(['ProjectA.API/appsettings.json', 'ProjectA.API/appsettings.Development.json', 'ProjectB.Worker/appsettings.json']);
    expect(rank(monorepo, 'api appsettings.dev')).toEqual(['ProjectA.API/appsettings.Development.json']);
    expect(rank(monorepo, 'worker appset')).toEqual(['ProjectB.Worker/appsettings.json']);
    expect(rank(monorepo, 'api program')).toEqual([]);
  });

  it('matches a segment that holds a slash against the path', () => {
    expect(rank(monorepo, 'worker/prog')).toEqual(['ProjectB.Worker/Program.cs']);
  });

  it('ranks a name match before a path-only match', () => {
    expect(rank(['config/settings.ts', 'src/config.ts'], 'config')).toEqual(['src/config.ts', 'config/settings.ts']);
  });

  it('ranks text before letters in order, and earlier and shorter matches first', () => {
    expect(rank(['src/cxaxrxt.ts', 'src/cart.ts', 'src/my-cart.ts', 'src/cart-items.ts', 'src/minicart.ts'], 'cart'))
      .toEqual(['src/cart.ts', 'src/cart-items.ts', 'src/my-cart.ts', 'src/minicart.ts', 'src/cxaxrxt.ts']);
    expect(rank(['a/b/c/d/index.ts', 'a/index.ts'], 'index')).toEqual(['a/index.ts', 'a/b/c/d/index.ts']);
  });

  it('reports the matched characters for highlighting', () => {
    const path = 'ProjectA.API/appsettings.json';
    const match = matchPath(path, pathSearchSegments('api apps'));
    expect(match?.positions.map(at => path[at]).join('')).toBe('APIapps');
    const letters = matchPath('src/composer.ts', pathSearchSegments('cmp'));
    expect(letters?.positions).toEqual([4, 6, 7]);
  });

  it('matches nothing for an empty query', () => {
    expect(matchPath('README.md', [])).toBeNull();
  });
});
