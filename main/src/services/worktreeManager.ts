import { appendFile, lstat, mkdir, readFile, realpath, rm, stat } from 'fs/promises';
import path from 'path';
import { withLock } from '../utils/mutex';
import type { ConfigManager } from './configManager';
import type { AnalyticsManager } from './analyticsManager';
import { PathResolver } from '../utils/pathResolver';
import { CommandRunner } from '../utils/commandRunner';
import { commitGitMessage } from '../utils/gitCommit';
import { getGitAttributionEnv } from '../utils/attribution';
import { worktreePoolManager } from './worktreePoolManager';
import { ensureFastGitConfig, forceRemoveWorktree } from './gitPerformanceConfig';
import { currentBranch } from './gitPlumbingCommands';
import { removeWorktreeViaTrash, sweepWorktreeTrash, type WorktreeTrashDeletion } from './worktreeTrash';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { withArchiveRepositoryLock } from './archiveRepositoryLock';
import { describeWorktreeBase, recordProjectFetch, refreshWorktreeBase } from './worktreeBaseRefresh';
import type { RunpanePaneBase } from '../../../shared/types/runpaneOrchestration';
import { preserveAgentLogs } from './archiveRetention';
import { PANE_SCRATCH_FOLDER } from '../../../shared/constants/paneFolders';
import { PaneError, reasonOf } from '../../../shared/paneError';

type WorktreeAuditSource = 'session-delete' | 'project-delete' | 'create-cleanup';

/** A big repository on a busy computer needs minutes to check out; the file copy after it gets as long. */
const CHECKOUT_TIMEOUT_MS = 600_000;

const folderStillOnDisk = (folder: string): Promise<boolean> => lstat(folder).then(() => true, () => false);

/**
 * This route serves projects inside WSL and project deletion, where nothing
 * later removes a leftover: Machine health only shows such a folder. So the
 * next step is the person's.
 */
function worktreeNotRemoved(worktreePath: string): PaneError {
  return new PaneError('ERR_WORKTREE_NOT_REMOVED', `Git no longer has a worktree at ${worktreePath}, but the folder is still on disk.`,
    'Close any program using the folder, then delete the folder yourself. Pane will not remove it later.');
}

interface WorktreeEntry {
  path: string;
  branch?: string;
}

export interface WorktreeAuditContext {
  source: WorktreeAuditSource;
  sessionId?: string;
  projectId?: number;
}

interface WorktreeAuditDetails {
  source?: WorktreeAuditSource;
  sessionId?: string;
  projectId?: number;
  projectPath?: string;
  worktreeName?: string;
  worktreePath?: string;
  reason?: string;
}

function formatWorktreeAuditDetails(details: WorktreeAuditDetails): string {
  return Object.entries(details)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${JSON.stringify(String(value))}`)
    .join(' ');
}

function logWorktreeAudit(phase: string, details: WorktreeAuditDetails): void {
  console.log(`[WorktreeAudit] ${phase} ${formatWorktreeAuditDetails(details)}`);
}

const commandErrorSchema = boundary.object({
  message: boundary.optional(boundary.string),
  stderr: boundary.optional(boundary.string),
  stdout: boundary.optional(boundary.string),
});

class GitOperationError extends Error {
  gitCommand?: string;
  gitCommands?: string[];
  gitOutput?: string;
  workingDirectory?: string;
  projectPath?: string;
  originalError?: { message?: string; stderr?: string; stdout?: string };
}

export interface RebaseConflictCheck {
  hasConflicts: boolean;
  conflictingFiles?: string[];
  conflictingCommits?: { ours: string[]; theirs: string[] };
  canAutoMerge?: boolean;
}

// Interface for raw commit data
interface RawCommitData {
  hash: string;
  message: string;
  date: string | Date;
  author?: string;
  additions?: number;
  deletions?: number;
  filesChanged?: number;
}

/**
 * Detects baseBranch and baseCommit for a project directory from git.
 * Optionally checks out a specified branch first.
 */
export async function detectGitBase(
  projectPath: string,
  commandRunner: CommandRunner,
  baseBranch?: string,
  checkout?: boolean
): Promise<{ baseBranch: string | undefined; baseCommit: string | undefined }> {
  let actualBaseBranch: string | undefined;
  let baseCommit: string | undefined;

  if (baseBranch) {
    actualBaseBranch = baseBranch;
    if (checkout) {
      // Determine if baseBranch is a remote ref by checking against actual git remotes
      let isRemoteBranch = false;
      let remotePrefix = '';
      try {
        const { stdout } = await commandRunner.execFile('git', ['remote'], projectPath);
        const remotes = stdout.trim().split('\n').filter(Boolean);
        for (const remote of remotes) {
          if (baseBranch.startsWith(`${remote}/`)) {
            isRemoteBranch = true;
            remotePrefix = `${remote}/`;
            break;
          }
        }
      } catch {
        // If we can't list remotes, fall back to treating it as a local branch
      }

      const branchName = isRemoteBranch ? baseBranch.slice(remotePrefix.length) : baseBranch;
      await commandRunner.execFile('git', ['check-ref-format', '--branch', branchName], projectPath);
      try {
        await commandRunner.execFile('git', ['checkout', branchName], projectPath);
      } catch {
        // Local branch may not exist yet — create it tracking the remote
        if (isRemoteBranch) {
          await commandRunner.execFile(
            'git', ['checkout', '-b', branchName, '--track', baseBranch],
            projectPath
          );
        } else {
          throw new Error(`Failed to checkout branch '${branchName}'`);
        }
      }
    }
  } else {
    // Detect current branch's remote tracking ref
    try {
      const localBranch = (await commandRunner.execFile('git', ['branch', '--show-current'], projectPath)).stdout.trim();
      if (localBranch) {
        const remoteRef = `origin/${localBranch}`;
        try {
          await commandRunner.execFile('git', ['rev-parse', '--verify', '--end-of-options', remoteRef], projectPath);
          actualBaseBranch = remoteRef;
        } catch {
          // No remote tracking branch — leave undefined
        }
      }
    } catch {
      // Leave undefined if git commands fail
    }
  }

  try {
    const commitRef = actualBaseBranch || 'HEAD';
    baseCommit = (await commandRunner.execFile('git', ['rev-parse', '--verify', '--end-of-options', commitRef], projectPath)).stdout.trim();
  } catch {
    // Leave undefined if git commands fail
  }

  return { baseBranch: actualBaseBranch, baseCommit };
}

/**
 * Resolve a stable integration ref when callers do not choose a base branch.
 * The project checkout may be on an unrelated feature branch, so HEAD is only
 * safe as a final fallback for repositories without a conventional base ref.
 */
export async function resolveDefaultWorktreeBase(
  projectPath: string,
  commandRunner: CommandRunner,
): Promise<string> {
  try {
    const { stdout } = await commandRunner.execFile(
      'git', ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
      projectPath,
    );
    const remoteDefault = stdout.trim();
    if (remoteDefault) {
      await commandRunner.execFile(
        'git', ['rev-parse', '--verify', '--end-of-options', `${remoteDefault}^{commit}`],
        projectPath,
      );
      return remoteDefault;
    }
  } catch {
    // Fall through to common remote and local integration branches.
  }

  for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
    try {
      await commandRunner.execFile(
        'git', ['rev-parse', '--verify', '--end-of-options', `${candidate}^{commit}`],
        projectPath,
      );
      return candidate;
    } catch {
      // Try the next conventional integration ref.
    }
  }

  return 'HEAD';
}

// Worktree commands still run through a shell, so a requested branch keeps to
// characters that need no quoting on top of Git's own ref-name rules.
const REQUESTED_BRANCH_PATTERN = /^[A-Za-z0-9._/+,=@%-]+$/;

/** Checks that a requested branch name is one Git takes (`git check-ref-format --branch`), and says whether the branch exists. */
export async function requestedBranchExists(
  projectPath: string,
  branchName: string,
  commandRunner: CommandRunner,
): Promise<boolean> {
  if (!branchName || branchName.trim() !== branchName) {
    throw new Error(`Invalid branch name '${branchName}': it must be non-empty with no surrounding whitespace.`);
  }
  if (!REQUESTED_BRANCH_PATTERN.test(branchName) || branchName.startsWith('-')) {
    throw new Error(`Invalid branch name '${branchName}': use letters, digits, and . _ / + , = @ % -.`);
  }
  try {
    await commandRunner.execFile('git', ['check-ref-format', '--branch', branchName], projectPath);
  } catch {
    throw new Error(`Invalid branch name '${branchName}': git check-ref-format --branch rejected it.`);
  }
  try {
    await commandRunner.execFile('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], projectPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks a caller-requested branch name before a worktree is created on it.
 * The name must be a valid new branch that does not exist yet; Pane never renames
 * or reuses a branch that was asked for by name. Returns the name exactly as requested.
 */
export async function assertNewBranchName(
  projectPath: string,
  branchName: string,
  commandRunner: CommandRunner,
): Promise<string> {
  if (await requestedBranchExists(projectPath, branchName, commandRunner)) {
    throw new Error(`Branch '${branchName}' already exists. Choose a new --branch name, or adopt an existing worktree with \`runpane panes adopt\`.`);
  }
  return branchName;
}

export class WorktreeManager {
  private projectsCache: Map<string, { baseDir: string }> = new Map();
  private archivePathGuard?: (target: string) => Promise<void>;

  setArchivePathGuard(guard: (target: string) => Promise<void>): void {
    this.archivePathGuard = guard;
  }

  constructor(
    private configManager?: ConfigManager,
    private analyticsManager?: AnalyticsManager
  ) {
    // No longer initialized with a single repo path
  }

  private getProjectPaths(projectPath: string, worktreeFolder: string | undefined, pathResolver: PathResolver) {
    const cacheKey = `${projectPath}:${worktreeFolder || 'worktrees'}`;
    if (!this.projectsCache.has(cacheKey)) {
      const folderName = worktreeFolder || 'worktrees';
      let baseDir: string;

      // Check if worktreeFolder is an absolute path
      if (worktreeFolder && (worktreeFolder.startsWith('/') || worktreeFolder.includes(':'))) {
        baseDir = worktreeFolder;
      } else {
        baseDir = pathResolver.join(projectPath, folderName);
      }

      this.projectsCache.set(cacheKey, { baseDir });
    }
    return this.projectsCache.get(cacheKey)!;
  }

  async initializeProject(projectPath: string, worktreeFolder: string | undefined, pathResolver: PathResolver, commandRunner: CommandRunner): Promise<void> {
    const { baseDir } = this.getProjectPaths(projectPath, worktreeFolder, pathResolver);
    void ensureFastGitConfig(projectPath, commandRunner);
    // Finish deleting worktrees that an earlier run moved to the trash.
    void sweepWorktreeTrash(projectPath, pathResolver, commandRunner);
    try {
      await mkdir(pathResolver.toFileSystem(baseDir), { recursive: true });
    } catch (error) {
      console.error('Failed to create worktrees directory:', error);
    }
    await this.excludeWorktreeFolder(projectPath, worktreeFolder, pathResolver, commandRunner);
  }

  /**
   * Hides the worktree folder from the main checkout's `git status` with a
   * line in the repository's `info/exclude`, never a tracked `.gitignore`.
   * Only an existing folder inside the checkout needs it. Best effort: a
   * failure only leaves the folder visible as untracked.
   */
  async excludeWorktreeFolder(projectPath: string, worktreeFolder: string | undefined, pathResolver: PathResolver, commandRunner: CommandRunner): Promise<void> {
    const { baseDir } = this.getProjectPaths(projectPath, worktreeFolder, pathResolver);
    try {
      if (!(await stat(pathResolver.toFileSystem(baseDir)).catch(() => undefined))?.isDirectory()) return;
      const { stdout } = await commandRunner.execFile('git', ['rev-parse', '--show-toplevel', '--git-path', 'info/exclude'], projectPath, { silent: true });
      const [top, excludePath] = stdout.split(/\r?\n/u);
      if (!top || !excludePath) return;
      const [topDir, folder] = await Promise.all([top, baseDir].map(dir => realpath(pathResolver.toFileSystem(dir)).catch(() => pathResolver.toFileSystem(dir))));
      // Only Windows paths use a backslash as a separator; elsewhere it is a filename character.
      const relative = pathResolver.environment === 'windows'
        ? pathResolver.relative(topDir, folder).replace(/\\/gu, '/')
        : pathResolver.relative(topDir, folder);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return;
      // Escape ignore-pattern characters so the folder name matches literally.
      const line = `/${relative.replace(/[\\*?[\]]/gu, '\\$&').replace(/ $/u, '\\ ')}/`;
      const exclude = pathResolver.toFileSystem(path.posix.isAbsolute(excludePath) || path.isAbsolute(excludePath) ? excludePath : pathResolver.join(projectPath, excludePath));
      const current = await readFile(exclude, 'utf8').catch(() => '');
      if (current.split(/\r?\n/u).includes(line)) return;
      await mkdir(path.dirname(exclude), { recursive: true });
      await appendFile(exclude, `${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`);
    } catch (error) {
      console.warn(`[WorktreeManager] Could not exclude ${baseDir} from git status:`, error);
    }
  }

  getWorktreePath(projectPath: string, name: string, worktreeFolder: string | undefined, pathResolver: PathResolver): string {
    return pathResolver.join(this.getProjectPaths(projectPath, worktreeFolder, pathResolver).baseDir, name);
  }

  /** With `detachedAt`, the worktree is on that commit and no branch. */
  async createWorktree(projectPath: string, name: string, branch: string | undefined, baseBranch: string | undefined, worktreeFolder: string | undefined, pathResolver: PathResolver, commandRunner: CommandRunner, detachedAt?: string): Promise<{ worktreePath: string; baseCommit: string; baseBranch: string }> {
    return await withArchiveRepositoryLock(projectPath, commandRunner, () => withLock(`worktree-create-${projectPath}-${name}`, async () => {

      const worktreePath = this.getWorktreePath(projectPath, name, worktreeFolder, pathResolver);
      await this.archivePathGuard?.(pathResolver.toFileSystem(worktreePath));
      const branchName = branch || name;
    

    try {
      // First check if this is a git repository
      try {
        await commandRunner.execFile('git', ['rev-parse', '--is-inside-work-tree'], projectPath);
      } catch {
        // Initialize git repository
        await commandRunner.execFile('git', ['init'], projectPath);
      }

      // Clean up any existing worktree directory first
      try {
        // Use cross-platform approach without shell redirection
        try {
          logWorktreeAudit('remove_requested', {
            source: 'create-cleanup',
            projectPath,
            worktreeName: name,
            worktreePath,
          });
          logWorktreeAudit('remove_started', {
            source: 'create-cleanup',
            projectPath,
            worktreeName: name,
            worktreePath,
          });
          await forceRemoveWorktree(worktreePath, projectPath, commandRunner);
          logWorktreeAudit('remove_succeeded', {
            source: 'create-cleanup',
            projectPath,
            worktreeName: name,
            worktreePath,
          });
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          logWorktreeAudit('remove_skipped', {
            source: 'create-cleanup',
            projectPath,
            worktreeName: name,
            worktreePath,
            reason: errorMessage,
          });
          // Ignore cleanup errors
        }
      } catch {
        // Ignore cleanup errors
      }

      // Check if the repository has any commits
      try {
        await commandRunner.execFile('git', ['rev-parse', 'HEAD'], projectPath);
      } catch {
        // Repository has no commits yet, create initial commit
        // Use cross-platform approach without shell operators
        try {
          await commandRunner.execFile('git', ['add', '-A'], projectPath);
        } catch {
          // Ignore add errors (no files to add)
        }
        await commandRunner.execFile('git', ['commit', '-m', 'Initial commit', '--allow-empty'], projectPath, { env: getGitAttributionEnv(this.configManager?.getConfig()) });
      }

      await ensureFastGitConfig(projectPath, commandRunner);

      // Check if branch already exists
      let branchExists = false;
      try {
        await commandRunner.execFile('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], projectPath);
        branchExists = true;
      } catch {
        // Branch doesn't exist, will create it
      }

      // Capture the base commit before creating worktree
      let baseCommit: string;
      let actualBaseBranch: string;

      if (detachedAt) {
        await commandRunner.execFile('git', ['worktree', 'add', '--detach', '--', worktreePath, detachedAt], projectPath, { timeout: 60000 });
        baseCommit = detachedAt;
        actualBaseBranch = baseBranch || 'HEAD';
      } else if (branchExists) {
        // Use existing branch
        await this.checkOutWorktree(projectPath, worktreePath, branchName, undefined, pathResolver, commandRunner);

        // Get the commit this branch is based on
        baseCommit = (await commandRunner.execFile('git', ['rev-parse', '--verify', '--end-of-options', branchName], projectPath)).stdout.trim();
        actualBaseBranch = branchName;
      } else {
        // Create new branch from specified base branch (or current HEAD if not specified)
        const baseRef = baseBranch || 'HEAD';
        actualBaseBranch = baseBranch || 'HEAD';

        // Verify that the base branch exists if specified
        if (baseBranch) {
          try {
            // Use git rev-parse which works for both local and remote refs
            await commandRunner.execFile('git', ['rev-parse', '--verify', '--end-of-options', baseBranch], projectPath);
          } catch {
            throw new Error(`Base branch '${baseBranch}' does not exist`);
          }
        }

        // Capture the base commit before creating the worktree
        baseCommit = (await commandRunner.execFile('git', ['rev-parse', '--verify', '--end-of-options', baseRef], projectPath)).stdout.trim();

        // A workspace branch must not inherit the base branch's upstream.
        // Made on its own, so a failed checkout knows the branch is this attempt's to delete.
        await commandRunner.execFile('git', ['branch', '--no-track', '--', branchName, baseRef], projectPath);
        await this.checkOutWorktree(projectPath, worktreePath, branchName, baseCommit, pathResolver, commandRunner);
      }
      
      console.log(`[WorktreeManager] Worktree created successfully at: ${worktreePath}`);
      await this.excludeWorktreeFolder(projectPath, worktreeFolder, pathResolver, commandRunner);

      // Track worktree creation
      if (this.analyticsManager) {
        this.analyticsManager.track('git_worktree_created', {
          branch_existed: branchExists
        });
      }

      return { worktreePath, baseCommit, baseBranch: actualBaseBranch };
      } catch (error) {
        console.error(`[WorktreeManager] Failed to create worktree:`, error);
        if (error instanceof PaneError) throw error;
        throw new Error(`Failed to create worktree: ${error instanceof Error ? error.message : String(error)}`);
      }
    }));
  }

  /**
   * `git worktree add` for a branch that exists. A failure leaves nothing that
   * blocks another try with the same name: the folder goes unless it was there
   * before, and so does the branch when `newBranchAt` says this attempt made it
   * at that commit and it still points there.
   */
  private async checkOutWorktree(projectPath: string, worktreePath: string, branchName: string, newBranchAt: string | undefined, pathResolver: PathResolver, commandRunner: CommandRunner): Promise<void> {
    const folder = pathResolver.toFileSystem(worktreePath);
    const folderWasThere = await folderStillOnDisk(folder);
    try {
      // Quiet: git otherwise writes a progress line per percent, and they all end up in the error.
      await commandRunner.execFile('git', ['worktree', 'add', '--quiet', '--', worktreePath, branchName], projectPath, { timeout: CHECKOUT_TIMEOUT_MS });
    } catch (error) {
      const warn = (cause: Error) => console.warn(`[WorktreeManager] Cleaning up after a failed checkout of ${worktreePath}:`, cause);
      if (!folderWasThere) {
        await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(warn);
        // Forced twice: a checkout that was stopped leaves its registration locked. Git may have removed it already.
        await commandRunner.execFile('git', ['worktree', 'remove', '--force', '--force', '--', worktreePath], projectPath, { silent: true }).catch(warn);
      }
      if (newBranchAt) {
        await commandRunner.execFile('git', ['update-ref', '-d', `refs/heads/${branchName}`, `${newBranchAt}^{commit}`], projectPath).catch(warn);
      }
      // SAFETY: execFile rejects with Node's error, which has `killed` when its timeout stopped the program.
      if ((error as { killed?: boolean }).killed) {
        throw new PaneError('ERR_WORKTREE_CHECKOUT_TIMEOUT',
          `Checking out this repository's files took longer than ${CHECKOUT_TIMEOUT_MS / 60_000} minutes, so Pane stopped it; try again when the computer is less busy.`);
      }
      throw error;
    }
  }

  /**
   * Resolves the working directory for a session. When useWorktree is true, creates
   * an isolated git worktree. When false, uses the project directory directly and
   * optionally checks out the specified branch.
   *
   * `branchName` names the new worktree branch exactly (for example
   * `agents/w5a`); it must not exist yet, unless `existingBranch` asks for a
   * worktree on it as it is. Without it the branch is the worktree name.
   *
   * A remote-tracking base is fetched first (capped, outside the repository
   * lock), so the worktree starts at the remote's tip. If that fails the
   * worktree starts from the local ref and `base.notice` says so.
   */
  async resolveWorkingDirectory(
    projectPath: string,
    worktreeName: string,
    baseBranch: string | undefined,
    useWorktree: boolean,
    worktreeFolder: string | undefined,
    pathResolver: PathResolver,
    commandRunner: CommandRunner,
    options: { branchName?: string; existingBranch?: boolean } = {},
  ): Promise<{ worktreePath: string; baseCommit: string | undefined; baseBranch: string | undefined; base?: RunpanePaneBase }> {
    if (!useWorktree && options.branchName) {
      throw new Error('A branch name can only be requested for a Pane with its own worktree.');
    }
    if (useWorktree) {
      if (options.existingBranch && options.branchName) {
        return this.createWorktree(projectPath, worktreeName, options.branchName, undefined, worktreeFolder, pathResolver, commandRunner);
      }
      const requestedBranch = options.branchName
        ? await assertNewBranchName(projectPath, options.branchName, commandRunner)
        : undefined;
      const effectiveBase = baseBranch || await resolveDefaultWorktreeBase(projectPath, commandRunner);
      const refresh = await refreshWorktreeBase(projectPath, effectiveBase, commandRunner);
      if (refresh.status === 'failed') {
        console.warn(`[WorktreeManager] Could not refresh ${effectiveBase} for ${projectPath}; creating from the local ref: ${refresh.reason}`);
      }

      // Try claiming a pre-created reserve worktree for instant creation
      try {
        const branchName = requestedBranch ?? worktreeName;
        const claimed = await withArchiveRepositoryLock(projectPath, commandRunner, async () => {
          const target = this.getWorktreePath(projectPath, worktreeName, worktreeFolder, pathResolver);
          await this.archivePathGuard?.(pathResolver.toFileSystem(target));
          return worktreePoolManager.claimReserve(
            projectPath,
            effectiveBase,
            worktreeName,
            branchName,
            worktreeFolder,
            pathResolver,
            commandRunner
          );
        });
        if (claimed) {
          // Detect base commit from the claimed worktree
          const { baseCommit } = await detectGitBase(claimed.worktreePath, commandRunner);
          await this.excludeWorktreeFolder(projectPath, worktreeFolder, pathResolver, commandRunner);
          return { worktreePath: claimed.worktreePath, baseCommit, baseBranch: effectiveBase, base: describeWorktreeBase(refresh, baseCommit) };
        }
      } catch (error) {
        console.warn('[WorktreeManager] Pool claim failed, falling back to fresh worktree:', error);
      }

      // Fall back to standard worktree creation
      const result = await this.createWorktree(projectPath, worktreeName, requestedBranch, effectiveBase, worktreeFolder, pathResolver, commandRunner);

      // Trigger background replenishment after successful creation
      worktreePoolManager.replenishInBackground(projectPath, effectiveBase, worktreeFolder, pathResolver, commandRunner);

      return { ...result, base: describeWorktreeBase(refresh, result.baseCommit) };
    }

    // Run directly in the project directory
    const { baseBranch: detectedBranch, baseCommit } = await detectGitBase(projectPath, commandRunner, baseBranch, true);
    return { worktreePath: projectPath, baseCommit, baseBranch: detectedBranch };
  }

  /**
   * Pre-creates a reserve worktree under the base a create with no `--base`
   * resolves to, so the first create after startup can claim it.
   */
  async seedReserve(projectPath: string, worktreeFolder: string | undefined, pathResolver: PathResolver, commandRunner: CommandRunner): Promise<void> {
    const base = await resolveDefaultWorktreeBase(projectPath, commandRunner);
    await worktreePoolManager.createReserve(projectPath, base, worktreeFolder, pathResolver, commandRunner);
    await this.excludeWorktreeFolder(projectPath, worktreeFolder, pathResolver, commandRunner);
  }

  async removeWorktree(projectPath: string, name: string, worktreeFolder: string | undefined, sessionCreatedAt: Date | undefined, pathResolver: PathResolver, commandRunner: CommandRunner, auditContext?: WorktreeAuditContext): Promise<WorktreeTrashDeletion> {
    const { baseDir } = this.getProjectPaths(projectPath, worktreeFolder, pathResolver);
    return this.removeWorktreeAtPath(projectPath, pathResolver.join(baseDir, name), sessionCreatedAt, pathResolver, commandRunner, auditContext);
  }

  /**
   * Removes the linked worktree at `worktreePath`, keeping its branch. Large
   * worktrees finish deleting in the background (`pending`). Adopted worktrees
   * can live outside the project's worktree folder, so callers pass the
   * stored path rather than a name.
   */
  async removeWorktreeAtPath(projectPath: string, worktreePath: string, sessionCreatedAt: Date | undefined, pathResolver: PathResolver, commandRunner: CommandRunner, auditContext?: WorktreeAuditContext): Promise<WorktreeTrashDeletion> {
    return await withArchiveRepositoryLock(projectPath, commandRunner, () => withLock(`worktree-remove-${projectPath}-${worktreePath}`, async () => {
      await this.archivePathGuard?.(pathResolver.toFileSystem(worktreePath));
      const auditDetails = {
        source: auditContext?.source,
        sessionId: auditContext?.sessionId,
        projectId: auditContext?.projectId,
        projectPath,
        worktreeName: worktreePath.replace(/\\/g, '/').split('/').pop(),
        worktreePath,
      };

      try {
        logWorktreeAudit('remove_started', auditDetails);
        // An agent run with its home in the scratch folder (an isolated QA instance) leaves logs there.
        const scratch = path.join(pathResolver.toFileSystem(worktreePath), ...PANE_SCRATCH_FOLDER.split('/'));
        // A failed move stops the removal, so the logs are never deleted with the worktree.
        try {
          await preserveAgentLogs(pathResolver.toFileSystem(worktreePath), scratch, auditContext?.sessionId ?? path.basename(worktreePath));
        } catch (error) {
          throw new PaneError('ERR_AGENT_LOGS_NOT_MOVED', `Could not move the agent logs out of ${scratch}: ${reasonOf(error)}. The worktree was not deleted.`, 'Close any program using those files, then try again.');
        }
        const outcome = await removeWorktreeViaTrash(worktreePath, projectPath, pathResolver, commandRunner, {
          label: auditContext?.sessionId,
        });
        // Removal is reported only once the folder has really left its path: git can drop its record
        // of a worktree and still leave files behind (a long path, a file something holds open).
        if (await folderStillOnDisk(pathResolver.toFileSystem(worktreePath))) throw worktreeNotRemoved(worktreePath);
        logWorktreeAudit('remove_succeeded', { ...auditDetails, reason: outcome });

        // Track worktree cleanup
        if (this.analyticsManager && sessionCreatedAt) {
          const sessionAgeDays = Math.floor((Date.now() - sessionCreatedAt.getTime()) / (1000 * 60 * 60 * 24));
          this.analyticsManager.track('git_worktree_cleaned', {
            session_age_days: sessionAgeDays
          });
        }
        return outcome;
      } catch (error: unknown) {
        const err = decodeBoundary(error, commandErrorSchema);
        const errorMessage = err.stderr || err.stdout || err.message || String(err);

        // If the worktree is not found, that's okay - it might have been manually deleted
        if (errorMessage.includes('is not a working tree') ||
            errorMessage.includes('does not exist') ||
            errorMessage.includes('No such file or directory')) {
          // Git having no record of it says nothing about the folder: an earlier failed removal
          // leaves exactly this, a folder git has forgotten. Only a folder that is gone is done.
          if (await folderStillOnDisk(pathResolver.toFileSystem(worktreePath))) {
            logWorktreeAudit('remove_failed', { ...auditDetails, reason: `${errorMessage}; the folder is still on disk` });
            throw worktreeNotRemoved(worktreePath);
          }
          logWorktreeAudit('remove_skipped', {
            ...auditDetails,
            reason: errorMessage,
          });
          return 'done';
        }

        logWorktreeAudit('remove_failed', {
          ...auditDetails,
          reason: errorMessage,
        });

        // A PaneError already says what happened and what to do next; keep its code.
        if (error instanceof PaneError) throw error;
        throw new Error(`Failed to remove worktree: ${errorMessage}`);
      }
    }));
  }

  async listWorktrees(projectPath: string, commandRunner: CommandRunner): Promise<WorktreeEntry[]> {
    try {
      const { stdout } = await commandRunner.execAsync(`git worktree list --porcelain`, projectPath);
      
      const worktrees: WorktreeEntry[] = [];
      const lines = stdout.split('\n');
      
      let currentWorktree: Partial<WorktreeEntry> = {};
      
      for (const line of lines) {
        if (line.startsWith('worktree ')) {
          if (currentWorktree.path) {
            worktrees.push({ ...currentWorktree, path: currentWorktree.path });
          }
          currentWorktree = { path: line.substring(9) };
        } else if (line.startsWith('branch ')) {
          currentWorktree.branch = line.substring(7).replace('refs/heads/', '');
        }
      }
      
      if (currentWorktree.path) {
        worktrees.push({ ...currentWorktree, path: currentWorktree.path });
      }
      
      return worktrees;
    } catch (error) {
      throw new Error(`Failed to list worktrees: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async listBranches(projectPath: string, commandRunner: CommandRunner): Promise<Array<{ name: string; isCurrent: boolean; hasWorktree: boolean; isRemote: boolean }>> {
    try {
      // Fetch latest from all remotes (silent, catch errors)
      try {
        await commandRunner.execAsync(`git fetch --all --prune`, projectPath, { timeout: 30000 });
        recordProjectFetch(projectPath);
      } catch {
        // Ignore fetch errors - user may be offline
      }

      // Get all local branches
      const { stdout: localOutput } = await commandRunner.execAsync(`git branch`, projectPath);

      // Get remote branches
      let remoteOutput = '';
      try {
        const result = await commandRunner.execAsync(`git branch -r`, projectPath);
        remoteOutput = result.stdout;
      } catch {
        // Ignore remote branch errors - repo may not have remotes
      }

      // Get all worktrees to identify which branches have worktrees
      const worktrees = await this.listWorktrees(projectPath, commandRunner);
      const worktreeBranches = new Set(worktrees.flatMap(w => w.branch ? [w.branch] : []));

      // Parse local branches
      const localBranches: Array<{ name: string; isCurrent: boolean; hasWorktree: boolean; isRemote: boolean }> = [];
      const localLines = localOutput.split('\n').filter(line => line.trim());

      for (const line of localLines) {
        const isCurrent = line.startsWith('*');
        // Remove leading *, +, and spaces. The + indicates uncommitted changes
        const name = line.replace(/^[*+]?\s*[+]?\s*/, '').trim();
        if (name) {
          localBranches.push({
            name,
            isCurrent,
            hasWorktree: worktreeBranches.has(name),
            isRemote: false
          });
        }
      }

      // Parse remote branches
      const remoteBranches: Array<{ name: string; isCurrent: boolean; hasWorktree: boolean; isRemote: boolean }> = remoteOutput
        .split('\n')
        .map(line => line.trim())
        .filter(line => line && !line.includes('HEAD ->')) // Filter out "HEAD -> origin/main"
        .map(name => ({
          name,
          isCurrent: false,
          hasWorktree: false, // Remote branches never have worktrees directly
          isRemote: true
        }));

      // Sort: remotes first (alphabetically), then locals (worktrees first, then alphabetically)
      return [
        ...remoteBranches.sort((a, b) => a.name.localeCompare(b.name)),
        ...localBranches.sort((a, b) => {
          if (a.hasWorktree !== b.hasWorktree) return a.hasWorktree ? -1 : 1;
          return a.name.localeCompare(b.name);
        })
      ];
    } catch (error) {
      console.error(`[WorktreeManager] Error listing branches:`, error);
      return [];
    }
  }

  /**
   * Return the ref a session's diff/status should be compared against.
   *
   * Source of truth: session.baseBranch — the ref the user picked at creation.
   * For legacy worktree sessions where baseBranch is null/empty/the literal
   * "HEAD", prefer the recorded fork commit, then the remote default branch.
   * The project root may currently be on an unrelated feature branch, which
   * would produce incorrect diffs.
   * Main-repo sessions preserve the current-branch origin fallback.
   *
   * The returned ref is a raw branch name (`main`, `my-feature`), remote ref
   * (`origin/main`, `origin/staging`), or recorded commit SHA. Pass it directly
   * to git diff / git log / git rev-list. DO NOT prepend `origin/`.
   *
   * Use this for READ operations (diff, log, rev-list, status). For WRITE
   * operations that need to `git checkout` the integration target (squash/
   * merge to main), use getSessionLocalBaseBranch instead — checking out a
   * remote ref like `origin/main` puts the project repo in detached HEAD.
   */
  async getSessionComparisonBranch(
    session: { baseBranch?: string; baseCommit?: string; isMainRepo?: boolean; worktreePath?: string },
    ctx: { project: { path: string }; commandRunner: CommandRunner },
  ): Promise<string> {
    // Treat the literal "HEAD" placeholder as missing — createWorktree
    // stores it when the user doesn't pick a base branch, and using it as
    // a comparison ref collapses every diff to HEAD..HEAD (empty).
    if (session.baseBranch && session.baseBranch !== 'HEAD') {
      // Guard against the degenerate case where the stored base IS the
      // worktree's own branch. This happens for sessions created on an
      // EXISTING branch (createWorktree's branchExists path stores the
      // branch name as actualBaseBranch). Comparing the branch to itself
      // makes ${base}..HEAD empty and write ops try to merge into the
      // checked-out branch. Fall through to legacy behavior in that case.
      if (session.worktreePath) {
        try {
          if (await currentBranch(session.worktreePath, ctx.commandRunner) !== session.baseBranch) {
            return session.baseBranch; // user-chosen, stable, the right answer
          }
          // Falls through to the legacy fallback path below.
        } catch {
          // Worktree query failed — trust the stored value, it's the best we have.
          return session.baseBranch;
        }
      } else {
        return session.baseBranch;
      }
    }

    // Legacy sessions still record the commit they started from. Prefer that
    // immutable boundary over a branch ref that may be behind local commits
    // which existed before Pane created the worktree.
    if (!session.isMainRepo && session.baseCommit) {
      return session.baseCommit;
    }

    if (!session.isMainRepo && session.worktreePath) {
      try {
        const { stdout } = await ctx.commandRunner.execAsync(
          'git symbolic-ref --quiet --short refs/remotes/origin/HEAD',
          session.worktreePath,
        );
        const remoteDefaultBranch = stdout.trim();
        if (remoteDefaultBranch) {
          return remoteDefaultBranch;
        }
      } catch {
        // Fall through for repositories without an origin/HEAD symbolic ref.
      }
    }

    // Legacy / unspecified / degenerate fallback path.
    const fallback = await this.getProjectMainBranch(ctx.project.path, ctx.commandRunner);

    if (session.isMainRepo && session.worktreePath) {
      // Preserve existing isMainRepo behavior: prefer origin/<branch> if present.
      const origin = await this.getOriginBranch(session.worktreePath, fallback, ctx.commandRunner);
      return origin || fallback;
    }

    return fallback;
  }

  /**
   * Return the LOCAL branch name to use as the integration target for write
   * operations (squash-and-merge to main, merge to main). Unlike
   * getSessionComparisonBranch, this strips a remote prefix when present so
   * the result can be safely passed to `git checkout` in the project repo
   * without producing detached HEAD.
   *
   * - `origin/main`     → `main`
   * - `origin/staging`  → `staging`
   * - `my-feature`      → `my-feature`
   * - `HEAD` / null     → falls back to project root's current branch
   *
   * If the local branch does not yet exist, the caller is responsible for
   * creating it (e.g. via `git checkout -b name --track origin/name`). Today
   * the write handlers run `git checkout <name>` which will DWIM-create a
   * tracking branch from origin/<name> when one exists.
   */
  async getSessionLocalBaseBranch(
    session: { baseBranch?: string; baseCommit?: string; isMainRepo?: boolean; worktreePath?: string },
    ctx: { project: { path: string }; commandRunner: CommandRunner },
  ): Promise<string> {
    // Do not reuse the read fallback here: it may intentionally resolve to a
    // remote ref or immutable commit. Writes must always target a local branch.
    let ref = session.baseBranch && session.baseBranch !== 'HEAD'
      ? session.baseBranch
      : await this.getProjectMainBranch(ctx.project.path, ctx.commandRunner);

    // Existing-branch panes can store their own checked-out branch as the base.
    // Merging that branch into itself is invalid, so use the project checkout's
    // integration branch just as we do for legacy HEAD sessions.
    if (session.worktreePath && session.baseBranch && session.baseBranch !== 'HEAD') {
      try {
        if (await currentBranch(session.worktreePath, ctx.commandRunner) === session.baseBranch) {
          ref = await this.getProjectMainBranch(ctx.project.path, ctx.commandRunner);
        }
      } catch {
        // If the worktree cannot be inspected, trust the explicitly stored base.
      }
    }

    // Strip any known remote prefix. Cross-check against `git remote` so we
    // don't mangle a local branch that legitimately has a slash in its name.
    try {
      const { stdout } = await ctx.commandRunner.execAsync('git remote', ctx.project.path);
      const remotes = stdout.trim().split('\n').filter(Boolean);
      for (const remote of remotes) {
        const prefix = `${remote}/`;
        if (ref.startsWith(prefix)) {
          return ref.slice(prefix.length);
        }
      }
    } catch {
      // If we can't list remotes, fall through and treat as local.
    }

    return ref;
  }

  async getProjectMainBranch(projectPath: string, commandRunner: CommandRunner): Promise<string> {

    try {
      // ONLY check the current branch in the project root directory
      const branch = await currentBranch(projectPath, commandRunner);
      
      if (branch) {
        return branch;
      }
      
      // Throw error if we're in detached HEAD state
      throw new Error(`Cannot determine main branch: repository at ${projectPath} is in detached HEAD state`);
    } catch (error) {
      if (error instanceof Error && error.message.includes('detached HEAD')) {
        throw error;
      }
      throw new Error(`Failed to get main branch for project at ${projectPath}: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  async hasChangesToRebase(worktreePath: string, mainBranch: string, commandRunner: CommandRunner): Promise<boolean> {
    try {
      // Check if main branch has commits that the current branch doesn't have
      // Use cross-platform approach
      let stdout = '0';
      try {
        const result = await commandRunner.execFile('git', ['rev-list', '--count', `HEAD..${mainBranch}`, '--'], worktreePath);
        stdout = result.stdout;
      } catch {
        // Error checking, assume no changes
        stdout = '0';
      }
      const commitCount = parseInt(stdout.trim());
      return commitCount > 0;
    } catch (error) {
      console.error(`[WorktreeManager] Error checking for changes to rebase:`, error);
      return false;
    }
  }

  private async listDivergentCommits(worktreePath: string, base: string, mainBranch: string, commandRunner: CommandRunner): Promise<{ ours: string[]; theirs: string[] }> {
    const log = async (range: string) => {
      const { stdout } = await commandRunner.execFile('git', ['log', '--oneline', range, '--'], worktreePath);
      return stdout.trim().split('\n').filter(c => c);
    };
    return { ours: await log(`${base}..HEAD`), theirs: await log(`${base}..${mainBranch}`) };
  }

  async checkForRebaseConflicts(worktreePath: string, mainBranch: string, commandRunner: CommandRunner): Promise<RebaseConflictCheck> {
    try {

      // First check if there are any changes to rebase
      const hasChanges = await this.hasChangesToRebase(worktreePath, mainBranch, commandRunner);
      if (!hasChanges) {
        return { hasConflicts: false, canAutoMerge: true };
      }

      // Get the merge base
      const { stdout: mergeBase } = await commandRunner.execFile(
        'git', ['merge-base', '--', 'HEAD', mainBranch],
        worktreePath
      );
      const base = mergeBase.trim();

      // Try a dry-run merge to detect conflicts
      // We use merge-tree to check for conflicts without modifying the working tree
      try {
        // Exit 1 means conflicts (text, binary, rename or delete); stdout is the tree OID, then one conflicted path per line.
        const { stdout: mergeTreeOutput, exitCode } = await commandRunner.execFile(
          'git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', '--', 'HEAD', mainBranch],
          worktreePath,
          { okExitCodes: [1] }
        );

        if (exitCode === 1) {
          const conflictingFiles = mergeTreeOutput.trim().split('\n').slice(1).filter(f => f);

          console.log(`[WorktreeManager] Found conflicts in files: ${conflictingFiles.join(', ')}`);

          return {
            hasConflicts: true,
            conflictingFiles,
            conflictingCommits: await this.listDivergentCommits(worktreePath, base, mainBranch, commandRunner),
            canAutoMerge: false
          };
        }

        return { hasConflicts: false, canAutoMerge: true };

      } catch {
        // If merge-tree is not available (older git), fall back to checking modified files
        console.log(`[WorktreeManager] merge-tree not available, using fallback conflict detection`);

        // Get files changed in both branches
        const { stdout: diffOutput } = await commandRunner.execFile(
          'git', ['diff', '--name-only', '--end-of-options', `${base}...HEAD`, '--'],
          worktreePath
        );
        const ourFiles = diffOutput.trim().split('\n').filter(f => f);

        const { stdout: theirDiffOutput } = await commandRunner.execFile(
          'git', ['diff', '--name-only', `${base}...${mainBranch}`, '--'],
          worktreePath
        );
        const theirFiles = theirDiffOutput.trim().split('\n').filter(f => f);

        // Find files modified in both branches (potential conflicts)
        const conflictingFiles = ourFiles.filter(f => theirFiles.includes(f));

        if (conflictingFiles.length > 0) {
          console.log(`[WorktreeManager] Potential conflicts in files: ${conflictingFiles.join(', ')}`);

          return {
            hasConflicts: true,
            conflictingFiles,
            conflictingCommits: await this.listDivergentCommits(worktreePath, base, mainBranch, commandRunner),
            canAutoMerge: false
          };
        }

        return { hasConflicts: false, canAutoMerge: true };
      }
    } catch (error: unknown) {
      console.error(`[WorktreeManager] Error checking for rebase conflicts:`, error);
      // On error, return unknown status
      return {
        hasConflicts: false,
        canAutoMerge: false
      };
    }
  }

  /** Rebase metadata works in linked worktrees and does not depend on Git's locale. */
  async isRebaseInProgress(worktreePath: string, pathResolver: PathResolver, commandRunner: CommandRunner): Promise<boolean> {
    for (const stateDirectory of ['rebase-merge', 'rebase-apply']) {
      const { stdout } = await commandRunner.execFile('git',
        ['rev-parse', '--path-format=absolute', '--git-path', stateDirectory], worktreePath);
      try {
        if ((await stat(pathResolver.toFileSystem(stdout.trim()))).isDirectory()) return true;
      } catch (error) {
        const { code } = decodeBoundary(error, boundary.object({ code: boundary.optional(boundary.string) }));
        if (code !== 'ENOENT') throw error;
      }
    }
    return false;
  }

  /** Returns the conflict, with the worktree restored, when replaying a commit conflicts even though the tips merge cleanly. */
  async rebaseMainIntoWorktree(worktreePath: string, mainBranch: string, pathResolver: PathResolver, commandRunner: CommandRunner): Promise<RebaseConflictCheck> {
    return await withLock(`git-rebase-${worktreePath}`, async () => {
      const executedCommands: string[] = [];
      let lastOutput = '';
      const startTime = Date.now();
      let conflictOccurred = false;
      const rebaseAlreadyInProgress = await this.isRebaseInProgress(worktreePath, pathResolver, commandRunner);

      try {
        // Rebase the current worktree branch onto local main branch
        const command = `git rebase ${mainBranch}`;
        executedCommands.push(`${command} (in ${worktreePath})`);
        const rebaseResult = await commandRunner.execFile('git', ['rebase', '--no-rerere-autoupdate', '--', mainBranch], worktreePath, { timeout: 120000 });
        lastOutput = rebaseResult.stdout || rebaseResult.stderr || '';

        // Track successful rebase
        if (this.analyticsManager) {
          const durationSeconds = Math.floor((Date.now() - startTime) / 1000);
          this.analyticsManager.track('git_rebase_executed', {
            success: true,
            duration_seconds: durationSeconds,
            conflict_occurred: false
          });
        }
        return { hasConflicts: false, canAutoMerge: true };
      } catch (error: unknown) {
        const err = decodeBoundary(error, commandErrorSchema);
        console.error(`[WorktreeManager] Failed to rebase ${mainBranch} into worktree:`, err);

        // This call's rebase stopped partway on a conflict, even one rerere resolved; its unmerged paths name the files
        conflictOccurred = !rebaseAlreadyInProgress && await this.isRebaseInProgress(worktreePath, pathResolver, commandRunner);
        const { stdout: unmergedOutput } = await commandRunner.execFile(
          'git', ['diff', '--name-only', '--diff-filter=U', '--'],
          worktreePath
        ).catch(() => ({ stdout: '' }));
        const conflictingFiles = unmergedOutput.trim().split('\n').filter(f => f);

        // Track failed rebase
        if (this.analyticsManager) {
          const durationSeconds = Math.floor((Date.now() - startTime) / 1000);
          this.analyticsManager.track('git_rebase_executed', {
            success: false,
            duration_seconds: durationSeconds,
            conflict_occurred: conflictOccurred
          });

          // Track operation failure
          const errorCategory = conflictOccurred ? 'conflict' : 'unknown';
          this.analyticsManager.track('git_operation_failed', {
            operation_type: 'rebase_from_main',
            error_category: errorCategory
          });
        }

        if (conflictOccurred) {
          await commandRunner.execFile('git', ['rebase', '--abort'], worktreePath);
          const { stdout: mergeBase } = await commandRunner.execFile('git', ['merge-base', '--', 'HEAD', mainBranch], worktreePath);
          return {
            hasConflicts: true,
            conflictingFiles,
            conflictingCommits: await this.listDivergentCommits(worktreePath, mergeBase.trim(), mainBranch, commandRunner),
            canAutoMerge: false
          };
        }

        // Create detailed error with git command output
        const gitError = new GitOperationError(`Failed to rebase ${mainBranch} into worktree`);
        gitError.gitCommand = executedCommands.join(' && ');
        gitError.gitOutput = err.stderr || err.stdout || lastOutput || err.message || '';
        gitError.workingDirectory = worktreePath;
        gitError.originalError = err;

        throw gitError;
      }
    });
  }

  async abortRebase(worktreePath: string, commandRunner: CommandRunner): Promise<void> {
    try {
      // Check if we're in the middle of a rebase
      const statusCommand = `git status --porcelain=v1`;
      await commandRunner.execAsync(statusCommand, worktreePath);

      // Abort the rebase
      const command = `git rebase --abort`;
      const { stderr } = await commandRunner.execAsync(command, worktreePath);

      if (stderr && !stderr.includes('No rebase in progress')) {
        throw new Error(`Failed to abort rebase: ${stderr}`);
      }
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      console.error(`[WorktreeManager] Error aborting rebase:`, err);
      throw new Error(`Failed to abort rebase: ${err.message}`);
    }
  }

  private async isAncestor(worktreePath: string, commit: string, tip: string, commandRunner: CommandRunner): Promise<boolean> {
    return (await commandRunner.execFile('git', ['merge-base', '--is-ancestor', commit, tip], worktreePath, { okExitCodes: [1] })).exitCode !== 1;
  }

  /**
   * The commit a merge to main starts from, so the merge adds only the Pane's own commits: local main, or the
   * remote branch it follows when local main is behind it (the fast-forward then moves main through both). Another
   * remote's copy of main, such as a fork's original, counts only as far as this branch already holds it.
   */
  private async resolveMergeStart(projectPath: string, worktreePath: string, mainBranch: string, baseBranch: string | undefined, commandRunner: CommandRunner): Promise<string> {
    const git = async (...args: string[]) => (await commandRunner.execFile('git', args, worktreePath, { okExitCodes: [1] })).stdout.trim();
    const contains = (tip: string, commit: string) => this.isAncestor(worktreePath, commit, tip, commandRunner);

    const local = await git('rev-parse', '--verify', `refs/heads/${mainBranch}`);
    const upstream = await git('for-each-ref', '--format=%(upstream)', `refs/heads/${mainBranch}`);
    const refs = await git('for-each-ref', '--format=%(objectname) %(refname)', `refs/remotes/*/${mainBranch}`, ...(upstream.startsWith('refs/remotes/') ? [upstream] : []));
    const candidates = await Promise.all(refs.split('\n').filter(Boolean).map(async line => {
      const tip = line.slice(0, line.indexOf(' '));
      const ref = line.slice(tip.length + 1);
      const followed = ref === upstream || ref === `refs/remotes/${baseBranch}`;
      return { remote: ref.slice('refs/remotes/'.length), followed, tip, shared: await git('merge-base', 'HEAD', tip) };
    }));

    let start = local;
    let startRemote = '';
    for (const { remote, followed, tip, shared } of [...candidates.filter(c => c.followed), ...candidates.filter(c => !c.followed)]) {
      const point = followed ? tip : shared;
      if (!point || await contains(start, point)) continue;
      if (await contains(point, start)) {
        start = point;
        startRemote = remote;
      } else if (shared && !await contains(start, shared)) {
        throw new Error(
          `${mainBranch} and ${remote} have each moved on, and this branch holds commits from ${remote} that ${mainBranch} does not have. ` +
          `Merging now would put those commits inside yours. Nothing was changed.\n\n` +
          `Next: on ${mainBranch} in ${projectPath}, run "git rebase ${remote}", then merge again.`
        );
      }
    }
    if (start !== local && await contains(start, 'HEAD') && !await contains(local, 'HEAD')) {
      throw new Error(
        `Every commit on this branch is already in ${startRemote}, and ${mainBranch} on this computer is behind it. Nothing was changed.\n\n` +
        `Next: on ${mainBranch} in ${projectPath}, run "git merge --ff-only ${startRemote}".`
      );
    }
    return start;
  }

  /** The branch to merge. Without one (a rebase that isn't finished, or a commit checked out by itself) the merge would end that rebase. */
  private async branchToMerge(worktreePath: string, commandRunner: CommandRunner): Promise<string> {
    const branch = (await commandRunner.execFile('git', ['branch', '--show-current'], worktreePath)).stdout.trim();
    if (!branch) {
      throw new Error(
        `No branch is checked out in this Pane. A rebase may be unfinished. Nothing was changed.\n\n` +
        `Next: run "git status" in ${worktreePath}, finish or abort what it names, then merge again.`
      );
    }
    return branch;
  }

  /** Puts the Pane's commits on top of `start`, before main is touched. */
  private async rebaseForMerge(worktreePath: string, mainBranch: string, start: string, commandRunner: CommandRunner): Promise<void> {
    // A rebase drops merge commits, with any fix made inside one, so a branch that already merged `start` stays as it is.
    const { stdout: merges } = await commandRunner.execFile('git', ['rev-list', '--merges', '--max-count=1', '--end-of-options', `${start}..HEAD`, '--'], worktreePath);
    if (merges.trim() && await this.isAncestor(worktreePath, start, 'HEAD', commandRunner)) {
      const { stdout: changes } = await commandRunner.execFile('git', ['status', '--porcelain', '--untracked-files=no', '--ignore-submodules'], worktreePath);
      if (changes.trim()) throw new Error('This Pane has changes that are not committed. Nothing was changed.\n\nNext: commit or stash them, then merge again.');
      return;
    }
    try {
      await commandRunner.execFile('git', ['rebase', '--', start], worktreePath, { timeout: 120000 });
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      try {
        await commandRunner.execFile('git', ['rebase', '--abort'], worktreePath);
      } catch {
        // Ignore abort errors
      }
      throw new Error(
        `Failed to rebase worktree onto ${mainBranch}. Conflicts must be resolved first.\n\n` +
        `Git output: ${err.stderr || err.stdout || err.message}`
      );
    }
  }

  /** Moves main to the branch, and only forward. A hook that runs too long after main has moved doesn't make the merge a failure. */
  private async fastForwardMain(projectPath: string, worktreePath: string, mainBranch: string, branchName: string, commandRunner: CommandRunner): Promise<void> {
    try {
      await commandRunner.execFile('git', ['merge', '--ff-only', '--', `refs/heads/${branchName}`], projectPath);
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      if (await this.isAncestor(worktreePath, 'HEAD', `refs/heads/${mainBranch}`, commandRunner).catch(() => false)) {
        console.warn(`[WorktreeManager] ${mainBranch} moved to ${branchName}, then Git stopped:`, err);
        return;
      }
      throw new Error(
        `Failed to fast-forward ${mainBranch} to ${branchName} in ${projectPath}. ${mainBranch} was not changed.\n\n` +
        `If Git names files below, commit or move them. Then merge again.\n\n` +
        `Git output: ${err.stderr || err.stdout || err.message}`
      );
    }
  }

  async squashAndMergeWorktreeToMain(projectPath: string, worktreePath: string, mainBranch: string, baseBranch: string | undefined, commitMessage: string, commandRunner: CommandRunner): Promise<void> {
    return await withLock(`git-squash-merge-${worktreePath}`, async () => {
      const executedCommands: string[] = [];
      let lastOutput = '';
      const startTime = Date.now();
      let undoSquash: (() => Promise<void>) | undefined;

      try {
        console.log(`[WorktreeManager] Squashing and merging worktree to ${mainBranch}: ${worktreePath}`);

        await commandRunner.execFile('git', ['check-ref-format', '--branch', mainBranch], projectPath);

        // Get current branch name in worktree
        executedCommands.push(`git branch --show-current (in ${worktreePath})`);
        const branchName = await this.branchToMerge(worktreePath, commandRunner);

        const base = await this.resolveMergeStart(projectPath, worktreePath, mainBranch, baseBranch, commandRunner);

        // Check if there are any changes to squash
        const { stdout: commits, stderr: stderr3 } = await commandRunner.execFile('git', ['log', '--oneline', '--end-of-options', `${base}..HEAD`, '--'], worktreePath);
        lastOutput = commits || stderr3 || '';
        if (!commits.trim()) {
          throw new Error(`No commits to squash. The branch is already up to date with ${mainBranch}.`);
        }

        const { stdout: originalHead } = await commandRunner.execFile('git', ['rev-parse', 'HEAD'], worktreePath);

        // Rebase in the worktree first, so a conflict never touches main
        executedCommands.push(`git rebase ${base} (in ${worktreePath})`);
        await this.rebaseForMerge(worktreePath, mainBranch, base, commandRunner);

        // A failure from here on gives the branch its own commits back. The soft reset leaves files alone, and
        // --keep refuses to overwrite a file changed since, which leaves the branch at its rebased commits.
        const { stdout: rebasedHead } = await commandRunner.execFile('git', ['rev-parse', 'HEAD'], worktreePath);
        undoSquash = async () => {
          await commandRunner.execFile('git', ['reset', '--soft', rebasedHead.trim()], worktreePath);
          await commandRunner.execFile('git', ['reset', '--keep', originalHead.trim()], worktreePath);
        };

        // Now squash all commits since base into one
        executedCommands.push(`git reset --soft ${base} (in ${worktreePath})`);
        const resetResult = await commandRunner.execFile('git', ['reset', '--soft', base], worktreePath);
        lastOutput = resetResult.stdout || resetResult.stderr || '';

        executedCommands.push(`git commit -m "..." (in ${worktreePath})`);
        const commitResult = await commitGitMessage(commandRunner, worktreePath, commitMessage, this.configManager?.getConfig());
        lastOutput = commitResult.stdout || commitResult.stderr || '';

        // Switch to main branch in the main repository
        executedCommands.push(`git checkout ${mainBranch} (in ${projectPath})`);
        const checkoutResult = await commandRunner.execFile('git', ['checkout', mainBranch, '--'], projectPath);
        lastOutput = checkoutResult.stdout || checkoutResult.stderr || '';

        executedCommands.push(`git merge --ff-only ${branchName} (in ${projectPath})`);
        await this.fastForwardMain(projectPath, worktreePath, mainBranch, branchName, commandRunner);

        console.log(`[WorktreeManager] Successfully squashed and merged worktree to ${mainBranch}`);

        // Track successful squash and merge
        if (this.analyticsManager) {
          const durationSeconds = Math.floor((Date.now() - startTime) / 1000);
          // Get commit count from the commits variable (already fetched earlier)
          const commitCount = commits.trim().split('\n').filter(Boolean).length;
          const commitCountCategory = this.analyticsManager.categorizeNumber(commitCount, [1, 3, 5, 10, 25]);

          this.analyticsManager.track('git_squash_executed', {
            success: true,
            duration_seconds: durationSeconds,
            commit_count_category: commitCountCategory
          });
        }
      } catch (error: unknown) {
        const err = decodeBoundary(error, commandErrorSchema);
        console.error(`[WorktreeManager] Failed to squash and merge worktree to ${mainBranch}:`, err);
        await undoSquash?.().catch(undoError => console.error('[WorktreeManager] Failed to restore the branch after a failed squash:', undoError));

        // Track failed squash
        if (this.analyticsManager) {
          const durationSeconds = Math.floor((Date.now() - startTime) / 1000);
          const errorOutput = err.stderr || err.stdout || err.message || '';
          const errorCategory = errorOutput.includes('CONFLICT') ? 'conflict' :
                                errorOutput.includes('merge') ? 'merge_failed' :
                                errorOutput.includes('rebase') ? 'rebase_failed' : 'unknown';

          this.analyticsManager.track('git_squash_executed', {
            success: false,
            duration_seconds: durationSeconds,
            commit_count_category: '0-1' // Unknown on failure
          });

          this.analyticsManager.track('git_operation_failed', {
            operation_type: 'squash_and_merge',
            error_category: errorCategory
          });
        }

        // Create detailed error with git command output
        const gitError = new GitOperationError(`Failed to squash and merge worktree to ${mainBranch}`);
        gitError.gitCommands = executedCommands;
        // Prioritize actual error messages over lastOutput (which may contain unrelated data like commit counts)
        gitError.gitOutput = err.stderr || err.stdout || err.message || lastOutput || '';
        gitError.workingDirectory = worktreePath;
        gitError.projectPath = projectPath;
        gitError.originalError = err;

        throw gitError;
      }
    });
  }

  async mergeWorktreeToMain(projectPath: string, worktreePath: string, mainBranch: string, baseBranch: string | undefined, commandRunner: CommandRunner): Promise<void> {
    return await withLock(`git-merge-worktree-${worktreePath}`, async () => {
      const executedCommands: string[] = [];
      let lastOutput = '';

      try {
        console.log(`[WorktreeManager] Merging worktree to ${mainBranch} (without squashing): ${worktreePath}`);

        await commandRunner.execFile('git', ['check-ref-format', '--branch', mainBranch], projectPath);

        // Get current branch name in worktree
        executedCommands.push(`git branch --show-current (in ${worktreePath})`);
        const branchName = await this.branchToMerge(worktreePath, commandRunner);

        // Check if there are any changes to merge
        const base = await this.resolveMergeStart(projectPath, worktreePath, mainBranch, baseBranch, commandRunner);
        const { stdout: commits, stderr: stderr2 } = await commandRunner.execFile('git', ['log', '--oneline', '--end-of-options', `${base}..HEAD`, '--'], worktreePath);
        lastOutput = commits || stderr2 || '';
        if (!commits.trim()) {
          throw new Error(`No commits to merge. The branch is already up to date with ${mainBranch}.`);
        }

        // Rebase in the worktree first, so a conflict never touches main
        executedCommands.push(`git rebase ${base} (in ${worktreePath})`);
        await this.rebaseForMerge(worktreePath, mainBranch, base, commandRunner);

        // Switch to main branch in the main repository
        executedCommands.push(`git checkout ${mainBranch} (in ${projectPath})`);
        const checkoutResult = await commandRunner.execFile('git', ['checkout', mainBranch, '--'], projectPath);
        lastOutput = checkoutResult.stdout || checkoutResult.stderr || '';

        executedCommands.push(`git merge --ff-only ${branchName} (in ${projectPath})`);
        await this.fastForwardMain(projectPath, worktreePath, mainBranch, branchName, commandRunner);

        console.log(`[WorktreeManager] Successfully merged worktree to ${mainBranch} (without squashing)`);
      } catch (error: unknown) {
        const err = decodeBoundary(error, commandErrorSchema);
        console.error(`[WorktreeManager] Failed to merge worktree to ${mainBranch}:`, err);

        // Create detailed error with git command output
        const gitError = new GitOperationError(`Failed to merge worktree to ${mainBranch}`);
        gitError.gitCommands = executedCommands;
        // Prioritize actual error messages over lastOutput (which may contain unrelated data like commit counts)
        gitError.gitOutput = err.stderr || err.stdout || err.message || lastOutput || '';
        gitError.workingDirectory = worktreePath;
        gitError.projectPath = projectPath;
        gitError.originalError = err;

        throw gitError;
      }
    });
  }

  generateRebaseCommands(mainBranch: string): string[] {
    return [
      `git rebase ${mainBranch}`
    ];
  }

  generateSquashCommands(mainBranch: string, branchName: string): string[] {
    return [
      `# In worktree: Rebase onto ${mainBranch} to get latest changes`,
      `git rebase ${mainBranch}`,
      `# In worktree: Squash all commits into one`,
      `git reset --soft $(git merge-base ${mainBranch} HEAD)`,
      `git commit -m "Your commit message"`,
      `# In main repo: Switch to ${mainBranch}`,
      `git checkout ${mainBranch}`,
      `# In main repo: Merge the worktree branch`,
      `git merge --ff-only ${branchName}`
    ];
  }

  generateMergeCommands(mainBranch: string, branchName: string): string[] {
    return [
      `# In worktree: Rebase onto ${mainBranch} to get latest changes`,
      `git rebase ${mainBranch}`,
      `# In main repo: Switch to ${mainBranch}`,
      `git checkout ${mainBranch}`,
      `# In main repo: Merge the worktree branch`,
      `git merge --ff-only ${branchName}`
    ];
  }

  async gitPull(worktreePath: string, commandRunner: CommandRunner): Promise<{ output: string }> {
    try {
      const { stdout, stderr } = await commandRunner.execAsync('git pull', worktreePath, { timeout: 60000 });
      const output = stdout || stderr || 'Pull completed successfully';

      return { output };
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      const gitError = new GitOperationError(err.message || 'Git pull failed');
      gitError.gitOutput = err.stderr || err.stdout || err.message || '';
      gitError.workingDirectory = worktreePath;
      throw gitError;
    }
  }

  async gitPush(worktreePath: string, commandRunner: CommandRunner): Promise<{ output: string }> {
    try {
      // Check if branch has an upstream configured
      let hasUpstream = false;
      try {
        await commandRunner.execAsync('git rev-parse --abbrev-ref --symbolic-full-name @{u}', worktreePath);
        hasUpstream = true;
      } catch {
        // No upstream configured
        hasUpstream = false;
      }

      // Use -u to set upstream on first push, otherwise regular push
      const pushCommand = hasUpstream ? 'git push' : 'git push -u origin HEAD';
      const { stdout, stderr } = await commandRunner.execAsync(pushCommand, worktreePath, { timeout: 60000 });
      const output = stdout || stderr || 'Push completed successfully';

      return { output };
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      const gitError = new GitOperationError(err.message || 'Git push failed');
      gitError.gitOutput = err.stderr || err.stdout || err.message || '';
      gitError.workingDirectory = worktreePath;
      throw gitError;
    }
  }

  async gitFetch(worktreePath: string, commandRunner: CommandRunner): Promise<{ output: string }> {
    try {
      const { stdout, stderr } = await commandRunner.execAsync('git fetch --all', worktreePath, { timeout: 30000 });
      const output = stdout || stderr || 'Fetch completed successfully';

      return { output };
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      const gitError = new GitOperationError(err.message || 'Git fetch failed');
      gitError.gitOutput = err.stderr || err.stdout || err.message || '';
      gitError.workingDirectory = worktreePath;
      throw gitError;
    }
  }

  async gitStash(worktreePath: string, message: string | undefined, commandRunner: CommandRunner): Promise<{ output: string }> {
    try {
      const stashMessage = message || 'pane stash';
      const { stdout, stderr } = await commandRunner.execFile('git', ['stash', 'push', '-m', stashMessage], worktreePath);
      const output = stdout || stderr || 'Changes stashed successfully';

      return { output };
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      const gitError = new GitOperationError(err.message || 'Git stash failed');
      gitError.gitOutput = err.stderr || err.stdout || err.message || '';
      gitError.workingDirectory = worktreePath;
      throw gitError;
    }
  }

  /**
   * Position of the newest stash made on this worktree's branch, or -1. Git keeps one stash list for every
   * worktree of a repository and starts each entry with the branch it was made on.
   */
  private async findOwnStash(worktreePath: string, commandRunner: CommandRunner): Promise<number> {
    const branch = await currentBranch(worktreePath, commandRunner);
    if (!branch) return -1;
    const { stdout: stashes } = await commandRunner.execFile('git', ['stash', 'list', '--format=%gs'], worktreePath);
    const newestOn = (name: string) => stashes.split('\n').findIndex(stash => stash.startsWith(`On ${name}: `) || stash.startsWith(`WIP on ${name}: `));
    const index = newestOn(branch);
    if (index >= 0) return index;

    // Git before 2.36 writes only the last part of a branch name. That part means this branch when no other branch ends the same way.
    const lastPart = branch.slice(branch.lastIndexOf('/') + 1);
    const shortIndex = newestOn(lastPart);
    if (shortIndex < 0) return -1;
    const { stdout: branches } = await commandRunner.execFile('git', ['for-each-ref', '--format=%(refname)', 'refs/heads'], worktreePath);
    return branches.trim().split('\n').filter(ref => ref.endsWith(`/${lastPart}`)).length === 1 ? shortIndex : -1;
  }

  async gitStashPop(worktreePath: string, commandRunner: CommandRunner): Promise<{ output: string }> {
    try {
      const index = await this.findOwnStash(worktreePath, commandRunner);
      if (index < 0) {
        throw new Error('No stash was made on this branch. Nothing was changed. To take a stash from another branch, find it with "git stash list" in a terminal and pop it by name.');
      }
      const { stdout, stderr } = await commandRunner.execFile('git', ['stash', 'pop', `stash@{${index}}`], worktreePath);
      const output = stdout || stderr || 'Stash applied successfully';

      return { output };
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      const gitError = new GitOperationError(err.message || 'Git stash pop failed');
      gitError.gitOutput = err.stderr || err.stdout || err.message || '';
      gitError.workingDirectory = worktreePath;
      throw gitError;
    }
  }

  async hasStash(worktreePath: string, commandRunner: CommandRunner): Promise<boolean> {
    try {
      return await this.findOwnStash(worktreePath, commandRunner) >= 0;
    } catch {
      return false;
    }
  }

  async gitSoftReset(worktreePath: string, mainBranch: string, commandRunner: CommandRunner): Promise<{ output: string; previousCommitMessage: string }> {
    // Live safety check — count commits ahead of main branch
    const { stdout: aheadOutput } = await commandRunner.execFile(
      'git', ['log', '--oneline', 'HEAD', `^${mainBranch}`, '--'],
      worktreePath,
      { timeout: 30000 }
    );
    const aheadCount = aheadOutput.trim().split('\n').filter(Boolean).length;
    if (aheadCount === 0) {
      throw new Error('No commits to undo — already at base branch');
    }

    // Capture current HEAD commit message before resetting
    const { stdout: commitMessage } = await commandRunner.execFile(
      'git', ['log', '-1', '--pretty=%B'],
      worktreePath,
      { timeout: 10000 }
    );

    // Perform soft reset
    const { stdout: output } = await commandRunner.execFile(
      'git', ['reset', '--soft', 'HEAD~1'],
      worktreePath,
      { timeout: 30000 }
    );

    return {
      output: output.trim(),
      previousCommitMessage: commitMessage.trim()
    };
  }

  async setUpstream(worktreePath: string, remoteBranch: string, commandRunner: CommandRunner): Promise<{ output: string }> {
    try {
      const { stdout, stderr } = await commandRunner.execFile('git', ['branch', `--set-upstream-to=${remoteBranch}`], worktreePath);
      const output = stdout || stderr || `Tracking set to ${remoteBranch}`;
      return { output };
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      const gitError = new GitOperationError(err.message || 'Failed to set upstream');
      gitError.gitOutput = err.stderr || err.stdout || err.message || '';
      gitError.workingDirectory = worktreePath;
      throw gitError;
    }
  }

  async getUpstream(worktreePath: string, commandRunner: CommandRunner): Promise<string | null> {
    try {
      const { stdout } = await commandRunner.execFile('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], worktreePath);
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }

  async getRemoteBranches(worktreePath: string, commandRunner: CommandRunner): Promise<string[]> {
    try {
      const { stdout } = await commandRunner.execAsync('git branch -r', worktreePath);
      return stdout
        .split('\n')
        .map(line => line.trim())
        .filter(line => line && !line.includes('HEAD ->'));
    } catch {
      return [];
    }
  }

  async gitStageAllAndCommit(worktreePath: string, message: string, commandRunner: CommandRunner): Promise<{ output: string }> {
    try {
      // Stage all changes including untracked files
      await commandRunner.execAsync('git add -A', worktreePath);

      const { stdout, stderr } = await commitGitMessage(commandRunner, worktreePath, message, this.configManager?.getConfig());
      const output = stdout || stderr || 'Committed successfully';

      return { output };
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      const gitError = new GitOperationError(err.message || 'Git commit failed');
      gitError.gitOutput = err.stderr || err.stdout || err.message || '';
      gitError.workingDirectory = worktreePath;
      throw gitError;
    }
  }

  async getLastCommits(worktreePath: string, count: number, commandRunner: CommandRunner): Promise<RawCommitData[]> {
    // A window or another device sends this, so its type is only what the sender claims.
    if (!Number.isSafeInteger(count) || count < 1) {
      throw new PaneError('ERR_COMMIT_COUNT', 'Pane can only list a whole number of commits, 1 or more, and was asked for something else. Nothing was read.', 'Ask again with a whole number, such as 50.');
    }
    try {
      const { stdout } = await commandRunner.execFile(
        'git',
        ['log', `--max-count=${count}`, '--pretty=format:%H|%s|%ai|%an', '--shortstat'],
        worktreePath
      );

      const commits: RawCommitData[] = [];
      const lines = stdout.split('\n');
      let i = 0;

      while (i < lines.length) {
        const commitLine = lines[i];
        if (!commitLine || !commitLine.includes('|')) {
          i++;
          continue;
        }

        const parts = commitLine.split('|');
        const hash = parts.shift() || '';
        const author = (parts.pop() || '').trim();
        const date = (parts.pop() || '').trim();
        const message = parts.join('|');

        const commit: RawCommitData = {
          hash: hash.trim(),
          message: message.trim(),
          date,
          author: author || 'Unknown'
        };

        if (i + 1 < lines.length && lines[i + 1].trim()) {
          const statsLine = lines[i + 1].trim();
          const statsMatch = statsLine.match(/(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/);

          if (statsMatch) {
            commit.filesChanged = parseInt(statsMatch[1]) || 0;
            commit.additions = parseInt(statsMatch[2]) || 0;
            commit.deletions = parseInt(statsMatch[3]) || 0;
            i++;
          }
        }

        commits.push(commit);
        i++;
      }

      return commits;
    } catch (error: unknown) {
      const err = decodeBoundary(error, commandErrorSchema);
      const gitError = new GitOperationError(err.message || 'Failed to get commits');
      gitError.gitOutput = err.stderr || err.stdout || err.message || '';
      gitError.workingDirectory = worktreePath;
      throw gitError;
    }
  }

  async getOriginBranch(worktreePath: string, branch: string, commandRunner: CommandRunner): Promise<string | null> {
    try {
      await commandRunner.execFile('git', ['rev-parse', '--verify', '--end-of-options', `origin/${branch}`], worktreePath);
      return `origin/${branch}`;
    } catch {
      return null;
    }
  }
}
