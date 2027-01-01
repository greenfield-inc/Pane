import type { CommandRunner } from '../utils/commandRunner';

/** How many of a branch's PRs `gh pr list --head` returns, newest first, to find an open one. */
export const BRANCH_PR_LIST_LIMIT = 10;

interface BranchPrCandidate {
  state?: string;
  headRefOid?: string;
}

/**
 * Picks the PR that belongs to a branch's current work from `gh pr list --head <branch> --state all`
 * (newest first), or undefined when none does.
 *
 * An open PR always counts. A closed or merged PR counts only when the branch has no work the PR
 * lacks: the branch is at the PR's head commit or behind it. A long-lived branch (`develop`) that
 * once opened a release PR has moved far past that PR's head, so the old PR is not its PR. On the
 * repository's default branch only an open PR counts. When git cannot tell (the PR's head commit is
 * not in the local repository, or the branch ref is missing) the PR keeps counting, as before.
 */
export async function selectBranchPullRequest<T extends BranchPrCandidate>(
  prs: readonly T[],
  branchName: string,
  repoPath: string,
  commandRunner: CommandRunner,
): Promise<T | undefined> {
  const open = prs.find(pr => pr.state === 'OPEN');
  if (open) return open;

  const latest = prs[0];
  if (!latest) return undefined;
  if (await isDefaultBranch(branchName, repoPath, commandRunner)) return undefined;
  if (!latest.headRefOid) return latest;
  return await branchHasNoWorkBeyond(branchName, latest.headRefOid, repoPath, commandRunner) ? latest : undefined;
}

async function isDefaultBranch(branchName: string, repoPath: string, commandRunner: CommandRunner): Promise<boolean> {
  try {
    const { stdout } = await commandRunner.execFile(
      'git', ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
      repoPath,
      { silent: true },
    );
    const remoteDefault = stdout.trim();
    return remoteDefault !== '' && remoteDefault.slice(remoteDefault.indexOf('/') + 1) === branchName;
  } catch {
    return false;
  }
}

/** True when `branch` is `commit` or an ancestor of it; also true when git cannot tell. */
async function branchHasNoWorkBeyond(branchName: string, commit: string, repoPath: string, commandRunner: CommandRunner): Promise<boolean> {
  try {
    const { exitCode } = await commandRunner.execFile(
      'git', ['merge-base', '--is-ancestor', `refs/heads/${branchName}`, commit],
      repoPath,
      { silent: true, okExitCodes: [1] },
    );
    return exitCode === 0;
  } catch {
    return true;
  }
}
