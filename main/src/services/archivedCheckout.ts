import { promises as fs } from 'fs';
import path from 'path';
import type { CommandRunner } from '../utils/commandRunner';
import { archivePathKey } from './archiveCleanupFilesystem';

type Runner = Pick<CommandRunner, 'execFile'>;
const OPTIONS = { silent: true, timeout: 30_000 };
const root = (paneId: string) => `refs/pane/archived/${paneId}`;

/** What a worktree has checked out: its last commit, and its branch, or null when it is on none. */
export interface Checkout { branch: string | null; commit: string }

/** Read from the repository's own list, which knows it also while the folder is missing. Rejects when git has no record of the worktree. */
async function checkedOut(repository: string, worktreePath: string, runner: Runner): Promise<Checkout> {
  const parent = path.dirname(worktreePath);
  const wanted = new Set([worktreePath, path.join(await fs.realpath(parent).catch(() => parent), path.basename(worktreePath))].map(archivePathKey));
  // Without `-z`, which needs git 2.36.
  const { stdout } = await runner.execFile('git', ['worktree', 'list', '--porcelain'], repository, OPTIONS);
  const record = stdout.split(/\r?\n\r?\n/).map(fields => fields.split(/\r?\n/)).find(([first]) => first?.startsWith('worktree ') && wanted.has(archivePathKey(first.slice('worktree '.length))));
  const commit = record?.find(field => field.startsWith('HEAD '))?.slice('HEAD '.length);
  if (!record || !commit) throw new Error('git has no record of its worktree');
  return { branch: record.find(field => field.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length) ?? null, commit };
}

/**
 * Keeps what a Pane has checked out, for Restore, as one ref in its repository to its last commit:
 * `refs/pane/archived/<pane id>/heads/<branch>`, or `.../detached` when it is on no branch. It names
 * the branch, which need not be the worktree's name, and git keeps the commits it points to even when
 * the branch is deleted. It replaces what the Pane's last archive kept, so ask `keptCommitLoss` first.
 */
export async function rememberCheckout(repository: string, worktreePath: string, paneId: string, runner: Runner): Promise<void> {
  const { branch, commit } = await checkedOut(repository, worktreePath, runner);
  await forgetCheckout(repository, paneId, runner);
  await runner.execFile('git', ['update-ref', `${root(paneId)}/${branch ? `heads/${branch}` : 'detached'}`, commit], repository, OPTIONS);
}

/** What an archived Pane had checked out, or undefined for one archived before Pane kept it. */
export async function rememberedCheckout(repository: string, paneId: string, runner: Runner): Promise<Checkout | undefined> {
  const { stdout } = await runner.execFile('git', ['for-each-ref', '--count=1', '--format=%(refname:lstrip=4) %(objectname)', `${root(paneId)}/`], repository, OPTIONS);
  const match = /^(?:heads\/(.+)|detached) ([0-9a-f]+)$/.exec(stdout.trim());
  return match ? { branch: match[1] ?? null, commit: match[2] } : undefined;
}

export async function forgetCheckout(repository: string, paneId: string, runner: Runner): Promise<void> {
  const { stdout } = await runner.execFile('git', ['for-each-ref', '--format=%(refname)', `${root(paneId)}/`], repository, OPTIONS);
  for (const ref of stdout.split('\n').filter(Boolean)) await runner.execFile('git', ['update-ref', '-d', ref], repository, OPTIONS);
}

const missing = (had: Checkout) => `The last commit it had${had.branch ? ` on “${had.branch}”` : ''} when it was archived, ${had.commit.slice(0, 10)}, isn't in what is checked out now.`;
const giveBranch = (had: Checkout) => `git branch <new name> ${had.commit.slice(0, 10)} gives it a branch.`;

/** Why archiving a restored Pane again would lose the commit `settleCheckout` kept, or undefined when it is somewhere else too. */
export async function keptCommitLoss(repository: string, worktreePath: string, paneId: string, runner: Runner): Promise<string | undefined> {
  const had = await rememberedCheckout(repository, paneId, runner);
  if (!had) return undefined;
  const { stdout: held } = await runner.execFile('git', ['for-each-ref', '--count=1', '--contains', had.commit, 'refs/heads', 'refs/remotes', 'refs/tags'], repository, OPTIONS);
  if (held.trim()) return undefined;
  const { commit } = await checkedOut(repository, worktreePath, runner);
  if (await runner.execFile('git', ['merge-base', '--is-ancestor', had.commit, commit], repository, OPTIONS).then(() => true, () => false)) return undefined;
  return `${missing(had)} Only Pane keeps it, and archiving again deletes it. ${giveBranch(had)}`;
}

/** Forgets a restored Pane's checkout once its worktree has those commits; until then says where they are. */
export async function settleCheckout(repository: string, worktreePath: string, paneId: string, runner: Runner): Promise<string | undefined> {
  const had = await rememberedCheckout(repository, paneId, runner);
  if (!had) return undefined;
  const back = await runner.execFile('git', ['merge-base', '--is-ancestor', had.commit, 'HEAD'], worktreePath, OPTIONS).then(() => true, () => false);
  if (!back) return `${missing(had)} Pane keeps it: ${giveBranch(had)}`;
  await forgetCheckout(repository, paneId, runner);
  return undefined;
}

export async function branchExists(repository: string, branch: string, runner: Runner): Promise<boolean> {
  const { stdout } = await runner.execFile('git', ['for-each-ref', '--format=%(refname)', `refs/heads/${branch}`], repository, OPTIONS);
  return stdout.split('\n').includes(`refs/heads/${branch}`);
}
