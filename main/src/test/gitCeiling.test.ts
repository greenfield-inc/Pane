import { execFileSync, spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gitCeiling } from './gitCeiling';

let home: string;
let temporaryFolder: string;
let fixture: string;

/** The repository Git finds from `cwd`, or null when it finds none. */
function repositoryFrom(cwd: string, ceiling: string): string | null {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: ceiling },
  });
  return result.status === 0 ? realpathSync.native(result.stdout.trim()) : null;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'pane-git-ceiling-'));
  execFileSync('git', ['init', '--quiet'], { cwd: home });
  temporaryFolder = join(home, 'Temp');
  fixture = join(temporaryFolder, 'fixture');
  mkdirSync(fixture, { recursive: true });
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it('keeps Git in a fixture without a repository out of the repository around the temporary folder', () => {
  expect(repositoryFrom(fixture, '')).toBe(realpathSync.native(home));
  expect(repositoryFrom(fixture, gitCeiling(temporaryFolder))).toBeNull();
});

it('still finds the repository a fixture made, from a folder inside it', () => {
  execFileSync('git', ['init', '--quiet'], { cwd: fixture });
  const inside = join(fixture, 'src');
  mkdirSync(inside);
  expect(repositoryFrom(inside, gitCeiling(temporaryFolder))).toBe(realpathSync.native(fixture));
});

it('is set for every main test', () => {
  expect(process.env.GIT_CEILING_DIRECTORIES).toBe(gitCeiling());
});
