import path from 'path';
import fs from 'fs';
import { Glob, hasMagic } from 'glob';
import { CommandRunner } from '../utils/commandRunner';
import type { ProjectEnvironment } from '../utils/pathResolver';
import { posixJoin } from '../utils/wslUtils';
import { windowsSystemProgram } from '../utils/windowsProgram';
import type { WorktreeFileSyncEntry } from '../../../shared/types/worktreeFileSync';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';

export interface WorktreeFileSyncFailure {
  path: string;
  reason: string;
}

export interface WorktreeFileSyncResult {
  installCommand: string | null;
  /** Informational lines for the setup terminal, such as which of several lockfiles won. */
  setupLines?: string[];
  failures: WorktreeFileSyncFailure[];
  /** A node_modules folder in the main checkout was left out because the install links it from the store. */
  nodeModulesCopySkipped: boolean;
  /** The package manager that would have linked node_modules but could not be run, so the folder was copied. */
  installProgramNotRun: string | null;
}

// Recursive node_modules copies on large repos can take far longer than the
// 60s default exec timeout; give copy commands a generous ceiling instead of
// killing them midway and leaving a partial node_modules behind.
const COPY_TIMEOUT_MS = 600_000;
const GENERATED_WORKSPACE_DIR_NAMES = new Set(['worktrees']);
// Long enough for a package manager shim (corepack, a version manager) to start; short enough not to hold up setup.
export const PROGRAM_CHECK_TIMEOUT_MS = 30_000;

/** Root lockfiles in priority order: the first one found picks the install. */
const LOCK_FILES: ReadonlyArray<{ file: string; command: string }> = [
  { file: 'pnpm-lock.yaml', command: 'pnpm install' },
  { file: 'package-lock.json', command: 'npm install' },
  { file: 'yarn.lock', command: 'yarn install' },
  { file: 'bun.lockb', command: 'bun install' },
  { file: 'bun.lock', command: 'bun install' },
];

const packageJsonSchema = boundary.object({
  packageManager: boundary.optional(boundary.string),
});

/**
 * Installs led by these programs link node_modules from a shared store. For
 * these a copied folder is wasted work: the install keeps the copies (nothing
 * shared) or, on Windows, pnpm refuses to run over a folder that came from
 * another checkout.
 */
const STORE_LINKING_INSTALLS: ReadonlySet<string> = new Set(['pnpm']);

interface StoreLinkingInstall {
  /** The command that checks the store-linking program can run where the project runs. */
  checkCommand: string;
  /** The launcher and program to name when that check fails. */
  displayName: string;
}

/**
 * The store-linking program an install line invokes, including through corepack.
 * Windows program names are case-insensitive and may carry .cmd/.exe; on the
 * other platforms the exact lowercase name must be typed.
 */
function storeLinkingInstallProgram(installCommand: string, environment: ProjectEnvironment): StoreLinkingInstall | null {
  const programName = (word: string | undefined) => {
    if (word === undefined) return undefined;
    return environment === 'windows' ? word.toLowerCase().replace(/\.(cmd|exe)$/, '') : word;
  };
  const words = installCommand.trim().split(/\s+/);
  const first = programName(words[0]);
  const throughCorepack = first === 'corepack';
  const program = throughCorepack ? programName(words[1]) : first;
  if (program === undefined || !STORE_LINKING_INSTALLS.has(program)) return null;
  return {
    checkCommand: throughCorepack ? `corepack ${program} --version` : `${program} --version`,
    displayName: throughCorepack ? `corepack ${program}` : program,
  };
}

/** What one sync has learned about the machine and project, asked at most once each. */
interface SyncRun {
  mainRepoPath: string;
  commandRunner: CommandRunner;
  environment: ProjectEnvironment;
  installCommand: string | null;
  nodeModulesCopySkipped: boolean;
  installProgramNotRun: string | null;
  installLinksNodeModules?: Promise<boolean>;
  workspaceFolders?: Promise<ReadonlySet<string>>;
  cpClones?: Promise<boolean>;
  /** The main checkout paths of the entries that name one root path, and which of them exist. */
  rootSources: string[];
  existingRootSources?: Promise<ReadonlySet<string>>;
  /** The main checkout without what is inside its node_modules folders: read once, for every entry. */
  prunedListing?: Promise<string[]>;
  scurry?: Glob<{ cwd: string }>['scurry'];
}

/**
 * Joins path segments correctly for the target environment.
 * On WSL, Node's path.join uses backslashes (Windows host), but commands
 * execute inside the Linux distro and need forward slashes.
 */
function envJoin(environment: ProjectEnvironment, ...segments: string[]): string {
  if (environment !== 'windows') {
    return posixJoin(...segments);
  }
  return path.join(...segments);
}

/**
 * Computes the relative path between two paths correctly for the target environment.
 * On WSL, both paths are POSIX (from WSL find output), but Node's path.relative
 * uses win32 semantics (backslashes) since Electron runs on Windows — so we must
 * use path.posix.relative instead.
 */
function envRelative(environment: ProjectEnvironment, from: string, to: string): string {
  if (environment !== 'windows') {
    return path.posix.relative(from, to);
  }
  return path.relative(from, to);
}

function normalizeSyncPath(entryPath: string): string {
  let normalized = entryPath.trim().replace(/\\/g, '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  if (normalized === '.') {
    return '';
  }

  if (
    normalized.startsWith('/')
    || path.win32.isAbsolute(normalized)
    || normalized.split('/').includes('..')
  ) {
    throw new Error('Worktree file sync paths must be repo-relative and cannot contain ".."');
  }

  return normalized;
}

function entryHasGlobPattern(entryPath: string): boolean {
  return hasMagic(entryPath);
}

function isGeneratedWorkspaceSegment(segment: string): boolean {
  return GENERATED_WORKSPACE_DIR_NAMES.has(segment);
}

function isExplicitGeneratedWorkspaceEntry(entryPath: string): boolean {
  const segments = entryPath.split('/').filter(Boolean);
  const lastSegment = segments[segments.length - 1];
  return lastSegment !== undefined && isGeneratedWorkspaceSegment(lastSegment);
}

/** Whether an entry names a path inside a node_modules folder, such as `node_modules/.prisma`. */
function namesPathInNodeModules(entryPath: string): boolean {
  return /(^|\/)node_modules\/[^/]/.test(entryPath);
}

function buildMatchPatterns(entryPath: string, recursive: boolean): string[] {
  if (!recursive || entryPath.includes('/')) {
    return [entryPath];
  }
  return [
    entryPath,
    `*/${entryPath}`,
    `*/*/${entryPath}`,
    `*/*/*/${entryPath}`,
    `*/*/*/*/${entryPath}`,
  ];
}

function shouldSkipMatch(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (
    normalized === '.git'
    || normalized.startsWith('.git/')
    || normalized.includes('/.git/')
    || segments.some(isGeneratedWorkspaceSegment)
  ) {
    return true;
  }

  // A node_modules inside another one travels with the outer folder, or is
  // rebuilt with it by the install: it is never a copy of its own. That
  // includes one reached through a workspace link such as
  // node_modules/<package>/node_modules.
  if (segments[segments.length - 1] === 'node_modules') {
    return segments.slice(0, -1).includes('node_modules');
  }

  return false;
}

function escapeRegexChar(char: string): string {
  return '\\^$+?.()|{}[]'.includes(char) ? `\\${char}` : char;
}

/** One path segment's matcher, or null for `**`. */
function segmentPatternToRegExp(segmentPattern: string): RegExp | null {
  if (segmentPattern === '**') return null;
  let source = '';
  for (let i = 0; i < segmentPattern.length; i++) {
    const char = segmentPattern[i];
    if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[') {
      const endIndex = segmentPattern.indexOf(']', i + 1);
      if (endIndex > i + 1) {
        source += segmentPattern.slice(i, endIndex + 1);
        i = endIndex;
      } else {
        source += '\\[';
      }
    } else {
      source += escapeRegexChar(char);
    }
  }
  try {
    return new RegExp(`^${source}$`);
  } catch {
    return /^$/;
  }
}

function globSegmentsMatch(patternSegments: Array<RegExp | null>, pathSegments: string[]): boolean {
  if (patternSegments.length === 0) {
    return pathSegments.length === 0;
  }

  const [patternSegment, ...remainingPatternSegments] = patternSegments;
  if (patternSegment === null) {
    for (let i = 0; i <= pathSegments.length; i++) {
      if (globSegmentsMatch(remainingPatternSegments, pathSegments.slice(i))) {
        return true;
      }
    }
    return false;
  }

  const [pathSegment, ...remainingPathSegments] = pathSegments;
  if (!pathSegment) {
    return false;
  }

  return patternSegment.test(pathSegment)
    && globSegmentsMatch(remainingPatternSegments, remainingPathSegments);
}

function globMatcher(patterns: string[]): (relativePath: string) => boolean {
  const compiled = patterns.map((pattern) => pattern.split('/').filter(Boolean).map(segmentPatternToRegExp));
  return (relativePath) => {
    const pathSegments = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
    return compiled.some((patternSegments) => globSegmentsMatch(patternSegments, pathSegments));
  };
}

/**
 * How this file runs programs: a program name and a list of arguments, never a line of shell
 * text. On Linux, macOS and Windows no shell reads the arguments, so a file or folder name from
 * the repository cannot run anything, whatever characters it holds. Windows work that `cmd`
 * builtins used to do (`copy`, `md`) goes through Node's file APIs for the same reason.
 *
 * A WSL project is the exception: the command is one line for bash there, so names are quoted by
 * `CommandRunner` and checked by `assertSafeForWsl` before they get here.
 */
function runFile(
  run: Pick<SyncRun, 'commandRunner'>,
  file: string,
  args: readonly string[],
  cwd: string,
  options: { timeout?: number; silent?: boolean; okExitCodes?: number[] } = {},
): Promise<{ stdout: string; stderr: string }> {
  return run.commandRunner.execFile(file, args, cwd, options);
}

/** Robocopy exits 0 to 7 when it worked (1 = copied, 2 to 7 = informational) and 8 or more on errors. */
const ROBOCOPY_OK_EXIT_CODES = [1, 2, 3, 4, 5, 6, 7];

/**
 * Copies one file or folder with the platform's fast copy.
 *
 * Files (.env*, .aider.conf.yml, etc.) always use a regular copy, never hard
 * links. Hard links share inodes, so editing the copy would silently edit the
 * original file in the main repo. Folders are not hard-linked either: .asar
 * files crash Electron's fs.watch, and writes in the worktree could change the
 * main repo.
 *
 * Folders use:
 *   - Linux / WSL: `cp -rp --reflink=auto` (recursive copy, preserves
 *                  permissions; a copy-on-write clone on btrfs and XFS, a
 *                  full copy elsewhere), or plain `cp -rp` when this
 *                  machine's cp does not accept the flag
 *   - macOS:       `cp -c -R` (APFS clones, near-instant, copy-on-write)
 *   - Windows:     `robocopy /E /MT` (multi-threaded recursive copy)
 *
 * node_modules is not copied at all when the install links it from a store:
 * see `leftToInstall`.
 */
async function fastCopy(
  src: string,
  dest: string,
  run: SyncRun,
  isFile: boolean,
): Promise<void> {
  const { environment, mainRepoPath } = run;
  if (isFile) {
    if (environment === 'windows') {
      await fs.promises.copyFile(src, dest);
    } else {
      await runFile(run, 'cp', [src, dest], mainRepoPath, { timeout: COPY_TIMEOUT_MS });
    }
    return;
  }

  if (environment === 'windows') {
    // By full path under the Windows folder: the PATH is not consulted at all.
    await runFile(run, windowsSystemProgram('robocopy.exe'), [src, dest, '/E', '/MT', '/NJH', '/NJS', '/NDL', '/NFL', '/NC', '/NS'], mainRepoPath, {
      timeout: COPY_TIMEOUT_MS,
      okExitCodes: ROBOCOPY_OK_EXIT_CODES,
    });
    return;
  }
  await runFile(run, 'cp', [...await posixDirectoryCopyFlags(run), src, dest], mainRepoPath, { timeout: COPY_TIMEOUT_MS });
}

/**
 * The recursive copy for this machine. A clone shares disk blocks until one
 * side is edited, so unlike a hard link it never lets a worktree edit the main
 * checkout.
 */
async function posixDirectoryCopyFlags(run: SyncRun): Promise<string[]> {
  if (run.environment === 'macos') {
    return ['-c', '-R'];  // APFS clones: fast, copy-on-write, no shared inodes
  }
  run.cpClones ??= cpAcceptsReflink(run);
  return (await run.cpClones) ? ['-rp', '--reflink=auto'] : ['-rp'];
}

/**
 * Whether the cp that will do the copying (the distro's, for a WSL project)
 * accepts `--reflink=auto`. GNU cp does; BusyBox and other cps may not, and
 * adding the flag blind would stop their copies. Asked on a throwaway file
 * rather than by retrying a failed copy: a retry would copy into the
 * half-written folder and nest it.
 */
async function cpAcceptsReflink(run: SyncRun): Promise<boolean> {
  const exec = (file: string, args: string[]) => runFile(run, file, args, run.mainRepoPath, { silent: true, timeout: PROGRAM_CHECK_TIMEOUT_MS });
  let tempDir: string | null = null;
  try {
    const created = (await exec('mktemp', ['-d'])).stdout.trim();
    // Only a plain absolute path is used, since it is removed afterwards.
    if (!/^\/[\w./-]+$/.test(created)) return false;
    tempDir = created;
    await exec('touch', [`${tempDir}/a`]);
    await exec('cp', ['--reflink=auto', `${tempDir}/a`, `${tempDir}/b`]);
    return true;
  } catch {
    return false;
  } finally {
    if (tempDir !== null) {
      await exec('rm', ['-rf', tempDir]).catch(() => {
        console.warn(`[WorktreeFileSync] Could not remove the cp check folder ${tempDir}`);
      });
    }
  }
}

function isNodeModulesPath(relativePath: string): boolean {
  return relativePath === 'node_modules' || relativePath.endsWith('/node_modules');
}

/**
 * True when this node_modules folder should not be copied because the install
 * that follows links it from the package manager's store.
 *
 * Covers the root folder and workspace packages' folders, which the root
 * install rebuilds. A subfolder with a lockfile of its own is a separate
 * project that Pane never installs, so its node_modules is still copied,
 * unless the root lockfile lists that subfolder as a workspace package (a
 * stray lockfile left in one, as in a repo that moved from npm to pnpm).
 */
async function leftToInstall(run: SyncRun, relativePath: string): Promise<boolean> {
  const normalized = relativePath.replace(/\\/g, '/');
  if (!isNodeModulesPath(normalized)) return false;

  run.installLinksNodeModules ??= installLinksNodeModules(run);
  if (!(await run.installLinksNodeModules)) return false;

  const parent = normalized.slice(0, -'node_modules'.length).replace(/\/$/, '');
  if (parent.length > 0) {
    // The importers come first: they are one read, and the lockfile check is one per folder.
    run.workspaceFolders ??= pnpmWorkspaceFolders(run);
    if (!(await run.workspaceFolders).has(parent) && await hasLockFile(run, envJoin(run.environment, run.mainRepoPath, parent))) return false;
  }
  run.nodeModulesCopySkipped = true;
  return true;
}

/**
 * The folders `pnpm install` at the root installs into: the `importers` of
 * the root pnpm-lock.yaml, as repo-relative `/`-separated paths. Empty when
 * the lockfile cannot be read, which keeps the copy for every subfolder that
 * has a lockfile.
 */
async function pnpmWorkspaceFolders(run: SyncRun): Promise<ReadonlySet<string>> {
  const lockPath = envJoin(run.environment, run.mainRepoPath, 'pnpm-lock.yaml');
  try {
    let importerLines: string[];
    if (run.environment === 'windows') {
      importerLines = importerKeyLines(await fs.promises.readFile(lockPath, 'utf8'));
    } else {
      // Only the importer keys come back: a lockfile can run to megabytes.
      // A CRLF lockfile's blank lines are a lone carriage return, which must not end the section.
      const program = '/^importers:/{f=1;next} /^[^ \\r]/{f=0} f&&/^  [^ \\r]/';
      const { stdout } = await runFile(run, 'awk', [program, lockPath], run.mainRepoPath, { silent: true, timeout: PROGRAM_CHECK_TIMEOUT_MS });
      importerLines = stdout.split('\n');
    }
    return new Set(importerLines.map(importerPath).filter((folder) => folder.length > 0 && folder !== '.'));
  } catch {
    return new Set();
  }
}

/** The lines of a pnpm-lock.yaml that name an importer: two-space keys under `importers:`. */
function importerKeyLines(lockText: string): string[] {
  const lines: string[] = [];
  let inImporters = false;
  for (const line of lockText.split(/\r?\n/)) {
    if (line.startsWith('importers:')) {
      inImporters = true;
    } else if (/^[^ ]/.test(line)) {
      inImporters = false;
    } else if (inImporters && /^ {2}[^ ]/.test(line)) {
      lines.push(line);
    }
  }
  return lines;
}

/** `  packages/app:` or `  'packages/my app':` to `packages/app`. */
function importerPath(keyLine: string): string {
  return keyLine.trim().replace(/:$/, '').replace(/^(['"])(.*)\1$/, '$2').replace(/\/+$/, '');
}

/**
 * macOS keeps its copy: it is already a clone, so skipping it saves no disk.
 * A package manager that cannot be run where the project's commands run (for
 * a WSL project, inside the distro) keeps the copy too, or the worktree would
 * end with no dependencies at all.
 */
async function installLinksNodeModules(run: SyncRun): Promise<boolean> {
  if (run.environment === 'macos' || run.installCommand === null) return false;
  const install = storeLinkingInstallProgram(run.installCommand, run.environment);
  if (install === null) return false;
  try {
    // A fixed string with no path in it. It goes through the shell so that Windows can run a
    // pnpm.cmd; the executor finds it on the PATH, never in the main checkout (windowsProgram.ts).
    await run.commandRunner.execAsync(install.checkCommand, run.mainRepoPath, {
      silent: true,
      timeout: PROGRAM_CHECK_TIMEOUT_MS,
    });
    return true;
  } catch {
    run.installProgramNotRun = install.displayName;
    return false;
  }
}

async function hasLockFile(run: SyncRun, directory: string): Promise<boolean> {
  return (await existingPaths(run, LOCK_FILES.map(({ file }) => envJoin(run.environment, directory, file)))).size > 0;
}

/**
 * Which of these main checkout paths exist. A WSL project asks with one command, since each one
 * is a round trip into the distro. `test -e` follows links as `existsAt` does, so a dangling link
 * does not count. find exits 1 when a path is missing.
 */
async function existingPaths(run: SyncRun, paths: string[]): Promise<ReadonlySet<string>> {
  const { commandRunner, environment, mainRepoPath } = run;
  if (paths.length === 0) return new Set();
  if (environment !== 'wsl') {
    const found = await Promise.all(paths.map((candidate) => existsAt(candidate, commandRunner, environment, mainRepoPath)));
    return new Set(paths.filter((_, index) => found[index]));
  }
  try {
    const { stdout } = await runFile(run, 'find', [...paths, '-maxdepth', '0', '-exec', 'test', '-e', '{}', ';', '-print'], mainRepoPath, { silent: true, okExitCodes: [1] });
    return new Set(stdout.split('\n').filter(Boolean));
  } catch {
    return new Set();
  }
}

/**
 * Ensures the parent directory of `destPath` exists.
 * Must be called BEFORE every copy to prevent a recursive `cp` from copying INTO an
 * existing directory and causing double-nesting (e.g. dest/node_modules/node_modules).
 *
 * @param cwd - A known-existing directory to use as the working directory for
 *              the mkdir command. Never pass `parentDir` itself because it may
 *              not exist yet, which would cause an ENOENT on the chdir call.
 */
async function ensureParentDir(
  destPath: string,
  run: SyncRun,
  cwd: string,
): Promise<void> {
  if (run.environment === 'windows') {
    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  } else {
    await runFile(run, 'mkdir', ['-p', path.posix.dirname(destPath)], cwd);
  }
}

/**
 * Returns true if the path exists (file or directory).
 *
 * Local paths are read with Node. A WSL project asks the distro with `test -e`:
 * Node would go through the slow `\\wsl$` share.
 */
async function existsAt(
  filePath: string,
  commandRunner: CommandRunner,
  environment: ProjectEnvironment,
  cwd: string,
): Promise<boolean> {
  if (environment !== 'wsl') {
    try {
      await fs.promises.stat(filePath);
      return true;
    } catch {
      return false;
    }
  }
  try {
    await commandRunner.execFile('test', ['-e', filePath], cwd, { silent: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns true if `filePath` is a regular file (not a directory).
 *
 * Local paths are read with Node, a WSL project's with `test -f` (see `existsAt`).
 */
async function isFilePath(
  filePath: string,
  commandRunner: CommandRunner,
  environment: ProjectEnvironment,
  cwd: string,
): Promise<boolean> {
  if (environment !== 'wsl') {
    try {
      const stat = await fs.promises.stat(filePath);
      return stat.isFile();
    } catch {
      return false;
    }
  }
  try {
    await commandRunner.execFile('test', ['-f', filePath], cwd, { silent: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds all items matching `pattern` recursively under `repoPath`.
 *
 * Supported patterns:
 *   - `node_modules`  → directories named "node_modules", skipping nested ones
 *   - `.env*`         → files matching the .env* glob, skipping node_modules subtrees
 *
 * Nothing looks inside a node_modules folder unless the entry itself names a path in one
 * (`node_modules/.prisma`).
 *
 * Windows native lists with the `glob` package; all other environments (linux/macos/wsl) use `find`.
 */
async function findRecursiveMatches(run: SyncRun, pattern: string, recursive: boolean): Promise<string[]> {
  // A listing that fails is thrown, so the caller reports it: swallowed, it looks like "nothing to copy".
  const matchPatterns = buildMatchPatterns(pattern, recursive);
  const insideNodeModules = namesPathInNodeModules(pattern);
  if (run.environment === 'windows') {
    return findRecursiveMatchesWindows(run, matchPatterns, insideNodeModules);
  }
  const listing = insideNodeModules ? listUnix(run, true) : run.prunedListing ??= listUnix(run, false);
  const matches = globMatcher(matchPatterns);
  return (await listing).filter((absolutePath) => {
    const relativePath = path.posix.relative(run.mainRepoPath, absolutePath);
    return relativePath.length > 0 && !relativePath.startsWith('..') && matches(relativePath);
  });
}

async function listUnix(run: SyncRun, insideNodeModules: boolean): Promise<string[]> {
  const { mainRepoPath: repoPath, commandRunner } = run;
  const nodeModules = insideNodeModules ? [] : ['-name', 'node_modules', '!', '-path', repoPath, '-print', '-prune', '-o'];
  const { stdout } = await commandRunner.execFile(
    'find',
    [repoPath, '-maxdepth', '5', '(', '-path', `${repoPath}/.git`, '-o', '(', '-type', 'd', '-name', 'worktrees', '!', '-path', repoPath, ')', ')', '-prune', '-o', ...nodeModules, '-print'],
    repoPath,
  );
  return stdout.trim().split('\n').filter(Boolean);
}

async function findRecursiveMatchesWindows(run: SyncRun, patterns: string[], insideNodeModules: boolean): Promise<string[]> {
  // Checked by name, which is far cheaper than ignore patterns. The checkout itself may have any name.
  const below = (item: { name: string; relative(): string }, name: string) => item.name === name && item.relative() !== '';
  const leftOut = (item: { name: string; relative(): string }) => below(item, '.git') || below(item, 'worktrees');
  const search = new Glob(patterns, {
    cwd: run.mainRepoPath,
    // Folders one entry read are not read again for the next.
    scurry: run.scurry,
    dot: true,
    nodir: false,
    absolute: true,
    follow: false,
    ignore: {
      ignored: leftOut,
      // node_modules itself still matches.
      childrenIgnored: (folder) => leftOut(folder) || (!insideNodeModules && below(folder, 'node_modules')),
    },
  });
  run.scurry = search.scurry;
  return search.walk();
}

/** Why a copy failed: a shell command's stderr when it wrote one, since its message starts with the whole command. */
function failureReason(err: Error): string {
  let stderr = '';
  try {
    stderr = decodeBoundary(err, boundary.object({ stderr: boundary.optional(boundary.string) })).stderr?.trim() ?? '';
  } catch {
    // Errors that did not come from a shell command have no stderr.
  }
  return stderr || err.message;
}

/**
 * Refuses, for a WSL project, a file or folder name with a character that means something to a
 * shell. `CommandRunner` quotes names for bash; this is a second guard, so that a name from the
 * repository never runs as a command. Such a path is not copied and is reported instead. The
 * other platforms need no check: see `runFile`.
 */
function assertSafeForWsl(environment: ProjectEnvironment, relativePath: string): void {
  if (environment !== 'wsl') return;
  if (/[$`"\\\n\r]/.test(relativePath)) {
    throw new Error('not copied: its name contains a character the WSL shell would rewrite ($, `, ", \\ or a line break)');
  }
}

/**
 * Copies a root folder's children, leaving out generated ones (nested worktrees).
 *
 * `! -exec cp ... ; -exec false {} +` makes find exit 1 when any cp failed, after it has
 * tried the rest: a plain `-exec cp ... ;` would report nothing. find does the looping, so no
 * shell reads the names.
 */
async function copyRootDirectoryExcludingGeneratedChildren(
  srcPath: string,
  destPath: string,
  run: SyncRun,
): Promise<void> {
  const { environment } = run;
  if (environment === 'windows') {
    await fs.promises.mkdir(destPath, { recursive: true });
    const children = await fs.promises.readdir(srcPath, { withFileTypes: true });
    for (const child of children) {
      if (isGeneratedWorkspaceSegment(child.name)) continue;
      await fs.promises.cp(
        path.join(srcPath, child.name),
        path.join(destPath, child.name),
        { recursive: true, force: false, errorOnExist: false, preserveTimestamps: true },
      );
    }
    return;
  }

  await runFile(run, 'mkdir', ['-p', destPath], srcPath);
  const excluded = Array.from(GENERATED_WORKSPACE_DIR_NAMES).flatMap((name) => ['!', '-name', name]);
  await runFile(
    run,
    'find',
    [srcPath, '-mindepth', '1', '-maxdepth', '1', ...excluded, '!', '-exec', 'cp', ...await posixDirectoryCopyFlags(run), '{}', `${destPath}/`, ';', '-exec', 'false', '{}', '+'],
    srcPath,
    { timeout: COPY_TIMEOUT_MS },
  );
}

/**
 * Copies a single root-level entry from main repo into the worktree.
 * Only copies if the source exists AND the destination is missing.
 */
async function copyRootEntry(
  worktreePath: string,
  entry: WorktreeFileSyncEntry,
  run: SyncRun,
): Promise<void> {
  const { mainRepoPath, commandRunner, environment } = run;
  const entryPath = normalizeSyncPath(entry.path);
  if (entryPath.length === 0) return;
  assertSafeForWsl(environment, entryPath);

  const srcPath = envJoin(environment, mainRepoPath, entryPath);
  const destPath = envJoin(environment, worktreePath, entryPath);

  run.existingRootSources ??= existingPaths(run, run.rootSources);
  if (!(await run.existingRootSources).has(srcPath)) return;
  if (await leftToInstall(run, entryPath)) return;

  const destExists = await existsAt(destPath, commandRunner, environment, worktreePath);
  if (destExists) return;

  const isFile = await isFilePath(srcPath, commandRunner, environment, mainRepoPath);
  if (!isFile && !isExplicitGeneratedWorkspaceEntry(entryPath)) {
    await copyRootDirectoryExcludingGeneratedChildren(srcPath, destPath, run);
    return;
  }

  await ensureParentDir(destPath, run, worktreePath);
  await fastCopy(srcPath, destPath, run, isFile);
}

/**
 * Finds all recursive matches of `entry.path` in the main repo and copies any
 * that are missing from the worktree. Returns the failures encountered so the
 * caller can surface them; individual failures never abort remaining matches.
 */
async function copyRecursiveMatches(
  worktreePath: string,
  entry: WorktreeFileSyncEntry,
  run: SyncRun,
): Promise<WorktreeFileSyncFailure[]> {
  const { mainRepoPath, commandRunner, environment } = run;
  const entryPath = normalizeSyncPath(entry.path);
  if (entryPath.length === 0) return [];

  const matches = await findRecursiveMatches(run, entryPath, entry.recursive);

  const failures: WorktreeFileSyncFailure[] = [];
  for (const matchPath of matches) {
    const relativePath = envRelative(environment, mainRepoPath, matchPath);
    if (shouldSkipMatch(relativePath)) continue;

    try {
      assertSafeForWsl(environment, relativePath);
      if (await leftToInstall(run, relativePath)) continue;

      const destPath = envJoin(environment, worktreePath, relativePath);

      const destExists = await existsAt(destPath, commandRunner, environment, worktreePath);
      if (destExists) continue;

      await ensureParentDir(destPath, run, worktreePath);
      const isFile = await isFilePath(matchPath, commandRunner, environment, mainRepoPath);
      await fastCopy(matchPath, destPath, run, isFile);
    } catch (err) {
      console.error(`[WorktreeFileSync] Failed to copy match "${matchPath}":`, err);
      failures.push({ path: relativePath, reason: err instanceof Error ? failureReason(err) : String(err) });
      // Continue with remaining matches, best effort
    }
  }
  return failures;
}

/** A root package.json's declared package manager wins over lockfile detection. */
async function packageManagerInstallCommand(run: SyncRun): Promise<string | null> {
  const { environment, mainRepoPath } = run;
  const packageJsonPath = envJoin(environment, mainRepoPath, 'package.json');
  let content: string;
  try {
    content = environment === 'windows'
      ? await fs.promises.readFile(packageJsonPath, 'utf8')
      : (await runFile(run, 'cat', ['--', packageJsonPath], mainRepoPath, { silent: true })).stdout;
  } catch {
    // No root package.json. Asking first would be one more round trip into a WSL distro.
    return null;
  }
  try {
    const json = decodeBoundary(JSON.parse(content), packageJsonSchema);
    // Corepack may append `+sha...` integrity metadata; only the leading manager selects the install.
    const manager = /^(pnpm|npm|yarn|bun)(?:@|$)/.exec(json.packageManager?.trim() ?? '')?.[1];
    return manager ? `${manager} install` : null;
  } catch (err) {
    console.warn('[WorktreeFileSync] Could not read packageManager from package.json; falling back to lockfiles:', err);
    return null;
  }
}

interface DetectedInstallCommand {
  command: string | null;
  setupLines: string[];
}

/** Resolves the declared package manager first, then root lockfiles in priority order. */
async function detectInstallCommand(run: SyncRun): Promise<DetectedInstallCommand> {
  const declared = await packageManagerInstallCommand(run);
  if (declared !== null) return { command: declared, setupLines: [] };

  const lockPath = (file: string) => envJoin(run.environment, run.mainRepoPath, file);
  const existing = await existingPaths(run, LOCK_FILES.map(({ file }) => lockPath(file)));
  const present = LOCK_FILES.filter(({ file }) => existing.has(lockPath(file)));
  const selected = present[0];
  if (!selected) return { command: null, setupLines: [] };
  if (present.length === 1) return { command: selected.command, setupLines: [] };

  const others = present.slice(1).map(({ file }) => file).join(', ');
  const line = `Multiple root lockfiles found; using ${selected.file}. Also present: ${others}.`;
  console.warn(`[WorktreeFileSync] ${line}`);
  return { command: selected.command, setupLines: [line] };
}

/** Whether an entry copies one path at the repository root, rather than every match of a pattern. */
function isRootEntry(entry: WorktreeFileSyncEntry, normalizedPath: string): boolean {
  if (entryHasGlobPattern(normalizedPath)) return false;
  return !entry.recursive || isExplicitGeneratedWorkspaceEntry(normalizedPath);
}

/** Where a root entry is copied from, or nothing for any other entry and for one its copy will refuse. */
function rootSource(run: SyncRun, entry: WorktreeFileSyncEntry): string[] {
  try {
    const entryPath = normalizeSyncPath(entry.path);
    if (entryPath.length === 0 || !isRootEntry(entry, entryPath)) return [];
    assertSafeForWsl(run.environment, entryPath);
    return [envJoin(run.environment, run.mainRepoPath, entryPath)];
  } catch {
    return [];
  }
}

/**
 * Heavyweight entries (node_modules) can take tens of seconds to copy, so
 * they must never delay small/critical entries like .env files.
 */
function isHeavyweightEntry(entry: WorktreeFileSyncEntry): boolean {
  const name = entry.path.trim();
  return name === 'node_modules' || name.endsWith('/node_modules');
}

export const worktreeFileSyncService = {
  /**
   * Detects the package manager, copies the enabled sync entries from
   * `mainRepoPath` into `worktreePath`, and returns the install command.
   *
   * node_modules is left out when that install links it from a store (pnpm on
   * Windows, Linux and WSL): the caller must run the returned install. An
   * `installCommandOverride` replaces automatic detection; false disables the
   * install but leaves the configured file copies unchanged.
   *
   * Small/critical entries (.env*, config dirs) are always copied before
   * heavyweight directories like node_modules, regardless of the order in the
   * persisted config, so credentials land quickly even on large repos.
   *
   * This method is best-effort: individual copy failures are caught, logged,
   * and reported in the returned `failures` array without aborting the rest
   * of the sync. The method itself never throws.
   */
  async syncWorktree(
    mainRepoPath: string,
    worktreePath: string,
    commandRunner: CommandRunner,
    environment: ProjectEnvironment,
    entries: WorktreeFileSyncEntry[],
    installCommandOverride?: string | false,
  ): Promise<WorktreeFileSyncResult> {
    const failures: WorktreeFileSyncFailure[] = [];
    let setupLines: string[] = [];
    const run: SyncRun = { mainRepoPath, commandRunner, environment, installCommand: null, nodeModulesCopySkipped: false, installProgramNotRun: null, rootSources: [] };
    try {
      // The install is picked first because it decides whether node_modules is copied.
      if (installCommandOverride === undefined) {
        const detected = await detectInstallCommand(run);
        run.installCommand = detected.command;
        setupLines = detected.setupLines;
      } else {
        run.installCommand = installCommandOverride === false ? null : installCommandOverride;
      }
      const enabledEntries = entries.filter((e) => e.enabled && e.path.trim().length > 0);
      const orderedEntries = [
        ...enabledEntries.filter((e) => !isHeavyweightEntry(e)),
        ...enabledEntries.filter(isHeavyweightEntry),
      ];
      run.rootSources = enabledEntries.flatMap((entry) => rootSource(run, entry));

      for (const entry of orderedEntries) {
        try {
          if (isRootEntry(entry, normalizeSyncPath(entry.path))) {
            await copyRootEntry(worktreePath, entry, run);
          } else {
            const matchFailures = await copyRecursiveMatches(worktreePath, entry, run);
            failures.push(...matchFailures);
          }
        } catch (err) {
          console.error(`[WorktreeFileSync] Failed to sync entry "${entry.path}":`, err);
          failures.push({ path: entry.path, reason: err instanceof Error ? failureReason(err) : String(err) });
          // Continue with next entry, best effort
        }
      }

      return { installCommand: run.installCommand, setupLines, failures, nodeModulesCopySkipped: run.nodeModulesCopySkipped, installProgramNotRun: run.installProgramNotRun };
    } catch (err) {
      console.error('[WorktreeFileSync] syncWorktree failed:', err);
      failures.push({ path: 'worktree files', reason: err instanceof Error ? failureReason(err) : String(err) });
      return { installCommand: run.installCommand, setupLines, failures, nodeModulesCopySkipped: run.nodeModulesCopySkipped, installProgramNotRun: run.installProgramNotRun };
    }
  },
};
