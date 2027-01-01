import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gitSteps } from '../test/gitBudget';
import { CommandRunner } from '../utils/commandRunner';
import { PathResolver } from '../utils/pathResolver';
import { WorktreeManager } from './worktreeManager';

const base = 'main$PANE_OP_LITERAL;branch&ref';
const feature = 'feature%PATH%$PANE_OP_LITERAL;branch&ref';
let root: string;
let project: string;
let worktree: string;
let runner: CommandRunner;
let pathResolver: PathResolver;
const manager = new WorktreeManager();

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}
function commit(cwd: string, file: string, content: string, message: string): void {
  writeFileSync(join(cwd, file), content);
  git(cwd, 'add', '--', file);
  git(cwd, 'commit', '-m', message);
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pane-git-operations-'));
  project = join(root, 'project $literal;path&name');
  worktree = join(root, 'worktree $literal;path&name');
  mkdirSync(project);
  git(project, 'init', '-b', base);
  git(project, 'config', 'core.autocrlf', 'false');
  git(project, 'config', 'user.name', 'Fixture');
  git(project, 'config', 'user.email', 'fixture@example.invalid');
  git(project, 'config', 'commit.gpgsign', 'false');
  commit(project, 'shared.txt', 'initial\n', 'Initial');
  git(project, 'worktree', 'add', '-b', feature, worktree, base);
  runner = new CommandRunner({ path: project });
  pathResolver = new PathResolver({ path: project });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// Each test runs a real merge, rebase or conflict check. Its timeout is the git
// starts counted in its body (see test/gitBudget.ts); a parametrized test takes the
// larger count of its variants.

it('reports a real conflict against the literal comparison ref without modifying either checkout', async () => {
  commit(project, 'shared.txt', 'base edit\n', 'Base change');
  commit(worktree, 'shared.txt', 'feature edit\n', 'Feature change');
  expect(await manager.checkForRebaseConflicts(worktree, base, runner))
    .toMatchObject({ hasConflicts: true, canAutoMerge: false, conflictingFiles: ['shared.txt'] });
  expect(readFileSync(join(worktree, 'shared.txt'), 'utf8')).toBe('feature edit\n');
  expect(git(worktree, 'status', '--porcelain')).toBe('');
  expect(readFileSync(join(project, 'shared.txt'), 'utf8')).toBe('base edit\n');
}, gitSteps(12));

it('reports no conflict when both branches edit separate lines of the same file', async () => {
  commit(project, 'shared.txt', 'one\ntwo\nthree\nfour\nfive\n', 'Lines');
  git(worktree, 'reset', '--hard', base);
  commit(project, 'shared.txt', 'one base\ntwo\nthree\nfour\nfive\n', 'Base change');
  commit(worktree, 'shared.txt', 'one\ntwo\nthree\nfour\nfive feature\n', 'Feature change');
  expect(await manager.checkForRebaseConflicts(worktree, base, runner))
    .toEqual({ hasConflicts: false, canAutoMerge: true });
}, gitSteps(13));

it('reports a conflict when both branches change the same binary file', async () => {
  commit(project, 'image.bin', 'header\0base\n', 'Binary');
  git(worktree, 'reset', '--hard', base);
  commit(project, 'image.bin', 'header\0base edit\n', 'Base change');
  commit(worktree, 'image.bin', 'header\0feature edit\n', 'Feature change');
  expect(await manager.checkForRebaseConflicts(worktree, base, runner))
    .toMatchObject({ hasConflicts: true, canAutoMerge: false, conflictingFiles: ['image.bin'] });
}, gitSteps(15));

it('rebases onto the literal base while preserving both branches changes', async () => {
  commit(project, 'base.txt', 'base content\n', 'Base change');
  commit(worktree, 'feature.txt', 'feature content\n', 'Feature change');
  await manager.rebaseMainIntoWorktree(worktree, base, pathResolver, runner);
  expect(readFileSync(join(worktree, 'base.txt'), 'utf8')).toBe('base content\n');
  expect(readFileSync(join(worktree, 'feature.txt'), 'utf8')).toBe('feature content\n');
  expect(git(worktree, 'branch', '--show-current')).toBe(feature);
  expect(git(worktree, 'log', '-3', '--format=%s')).toBe('Feature change\nBase change\nInitial');
}, gitSteps(12));

for (const savedResolution of [false, true]) {
  it(`aborts a rebase that conflicts mid-replay${savedResolution ? ' even when rerere stages a saved resolution' : ''}, leaving the worktree untouched`, async () => {
    commit(worktree, 'shared.txt', 'B\n', 'Feature to B');
    commit(worktree, 'shared.txt', 'C\n', 'Feature to C');
    commit(project, 'shared.txt', 'C\n', 'Base to C');
    const head = git(worktree, 'rev-parse', 'HEAD');
    if (savedResolution) {
      git(project, 'config', 'rerere.enabled', 'true');
      git(project, 'config', 'rerere.autoupdate', 'true');
      expect(() => git(worktree, 'rebase', base)).toThrow();
      writeFileSync(join(worktree, 'shared.txt'), 'resolved\n');
      git(worktree, 'add', 'shared.txt');
      git(worktree, 'rerere');
      git(worktree, 'rebase', '--abort');
    }
    // Both tips hold C, so the tip check passes; replaying "Feature to B" onto C conflicts.
    expect(await manager.checkForRebaseConflicts(worktree, base, runner)).toEqual({ hasConflicts: false, canAutoMerge: true });
    expect(await manager.rebaseMainIntoWorktree(worktree, base, pathResolver, runner))
      .toMatchObject({ hasConflicts: true, canAutoMerge: false, conflictingFiles: ['shared.txt'] });
    expect(() => git(worktree, 'rev-parse', '--verify', '--quiet', 'REBASE_HEAD')).toThrow();
    expect(git(worktree, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(worktree, 'shared.txt'), 'utf8')).toBe('C\n');
  }, gitSteps(35));
}

it('fast-forwards the literal target after rebasing the literal feature branch', async () => {
  commit(project, 'base.txt', 'base content\n', 'Base change');
  commit(worktree, 'feature.txt', 'feature content\n', 'Feature change');
  await manager.mergeWorktreeToMain(project, worktree, base, undefined, runner);
  expect(git(project, 'branch', '--show-current')).toBe(base);
  expect(git(project, 'log', '-3', '--format=%s')).toBe('Feature change\nBase change\nInitial');
  expect(readFileSync(join(project, 'base.txt'), 'utf8')).toBe('base content\n');
  expect(readFileSync(join(project, 'feature.txt'), 'utf8')).toBe('feature content\n');
}, gitSteps(16));

it('squashes the literal feature branch with an unchanged literal message and attribution footer', async () => {
  commit(worktree, 'feature.txt', 'first content\n', 'First feature change');
  commit(worktree, 'feature.txt', 'final content\n', 'Second feature change');
  const message = 'Literal "$PANE_OP_LITERAL" `%PATH%`\n\nBody with ; and &';
  await manager.squashAndMergeWorktreeToMain(project, worktree, base, undefined, message, runner);
  expect(git(project, 'rev-list', '--count', 'HEAD')).toBe('2');
  expect(readFileSync(join(project, 'feature.txt'), 'utf8')).toBe('final content\n');
  expect(git(project, 'log', '-1', '--format=%B')).toBe(message + '\n\nCo-Authored-By: Pane <runpane@users.noreply.github.com>');
  expect(git(project, 'branch', '--show-current')).toBe(base);
}, gitSteps(21));

for (const squash of [false, true]) {
  it(`aborts a conflicting ${squash ? 'squash' : 'regular'} merge without changing either branch`, async () => {
    commit(project, 'shared.txt', 'base edit\n', 'Base change');
    commit(worktree, 'shared.txt', 'feature edit\n', 'Feature change');
    const operation = squash
      ? manager.squashAndMergeWorktreeToMain(project, worktree, base, undefined, 'Must not commit', runner)
      : manager.mergeWorktreeToMain(project, worktree, base, undefined, runner);
    await expect(operation).rejects.toThrow(squash ? 'Failed to squash and merge' : 'Failed to merge');
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(git(worktree, 'log', '-1', '--format=%s')).toBe('Feature change');
    expect(git(project, 'log', '-1', '--format=%s')).toBe('Base change');
    expect(readFileSync(join(worktree, 'shared.txt'), 'utf8')).toBe('feature edit\n');
    expect(readFileSync(join(project, 'shared.txt'), 'utf8')).toBe('base edit\n');
  }, gitSteps(16));
}

describe('Merge to Main', () => {
  const remote = `origin/${base}`;
  let teammate: string;

  beforeEach(() => {
    const origin = join(root, 'origin.git');
    teammate = join(root, 'teammate');
    git(root, 'clone', '--bare', '--', project, origin);
    git(project, 'remote', 'add', 'origin', origin);
    git(project, 'fetch', 'origin');
    git(root, 'clone', '--', origin, teammate);
    for (const args of [['user.name', 'Teammate'], ['user.email', 'teammate@example.invalid'], ['commit.gpgsign', 'false']]) {
      git(teammate, 'config', ...args);
    }
    git(worktree, 'reset', '--hard', remote);
  });

  /** A teammate's merged branch is on the remote and fetched; local main has not been pulled. */
  function teammatePushes(): void {
    git(teammate, 'checkout', '-b', 'topic');
    commit(teammate, 'teammate.txt', 'teammate\n', 'Teammate change');
    git(teammate, 'checkout', base);
    git(teammate, 'merge', '--no-ff', '-m', 'Teammate merge', 'topic');
    git(teammate, 'push', 'origin', base);
    git(project, 'fetch', 'origin');
  }
  const merges = {
    squash: (path: string, message: string) => manager.squashAndMergeWorktreeToMain(project, path, base, remote, message, runner),
    regular: (path: string, _message: string) => manager.mergeWorktreeToMain(project, path, base, remote, runner),
  };

  for (const kind of ['squash', 'regular'] as const) {
    it(`keeps a teammate's commit out of a ${kind} merge when local main is behind, so main can be pushed`, async () => {
      teammatePushes();
      git(worktree, 'reset', '--hard', remote);
      commit(worktree, 'mine.txt', 'mine\n', 'My change');
      await merges[kind](worktree, 'My change');
      expect(git(project, 'log', '--first-parent', '--format=%an: %s', base)).toBe('Fixture: My change\nTeammate: Teammate merge\nFixture: Initial');
      expect(git(project, 'show', '--format=', '--name-only', base)).toBe('mine.txt');
      git(project, 'push', 'origin', base);
      expect(git(project, 'rev-parse', remote)).toBe(git(project, 'rev-parse', base));
    }, gitSteps(45));

    it(`lands two Panes in a row with a ${kind} merge and no push between`, async () => {
      const second = join(root, 'second');
      git(project, 'worktree', 'add', '-b', 'second', second, remote);
      commit(worktree, 'first.txt', 'first\n', 'First Pane');
      commit(second, 'second.txt', 'second\n', 'Second Pane');
      await merges[kind](worktree, 'First Pane');
      await merges[kind](second, 'Second Pane');
      expect(git(project, 'log', '--format=%s', base)).toBe('Second Pane\nFirst Pane\nInitial');
      expect(git(project, 'show', '--format=', '--name-only', base)).toBe('second.txt');
    }, gitSteps(55));
  }

  it('gives the branch its own commits back when main cannot take the squash', async () => {
    commit(worktree, 'mine.txt', 'one\n', 'First of mine');
    commit(worktree, 'mine.txt', 'two\n', 'Second of mine');
    const head = git(worktree, 'rev-parse', 'HEAD');
    // An untracked file in the project folder is in the way of the fast-forward.
    writeFileSync(join(project, 'mine.txt'), 'not committed\n');
    await expect(merges.squash(worktree, 'Mine')).rejects.toThrow('Failed to squash and merge');
    expect(git(worktree, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(project, 'mine.txt'), 'utf8')).toBe('not committed\n');
    expect(git(project, 'log', '--format=%s', base)).toBe('Initial');
  }, gitSteps(40));

  it('changes nothing when local main and the remote have each moved on', async () => {
    teammatePushes();
    git(worktree, 'reset', '--hard', remote);
    commit(worktree, 'mine.txt', 'mine\n', 'My change');
    commit(project, 'unpushed.txt', 'unpushed\n', 'Unpushed on main');
    const heads = () => [git(worktree, 'rev-parse', 'HEAD'), git(project, 'rev-parse', base)];
    const before = heads();
    await expect(merges.squash(worktree, 'My change')).rejects.toMatchObject({ gitOutput: expect.stringContaining('Nothing was changed') });
    expect(heads()).toEqual(before);
  }, gitSteps(35));

  it('keeps commits taken from another remote out of a squash', async () => {
    const original = join(root, 'original.git');
    git(root, 'clone', '--bare', '--', project, original);
    git(teammate, 'remote', 'add', 'original', original);
    commit(teammate, 'teammate.txt', 'teammate\n', 'Teammate change');
    git(teammate, 'push', 'original', base);
    git(project, 'remote', 'add', 'original', original);
    git(project, 'fetch', 'original');
    git(worktree, 'reset', '--hard', `original/${base}`);
    commit(worktree, 'mine.txt', 'mine\n', 'My change');
    await merges.squash(worktree, 'My change');
    expect(git(project, 'log', '--format=%an: %s', base)).toBe('Fixture: My change\nTeammate: Teammate change\nFixture: Initial');
    expect(git(project, 'show', '--format=', '--name-only', base)).toBe('mine.txt');
  }, gitSteps(45));

  it('keeps a fix made inside a merge commit', async () => {
    commit(project, 'shared.txt', 'main edit\n', 'Main change');
    commit(worktree, 'mine.txt', 'mine\n', 'My change');
    git(worktree, 'merge', '--no-ff', '--no-commit', base);
    writeFileSync(join(worktree, 'mine.txt'), 'mine, fixed for the merge\n');
    git(worktree, 'commit', '-am', 'Merge main');
    await merges.squash(worktree, 'My change');
    expect(git(project, 'show', `${base}:mine.txt`)).toBe('mine, fixed for the merge');
    expect(git(project, 'log', '--format=%s', base)).toBe('My change\nMain change\nInitial');
  }, gitSteps(35));

  it('leaves an unfinished rebase alone', async () => {
    commit(project, 'shared.txt', 'main edit\n', 'Main change');
    commit(worktree, 'shared.txt', 'my edit\n', 'My change');
    expect(() => git(worktree, 'rebase', base)).toThrow();
    writeFileSync(join(worktree, 'shared.txt'), 'resolved by hand\n');
    git(worktree, 'add', 'shared.txt');
    await expect(merges.squash(worktree, 'My change')).rejects.toMatchObject({ gitOutput: expect.stringContaining('A rebase may be unfinished') });
    expect(readFileSync(join(worktree, 'shared.txt'), 'utf8')).toBe('resolved by hand\n');
    expect(git(worktree, 'status')).toContain('rebase in progress');
  }, gitSteps(25));

  it('counts a merge as done when Git is stopped after main has moved', async () => {
    commit(worktree, 'mine.txt', 'mine\n', 'My change');
    const execFile = runner.execFile.bind(runner);
    vi.spyOn(runner, 'execFile').mockImplementation(async (file, args, cwd, options) => {
      const result = await execFile(file, args, cwd, options);
      if (args[0] === 'merge') throw new Error('Command timed out');
      return result;
    });
    await merges.squash(worktree, 'My change');
    expect(git(project, 'log', '--format=%s', base)).toBe('My change\nInitial');
    expect(git(worktree, 'rev-parse', 'HEAD')).toBe(git(project, 'rev-parse', base));
  }, gitSteps(35));

  it('says main is behind when its remote already holds the branch', async () => {
    commit(worktree, 'mine.txt', 'mine\n', 'My change');
    git(worktree, 'push', 'origin', `HEAD:refs/heads/${base}`);
    git(project, 'fetch', 'origin');
    await expect(merges.regular(worktree, '')).rejects.toMatchObject({ gitOutput: expect.stringContaining(`git merge --ff-only ${remote}`) });
    expect(git(project, 'log', '--format=%s', base)).toBe('Initial');
  }, gitSteps(25));
});
