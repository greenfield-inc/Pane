import { commandExecutor } from '../utils/commandExecutor';
import type { CommandRunner } from '../utils/commandRunner';
import * as fs from 'fs';
import path from 'path';
import { archivePathKey } from './archiveCleanupFilesystem';
import { WSLContext, linuxToUNCPath } from '../utils/wslUtils';
import type { PathResolver } from '../utils/pathResolver';

/**
 * Optimized git commands using plumbing (low-level) commands
 * These are generally faster than porcelain commands like `git status`
 */

export interface GitIndexStatus {
  hasModified: boolean;
  hasStaged: boolean;
  hasUntracked: boolean;
  hasConflicts: boolean;
  /** The commit checked out; absent when git couldn't answer or the branch has none. */
  head?: string;
}

export interface GitAheadBehind {
  ahead: number;
  behind: number;
}

export interface GitCommitSummary {
  sha: string;
  subject: string;
}

export interface GitDiffStats {
  additions: number;
  deletions: number;
  filesChanged: number;
}

/**
 * Check the directory exists before attempting git operations.
 * This prevents ENOENT errors when worktrees have been deleted (e.g., /tmp cleanup).
 * WSL paths are not visible to Windows fs APIs directly, so check via the UNC mount.
 */
async function directoryExists(cwd: string, wslContext?: WSLContext | null): Promise<boolean> {
  const fsPath = wslContext ? linuxToUNCPath(cwd, wslContext.distribution) : cwd;
  try {
    await fs.promises.access(fsPath, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * What a worktree's changes are, from one `git status`. Pane asks this for every Pane, and on Windows
 * starting a process blocks the main process for tens of milliseconds, so one command does the work of
 * the five plumbing commands (update-index, diff-files, diff-index, ls-files, diff) that also answer it.
 */
export async function fastCheckWorkingDirectory(cwd: string, wslContext?: WSLContext | null): Promise<GitIndexStatus> {
  if (!await directoryExists(cwd, wslContext)) {
    // Directory doesn't exist - return safe defaults
    console.warn(`[GitPlumbing] Directory does not exist: ${cwd}`);
    return {
      hasModified: true,
      hasStaged: true,
      hasUntracked: true,
      hasConflicts: false
    };
  }

  try {
    const { stdout } = await commandExecutor.execFileAsync(
      'git', ['status', '--porcelain=v2', '-z', '--untracked-files=normal', '--ignore-submodules=all', '--no-renames', '--branch', '--no-ahead-behind'],
      // Without the optional lock, git leaves the index alone; a write would wake the file watcher for another refresh.
      { cwd, silent: true, env: { GIT_OPTIONAL_LOCKS: '0' } }, wslContext,
    );
    // Without renames, each entry is one field: "1 XY ..." changed (X staged, Y not), "u ..." conflicted, "? path" untracked.
    const entries = stdout.split('\0');
    const head = entries.find(entry => entry.startsWith('# branch.oid '))?.slice('# branch.oid '.length);
    const changed = entries.filter(entry => entry.startsWith('1 '));
    const hasConflicts = entries.some(entry => entry.startsWith('u '));
    return {
      hasModified: hasConflicts || changed.some(entry => entry[3] !== '.'),
      hasStaged: hasConflicts || changed.some(entry => entry[2] !== '.'),
      hasUntracked: entries.some(entry => entry.startsWith('? ')),
      hasConflicts,
      head: head === '(initial)' ? undefined : head,
    };
  } catch {
    // If any unexpected error, return safe defaults
    return {
      hasModified: true,
      hasStaged: true,
      hasUntracked: true,
      hasConflicts: false
    };
  }
}

/**
 * The text of `<worktreePath>/.git/HEAD` (or of the linked worktree's `gitdir:` target) and the
 * git folder it is in, or undefined on any read error. A WSL worktree and its `gitdir:` target are
 * Linux paths, read through the distribution's Windows share.
 */
async function readGitHead(worktreePath: string, resolver?: PathResolver): Promise<{ gitDir: string; head: string } | undefined> {
  const wsl = resolver?.environment === 'wsl' ? resolver : undefined;
  const paths = wsl ? path.posix : path;
  const readText = (file: string) => fs.promises.readFile(wsl ? wsl.toFileSystem(file) : file, 'utf8');
  const dotGitPath = paths.join(worktreePath, '.git');
  let gitDir = dotGitPath;
  try {
    const pointer = (await readText(dotGitPath)).trim();
    if (!pointer.startsWith('gitdir:')) return undefined;
    const target = pointer.slice('gitdir:'.length).trim();
    if (!target) return undefined;
    gitDir = paths.resolve(worktreePath, target);
  } catch (error) {
    // SAFETY: Node filesystem errors carry the optional errno code.
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== 'EISDIR' && code !== 'EPERM') return undefined;
  }

  try {
    return { gitDir, head: (await readText(paths.join(gitDir, 'HEAD'))).trim() };
  } catch {
    return undefined;
  }
}

/** The checked-out branch, or undefined on a detached HEAD, reftable (`.invalid`) or a read error. */
export async function readBranchFromGitHead(worktreePath: string, resolver?: PathResolver): Promise<string | undefined> {
  const head = (await readGitHead(worktreePath, resolver))?.head;
  if (!head?.startsWith('ref: refs/heads/')) return undefined;
  const branch = head.slice('ref: refs/heads/'.length).trim();
  return !branch || branch === '.invalid' ? undefined : branch;
}

/** The checked-out commit, or undefined when it is not in HEAD or a loose branch file (packed refs, reftable). */
async function readCommitFromGitHead(worktreePath: string): Promise<string | undefined> {
  const found = await readGitHead(worktreePath);
  if (!found) return undefined;
  let commit = found.head;
  if (commit.startsWith('ref: refs/heads/')) {
    // A linked worktree's branches are in the repository's git folder, which `commondir` names.
    const commonDir = await fs.promises.readFile(path.join(found.gitDir, 'commondir'), 'utf8').then(text => text.trim(), () => '.');
    commit = await fs.promises.readFile(path.resolve(found.gitDir, commonDir, commit.slice('ref: '.length)), 'utf8').then(text => text.trim(), () => '');
  }
  return /^[0-9a-f]{40,}$/.test(commit) ? commit : undefined;
}

/** The commit checked out in `cwd`, read from the worktree's git files when they name it and from git otherwise. Rejects when git can't answer. */
export async function currentCommit(cwd: string, runner: Pick<CommandRunner, 'execFile' | 'wslContext'>): Promise<string> {
  const known = runner.wslContext ? undefined : await readCommitFromGitHead(cwd);
  return known ?? (await runner.execFile('git', ['rev-parse', '--verify', 'HEAD'], cwd, { silent: true })).stdout.trim();
}

/**
 * The branch checked out in `cwd`, or '' on a detached HEAD, as `git branch --show-current` prints it.
 * Read from the worktree's HEAD file when it names one, and from git otherwise (a detached HEAD, a
 * folder inside a repository, reftable, WSL without a `resolver`). Rejects when git can't answer.
 */
export async function currentBranch(cwd: string, runner: Pick<CommandRunner, 'execFile' | 'wslContext'>, resolver?: PathResolver): Promise<string> {
  const known = runner.wslContext && !resolver ? undefined : await readBranchFromGitHead(cwd, resolver);
  return known ?? (await runner.execFile('git', ['branch', '--show-current'], cwd, { silent: true })).stdout.trim();
}

/**
 * Get count of commits ahead/behind using rev-list (faster than rev-parse)
 */
export async function fastGetAheadBehind(cwd: string, baseBranch: string, wslContext?: WSLContext | null): Promise<GitAheadBehind> {
  if (!await directoryExists(cwd, wslContext)) {
    console.warn(`[GitPlumbing] Directory does not exist: ${cwd}`);
    return { ahead: 0, behind: 0 };
  }

  try {
    const result = (await commandExecutor.execFileAsync('git', ['rev-list', '--left-right', '--count', '--end-of-options', `${baseBranch}...HEAD`, '--'], { cwd }, wslContext)).stdout.trim();

    const [behind, ahead] = result.split('\t').map(n => parseInt(n, 10));
    return {
      ahead: ahead || 0,
      behind: behind || 0
    };
  } catch {
    return { ahead: 0, behind: 0 };
  }
}

/** Commits reachable from HEAD but from none of `excludeRefs` (refs or rev-list options such as `--remotes`). */
export async function listCommitsAhead(
  cwd: string,
  excludeRefs: string[],
  wslContext?: WSLContext | null,
): Promise<GitCommitSummary[]> {
  if (!await directoryExists(cwd, wslContext)) {
    throw new Error(`Directory does not exist: ${cwd}`);
  }

  const output = (await commandExecutor.execFileAsync(
    'git', ['log', '--format=%H%x00%s', '-z', 'HEAD', '--not', ...excludeRefs, '--'],
    { cwd, silent: true },
    wslContext,
  )).stdout;
  const fields = output.split('\0');
  if (fields.at(-1) === '') fields.pop();
  const commits: GitCommitSummary[] = [];
  for (let index = 0; index < fields.length; index += 2) {
    const sha = fields[index];
    const subject = fields[index + 1];
    if (!sha || subject === undefined) {
      throw new Error(`Could not parse commit evidence against ${excludeRefs.join(' ')}`);
    }
    commits.push({ sha, subject });
  }
  return commits;
}

/**
 * Get statistics about changes (additions/deletions) efficiently
 */
export async function fastGetDiffStats(cwd: string, wslContext?: WSLContext | null): Promise<GitDiffStats> {
  if (!await directoryExists(cwd, wslContext)) {
    console.warn(`[GitPlumbing] Directory does not exist: ${cwd}`);
    return { additions: 0, deletions: 0, filesChanged: 0 };
  }

  try {
    // Use numstat for machine-readable output (faster to parse)
    const result = (await commandExecutor.execFileAsync('git', ['diff', '--numstat', 'HEAD'], { cwd, env: { GIT_OPTIONAL_LOCKS: '0' } }, wslContext)).stdout.trim();

    if (!result) {
      return { additions: 0, deletions: 0, filesChanged: 0 };
    }

    const lines = result.split('\n');
    let additions = 0;
    let deletions = 0;

    for (const line of lines) {
      const [added, deleted] = line.split('\t');
      if (added !== '-') additions += parseInt(added, 10);
      if (deleted !== '-') deletions += parseInt(deleted, 10);
    }

    return {
      additions,
      deletions,
      filesChanged: lines.length
    };
  } catch {
    return { additions: 0, deletions: 0, filesChanged: 0 };
  }
}

type GitRunner = Pick<CommandRunner, 'execFile' | 'wslContext'>;

/** A path in this worktree's own git folder, which goes with the worktree. */
async function ownGitPath(cwd: string, name: string, runner: GitRunner): Promise<string> {
  // Resolved here: `--path-format=absolute` needs git 2.31.
  const { stdout } = await runner.execFile('git', ['rev-parse', '--git-path', name], cwd, { silent: true, timeout: 10_000 });
  return (runner.wslContext ? path.posix : path).resolve(cwd, stdout.trim());
}

/** The git folders of the submodules under `folder`, also of ones whose checkout was removed. */
async function submoduleGitFolders(folder: string, runner: GitRunner): Promise<string[]> {
  if (!await directoryExists(folder, runner.wslContext)) return [];
  const entries = await fs.promises.readdir(runner.wslContext ? linuxToUNCPath(folder, runner.wslContext.distribution) : folder, { withFileTypes: true });
  if (entries.some(entry => entry.name === 'HEAD')) return [folder, ...await submoduleGitFolders(`${folder}/modules`, runner)];
  return (await Promise.all(entries.filter(entry => entry.isDirectory()).map(entry => submoduleGitFolders(`${folder}/${entry.name}`, runner)))).flat();
}

/**
 * What the submodules in this worktree hold that is nowhere else, as a sentence, or undefined. Their
 * history lives in the worktree's own git folder, or in the submodule's folder, and goes with the
 * worktree, and git's checks of the worktree itself leave them out. Rejects when git can't answer.
 */
async function submoduleWork(cwd: string, runner: GitRunner): Promise<string | undefined> {
  const run = async (args: string[], at = cwd) => (await runner.execFile('git', args, at, { silent: true, timeout: 30_000 })).stdout.trim();
  // Commits on any branch, stash or detached HEAD that no remote has.
  const onlyHere = async (args: string[], at?: string) => await run([...args, 'rev-list', '--max-count=1', 'HEAD', '--all', '--not', '--remotes'], at) !== '';
  // Read from the index: `git submodule` fails in a repository with one that .gitmodules doesn't name.
  const { stdout: index } = await runner.execFile('git', ['ls-files', '--stage', '-z'], cwd, { silent: true, timeout: 30_000 });
  for (const entry of index.split('\0')) {
    const name = entry.slice(entry.indexOf('\t') + 1);
    const folder = `${cwd}/${name}`;
    if (!entry.startsWith('160000 ') || !await directoryExists(`${folder}/.git`, runner.wslContext)) continue;
    if (await run(['status', '--porcelain', '--untracked-files=normal'], folder)) return `The git submodule ${name} in it has uncommitted changes.`;
    if (await onlyHere([], folder)) return `Pane can't find the latest commits of the git submodule ${name} in it on a remote.`;
    const inside = await submoduleWork(folder, runner);
    if (inside) return inside;
  }
  for (const folder of await submoduleGitFolders(await ownGitPath(cwd, 'modules', runner), runner)) {
    if (await onlyHere([`--git-dir=${folder}`])) return 'Pane can\'t find the latest commits of a git submodule that was set up in it on a remote.';
  }
  return undefined;
}

/**
 * A file git was told to skip (skip-worktree or assume-unchanged) that was edited all the same, or
 * undefined. Status, `git add` and a snapshot leave such edits out without a word.
 */
async function hiddenEdit(cwd: string, runner: GitRunner): Promise<string | undefined> {
  const { stdout } = await runner.execFile('git', ['ls-files', '-v', '--stage', '-z'], cwd, { silent: true, timeout: 30_000 });
  for (const entry of stdout.split('\0')) {
    const flagged = /^[Sa-z] 100\d+ ([0-9a-f]+) 0\t([\s\S]+)$/.exec(entry);
    // A sparse checkout flags the files it leaves out: nothing there to lose.
    if (!flagged || !await directoryExists(`${cwd}/${flagged[2]}`, runner.wslContext)) continue;
    const same = async (...options: string[]) => (await runner.execFile('git', ['hash-object', ...options, '--', flagged[2]], cwd, { silent: true, timeout: 30_000 })).stdout.trim() === flagged[1];
    // With core.autocrlf, git converts line endings first, so a file committed with Windows ones matches only as it is.
    if (!await same() && !await same('--no-filters')) return flagged[2];
  }
  return undefined;
}

const OPERATIONS = { 'rebase-merge': 'rebase', 'rebase-apply': 'rebase', MERGE_HEAD: 'merge', CHERRY_PICK_HEAD: 'cherry-pick', REVERT_HEAD: 'revert' } as const;

/** Work in this worktree that a move to another computer can't carry, as a sentence with what to do, or undefined. Rejects when git can't answer. */
export async function workMoveLeavesOut(cwd: string, runner: GitRunner): Promise<string | undefined> {
  const submodule = await submoduleWork(cwd, runner);
  if (submodule) return `${submodule} Commit and push there first.`;
  for (const [name, operation] of Object.entries(OPERATIONS)) {
    if (await directoryExists(await ownGitPath(cwd, name, runner), runner.wslContext)) return `A ${operation} is in progress in it. Finish or abort it.`;
  }
  const hidden = await hiddenEdit(cwd, runner);
  if (hidden) return `${hidden} was edited, but git was told to skip it (skip-worktree or assume-unchanged). Undo the edit, or let git see it: git update-index --no-skip-worktree --no-assume-unchanged ${hidden}`;
  const inside = await workInside(cwd, runner);
  return inside && `${inside} Commit it there on a branch, or remove that worktree.`;
}

/** Every worktree git has a record of in this repository, as git writes their paths. */
export async function listWorktreePaths(cwd: string, runner: Pick<CommandRunner, 'execFile'>): Promise<string[]> {
  // Without `-z`, which needs git 2.36.
  const { stdout } = await runner.execFile('git', ['worktree', 'list', '--porcelain'], cwd, { silent: true, timeout: 30_000 });
  return stdout.split(/\r?\n/).filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length));
}

/** Work in one worktree that git's status of it leaves out, as a sentence, or undefined. */
async function gitFolderWork(cwd: string, runner: GitRunner): Promise<string | undefined> {
  const submodule = await submoduleWork(cwd, runner);
  if (submodule) return submodule;
  if (await directoryExists(await ownGitPath(cwd, 'rebase-merge', runner), runner.wslContext) || await directoryExists(await ownGitPath(cwd, 'rebase-apply', runner), runner.wslContext)) {
    return 'A rebase is in progress in it. Archiving ends the rebase and deletes any changes git set aside for it.';
  }
  const hidden = await hiddenEdit(cwd, runner);
  return hidden && `${hidden} was edited, but git was told to skip it, so it doesn't count as a change.`;
}

/** Says so when this worktree is on a commit that no branch or other reference holds. */
async function commitsOnNoBranch(cwd: string, runner: GitRunner): Promise<string | undefined> {
  const run = async (args: string[]) => (await runner.execFile('git', args, cwd, { silent: true, timeout: 30_000 })).stdout.trim();
  // On a branch, the branch holds the commit.
  if (await run(['branch', '--show-current']) || await run(['for-each-ref', '--count=1', '--contains', 'HEAD'])) return undefined;
  return 'Its latest commits are on no branch, so Restore can\'t bring them back.';
}

/** Work in a git worktree inside this one, such as the ones Claude Code makes for its own agents in `.claude/worktrees`, as a sentence, or undefined. */
async function workInside(cwd: string, runner: GitRunner): Promise<string | undefined> {
  const run = async (args: string[], at = cwd) => (await runner.execFile('git', args, at, { silent: true, timeout: 30_000 })).stdout.trim();
  const top = await run(['rev-parse', '--show-toplevel']);
  for (const inside of await listWorktreePaths(cwd, runner)) {
    if (!inside.startsWith(`${top}/`) || !await directoryExists(inside, runner.wslContext)) continue;
    const name = inside.slice(top.length + 1);
    if (await run(['status', '--porcelain', '--untracked-files=normal'], inside)) return `Another git worktree inside it, ${name}, has uncommitted changes.`;
    const work = await gitFolderWork(inside, runner) ?? await commitsOnNoBranch(inside, runner);
    if (work) return `Another git worktree inside it, ${name}, is deleted with it. ${work}`;
  }
  return undefined;
}

/**
 * Why removing this worktree would delete work that Restore can't bring back though its files look
 * clean, as a sentence for the person, or undefined. Rejects when git can't answer. Its commits are
 * safe, on a branch or not: archiving keeps them (archivedCheckout.ts).
 */
export async function workOnlyHere(cwd: string, runner: GitRunner): Promise<string | undefined> {
  return await gitFolderWork(cwd, runner) ?? workInside(cwd, runner);
}

/**
 * Drops git's record of a worktree whose folder is gone, and of the worktrees that were inside it.
 * `git worktree prune` would drop every worktree git can't see right now, such as those on a drive that
 * is unplugged, and break them. A folder that is still there keeps its record: git would delete the folder.
 */
export async function forgetWorktree(worktreePath: string, projectPath: string, runner: Pick<CommandRunner, 'execFile'>): Promise<void> {
  const gone = (folder: string) => fs.promises.lstat(folder).then(() => false, error => error.code === 'ENOENT' || error.code === 'ENOTDIR');
  const forget = async (folder: string) => { await runner.execFile('git', ['worktree', 'remove', '--force', '--', folder], projectPath, { silent: true, timeout: 30_000 }); };
  if (!await gone(worktreePath)) return;
  const parent = path.dirname(worktreePath);
  const inside = archivePathKey(path.join(await fs.promises.realpath(parent).catch(() => parent), path.basename(worktreePath))) + path.sep;
  for (const folder of await listWorktreePaths(projectPath, runner)) {
    if (archivePathKey(folder).startsWith(inside) && await gone(folder)) await forget(folder).catch(error => console.warn(`[GitPlumbing] git kept its record of ${folder}:`, error));
  }
  await forget(worktreePath);
}

/**
 * Untracked files other than agent setup (.codex/, .claude/, .agent-farm/), which agents
 * recreate and which never count as the person's work.
 */
export async function hasUntrackedWork(cwd: string, runner: Pick<CommandRunner, 'execFile'>): Promise<boolean> {
  const { stdout } = await runner.execFile('git', [
    'ls-files', '--others', '--exclude-standard', '-z',
    '--exclude=/.codex/', '--exclude=/.claude/', '--exclude=/.agent-farm/',
  ], cwd, { silent: true, timeout: 10_000 });
  return stdout.length > 0;
}
