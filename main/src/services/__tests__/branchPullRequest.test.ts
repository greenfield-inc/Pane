import { describe, it, expect, vi } from 'vitest';
import type { CommandRunner } from '../../utils/commandRunner';
import { selectBranchPullRequest } from '../branchPullRequest';

/**
 * A fake git: `originHead` is what `refs/remotes/origin/HEAD` points at, and `ancestors` maps a
 * branch to the commits it is (or is an ancestor of). Unknown commits fail the way git does (128).
 */
function fakeGit(options: { originHead?: string; ancestors?: Record<string, string[]>; knownCommits?: string[] }) {
  const execFile = vi.fn<CommandRunner['execFile']>(async (_file, args) => {
    if (args[0] === 'symbolic-ref') {
      if (!options.originHead) throw Object.assign(new Error('not a symbolic ref'), { code: 1 });
      return { stdout: `${options.originHead}\n`, stderr: '', exitCode: 0 };
    }
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      const branch = args[2].replace('refs/heads/', '');
      const commit = args[3];
      if (!(options.knownCommits ?? []).includes(commit)) {
        throw Object.assign(new Error(`fatal: Not a valid commit name ${commit}`), { code: 128 });
      }
      return { stdout: '', stderr: '', exitCode: options.ancestors?.[branch]?.includes(commit) ? 0 : 1 };
    }
    throw new Error(`unexpected git ${args.join(' ')}`);
  });
  const runner: CommandRunner = { execFile, execAsync: vi.fn<CommandRunner['execAsync']>(), wslContext: null };
  return { execFile, runner };
}

const open = { number: 7, state: 'OPEN', headRefOid: 'open-head' };
const merged = { number: 5, state: 'MERGED', headRefOid: 'feature-head' };
const releaseClosed = { number: 3370, state: 'CLOSED', headRefOid: 'old-develop' };

describe('selectBranchPullRequest', () => {
  it('shows an open PR without asking git', async () => {
    const { execFile, runner } = fakeGit({});
    await expect(selectBranchPullRequest([open], 'feature', '/repo', runner)).resolves.toBe(open);
    expect(execFile).not.toHaveBeenCalled();
  });

  it('prefers an open PR over a newer closed one', async () => {
    const { runner } = fakeGit({});
    await expect(selectBranchPullRequest([releaseClosed, open], 'develop', '/repo', runner)).resolves.toBe(open);
  });

  it('shows a feature branch merged PR whose head is still the branch HEAD', async () => {
    const { runner } = fakeGit({ originHead: 'origin/main', knownCommits: ['feature-head'], ancestors: { feature: ['feature-head'] } });
    await expect(selectBranchPullRequest([merged], 'feature', '/repo', runner)).resolves.toBe(merged);
  });

  it('shows a closed PR whose head the local branch has not caught up to', async () => {
    // The branch is an ancestor of the PR head (the PR has commits the checkout has not pulled).
    const { runner } = fakeGit({ knownCommits: ['feature-head'], ancestors: { feature: ['feature-head'] } });
    await expect(selectBranchPullRequest([{ ...merged, state: 'CLOSED' }], 'feature', '/repo', runner)).resolves.toMatchObject({ number: 5 });
  });

  it('drops an old closed PR from a long-lived branch that has moved on', async () => {
    const { runner } = fakeGit({ originHead: 'origin/main', knownCommits: ['old-develop'], ancestors: { develop: [] } });
    await expect(selectBranchPullRequest([releaseClosed], 'develop', '/repo', runner)).resolves.toBeUndefined();
  });

  it('drops a merged PR when new work sits on top of its head', async () => {
    const { runner } = fakeGit({ knownCommits: ['feature-head'], ancestors: { feature: [] } });
    await expect(selectBranchPullRequest([merged], 'feature', '/repo', runner)).resolves.toBeUndefined();
  });

  it('never shows a closed or merged PR on the repository default branch', async () => {
    const { runner } = fakeGit({ originHead: 'origin/develop', knownCommits: ['old-develop'], ancestors: { develop: ['old-develop'] } });
    await expect(selectBranchPullRequest([releaseClosed], 'develop', '/repo', runner)).resolves.toBeUndefined();
  });

  it('still shows an open PR on the repository default branch', async () => {
    const { runner } = fakeGit({ originHead: 'origin/main' });
    await expect(selectBranchPullRequest([open], 'main', '/repo', runner)).resolves.toBe(open);
  });

  it('keeps a closed PR when git cannot find its head commit', async () => {
    const { runner } = fakeGit({ knownCommits: [] });
    await expect(selectBranchPullRequest([merged], 'feature', '/repo', runner)).resolves.toBe(merged);
  });

  it('returns nothing when the branch has no PRs', async () => {
    const { runner } = fakeGit({});
    await expect(selectBranchPullRequest([], 'feature', '/repo', runner)).resolves.toBeUndefined();
  });
});
