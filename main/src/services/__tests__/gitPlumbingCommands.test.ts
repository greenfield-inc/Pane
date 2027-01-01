import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { commandExecutor } from '../../utils/commandExecutor';
import { CommandRunner } from '../../utils/commandRunner';
import { currentCommit, fastCheckWorkingDirectory, fastGetDiffStats } from '../gitPlumbingCommands';

let repo: string;

async function git(...args: string[]): Promise<void> {
  await new CommandRunner({ path: repo }).execFile('git', args, repo);
}

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'pane-diff-stats-'));
  await git('init', '--initial-branch=main');
  await git('config', 'user.name', 'Test User');
  await git('config', 'user.email', 'test@example.com');
  await git('config', 'commit.gpgsign', 'false');
  await writeFile(join(repo, 'example.txt'), 'one\ntwo\nthree\n');
  await git('add', '-A');
  await git('commit', '-m', 'Initial content');
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

it('counts staged and unstaged edits together without double counting a file', async () => {
  await writeFile(join(repo, 'example.txt'), 'one\ntwo\nthree\nfour\n');
  await git('add', '-A');
  await writeFile(join(repo, 'example.txt'), 'two\nthree\nfour\nfive\n');
  const run = vi.spyOn(commandExecutor, 'execFileAsync');
  try {
    expect(await fastGetDiffStats(repo)).toEqual({ additions: 2, deletions: 1, filesChanged: 1 });
    expect(run).toHaveBeenCalledWith('git', expect.arrayContaining(['diff', '--numstat']),
      expect.objectContaining({ env: { GIT_OPTIONAL_LOCKS: '0' } }), undefined);
  } finally {
    run.mockRestore();
  }
});

it('finds the checked-out commit in every form git keeps it, starting git only for packed branches', async () => {
  const runner = new CommandRunner({ path: repo });
  const parse = async (cwd: string) => (await runner.execFile('git', ['rev-parse', 'HEAD'], cwd)).stdout.trim();
  const linked = join(repo, 'linked');
  await git('worktree', 'add', '-b', 'team/feature', linked);
  await runner.execFile('git', ['commit', '--allow-empty', '-m', 'Second'], linked);
  const [first, second] = [await parse(repo), await parse(linked)];
  expect(second).not.toBe(first);

  const run = vi.spyOn(runner, 'execFile');
  expect([await currentCommit(repo, runner), await currentCommit(linked, runner)]).toEqual([first, second]);
  await git('checkout', '--detach');
  expect(await currentCommit(repo, runner)).toBe(first);
  expect(run).not.toHaveBeenCalled();

  await git('pack-refs', '--all');
  expect(await currentCommit(linked, runner)).toBe(second);
  expect(run).toHaveBeenCalledTimes(1);

  await git('checkout', '--orphan', 'unborn');
  await expect(currentCommit(repo, runner)).rejects.toThrow();
});

it('tells untracked, unstaged, staged and conflicted changes apart', async () => {
  const commit = async () => (await new CommandRunner({ path: repo }).execFile('git', ['rev-parse', 'HEAD'], repo)).stdout.trim();
  const none = { hasModified: false, hasStaged: false, hasUntracked: false, hasConflicts: false, head: await commit() };
  const example = join(repo, 'example.txt');
  expect(await fastCheckWorkingDirectory(repo)).toEqual(none);

  await writeFile(join(repo, 'new file.txt'), 'new\n');
  expect(await fastCheckWorkingDirectory(repo)).toEqual({ ...none, hasUntracked: true });
  await rm(join(repo, 'new file.txt'));

  await writeFile(example, 'ours\n');
  expect(await fastCheckWorkingDirectory(repo)).toEqual({ ...none, hasModified: true });
  await git('add', '-A');
  expect(await fastCheckWorkingDirectory(repo)).toEqual({ ...none, hasStaged: true });

  await git('commit', '-m', 'Ours');
  await git('checkout', '-b', 'theirs', 'HEAD~1');
  await writeFile(example, 'theirs\n');
  await git('commit', '-am', 'Theirs');
  await expect(git('merge', 'main')).rejects.toThrow();
  expect(await fastCheckWorkingDirectory(repo)).toEqual({ hasModified: true, hasStaged: true, hasUntracked: false, hasConflicts: true, head: await commit() });

  await git('checkout', '--force', '--orphan', 'unborn');
  expect((await fastCheckWorkingDirectory(repo)).head).toBeUndefined();
});
