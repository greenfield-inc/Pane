import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { WorktreeManager } from '../worktreeManager';
import { ConfigManager } from '../configManager';
import { gitSteps } from '../../test/gitBudget';
import { CommandRunner } from '../../utils/commandRunner';

let repo: string;
let runner: CommandRunner;

beforeEach(async () => {
  for (const key of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
    vi.stubEnv(key, undefined);
  }
  repo = await mkdtemp(join(tmpdir(), 'pane-git-messages-'));
  runner = new CommandRunner({ path: repo });
  await runner.execFile('git', ['init', '--initial-branch=main'], repo);
  await runner.execFile('git', ['config', 'core.autocrlf', 'false'], repo);
  await runner.execFile('git', ['config', 'user.name', 'Test User'], repo);
  await runner.execFile('git', ['config', 'user.email', 'test@example.com'], repo);
  await runner.execFile('git', ['config', 'commit.gpgsign', 'false'], repo);
  await writeFile(join(repo, 'example.txt'), 'first\n');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(repo, { recursive: true, force: true });
});

describe('worktree Git messages', () => {
  it('preserves shell characters and multiline commit text with the default Pane footer', async () => {
    await new WorktreeManager().gitStageAllAndCommit(
      repo,
      'Fix `printf injected` and $(printf replaced) $HOME "quotes"\n\nKeep C:\\new\\file and apostrophe\'s text.',
      runner,
    );
    const { stdout } = await runner.execFile('git', ['log', '-1', '--format=%B'], repo);
    expect(stdout.trimEnd()).toBe(
      'Fix `printf injected` and $(printf replaced) $HOME "quotes"\n\nKeep C:\\new\\file and apostrophe\'s text.\n\nCo-Authored-By: Pane <runpane@users.noreply.github.com>',
    );
  });

  it('preserves shell characters in stash names', async () => {
    const manager = new WorktreeManager();
    await manager.gitStageAllAndCommit(repo, 'Initial content', runner);
    await writeFile(join(repo, 'example.txt'), 'changed\n');
    await manager.gitStash(repo, 'Save `printf injected` $(printf replaced) $HOME "quotes"', runner);
    const { stdout } = await runner.execFile('git', ['log', '-1', '--format=%B', 'refs/stash'], repo);
    expect(stdout.trimEnd()).toBe('On main: Save `printf injected` $(printf replaced) $HOME "quotes"');
  });

  it("pops only the worktree's own stash when another worktree stashed later", async () => {
    const manager = new WorktreeManager();
    const file = (path: string) => readFile(join(path, 'example.txt'), 'utf8');
    await manager.gitStageAllAndCommit(repo, 'Initial content', runner);
    const worktree = await mkdtemp(join(tmpdir(), 'pane-stash-'));
    try {
      await runner.execFile('git', ['worktree', 'add', '-b', 'fix/feature', worktree], repo);
      await writeFile(join(worktree, 'example.txt'), 'feature work\n');
      await manager.gitStash(worktree, undefined, runner);
      await writeFile(join(repo, 'example.txt'), 'main work\n');
      await manager.gitStash(repo, 'On fix/feature: not really', runner);

      await manager.gitStashPop(worktree, runner);
      expect(await file(worktree)).toBe('feature work\n');

      expect(await manager.hasStash(worktree, runner)).toBe(false);
      await expect(manager.gitStashPop(worktree, runner)).rejects.toThrow('No stash was made on this branch');
      expect(await file(worktree)).toBe('feature work\n');

      expect(await manager.hasStash(repo, runner)).toBe(true);
      await manager.gitStashPop(repo, runner);
      expect(await file(repo)).toBe('main work\n');
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  }, gitSteps(30));

  it('finds a stash from a Git that wrote only the last part of the branch name, unless another branch ends the same way', async () => {
    const manager = new WorktreeManager();
    const git = async (...args: string[]) => (await runner.execFile('git', args, repo)).stdout.trim();
    await manager.gitStageAllAndCommit(repo, 'Initial content', runner);
    await git('checkout', '-b', 'fix/feature');
    await writeFile(join(repo, 'example.txt'), 'feature work\n');
    // Git 2.35 and older name the branch "fix/feature" this way.
    await git('stash', 'store', '-m', 'On feature: pane stash', await git('stash', 'create'));
    await git('checkout', '--', 'example.txt');

    await git('branch', 'feature');
    expect(await manager.hasStash(repo, runner)).toBe(false);
    await git('branch', '-D', 'feature');
    await manager.gitStashPop(repo, runner);
    expect(await readFile(join(repo, 'example.txt'), 'utf8')).toBe('feature work\n');
  }, gitSteps(25));

  it('omits the footer and Pane committer when those settings are disabled', async () => {
    const configManager = new ConfigManager();
    await configManager.updateConfig({ enableCommitFooter: false, gitAttributionEnabled: false });
    await new WorktreeManager(configManager).gitStageAllAndCommit(repo, 'User title\n\nUser body', runner);
    const { stdout } = await runner.execFile('git', ['log', '-1', '--format=%cn <%ce>%n%B'], repo);
    expect(stdout.trimEnd()).toBe('Test User <test@example.com>\nUser title\n\nUser body');
  });

  it('keeps the requested squash message when merging a feature worktree', async () => {
    const manager = new WorktreeManager();
    await manager.gitStageAllAndCommit(repo, 'Initial content', runner);
    const worktree = await mkdtemp(join(tmpdir(), 'pane-squash-messages-'));
    try {
      await runner.execFile('git', ['worktree', 'add', '-b', 'feature', worktree], repo);
      await writeFile(join(worktree, 'example.txt'), 'feature\n');
      await manager.gitStageAllAndCommit(worktree, 'Feature change', runner);
      await manager.squashAndMergeWorktreeToMain(
        repo, worktree, 'main', undefined, 'Squash `printf injected` $HOME\n\nRequested body', runner,
      );
      const { stdout } = await runner.execFile('git', ['log', '-1', '--format=%B', 'main'], repo);
      expect(stdout.trimEnd()).toBe(
        'Squash `printf injected` $HOME\n\nRequested body\n\nCo-Authored-By: Pane <runpane@users.noreply.github.com>',
      );
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });
});
