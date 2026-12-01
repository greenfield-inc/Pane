import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Where Pane finds the programs it starts on native Windows.
 *
 * Windows looks for a program named without a folder (`git`, `pnpm`) in the working folder
 * before the PATH: Node does so for a program it starts directly, and `cmd` does so for a
 * command line. Pane's working folders are repositories, so a tracked `git.exe` or `pnpm.cmd`
 * would run in place of the real one. Everything here finds the program on the PATH instead,
 * never in the working folder or anywhere else inside its repository, so Pane can start it by
 * full path. `commandExecutor.ts` applies it to every command; code that starts a program
 * itself calls `windowsProgramToStart`.
 *
 * Windows paths are handled with `path.win32` throughout, so the pure parts behave the same
 * (and are tested) on every OS.
 */

const win = path.win32;

/** The extensions Pane starts, in the order tried when PATHEXT does not say. */
const DEFAULT_EXTENSIONS = ['.com', '.exe', '.bat', '.cmd'];
/** What Node can start without a shell. Batch files need `cmd`. */
export const DIRECT_START_EXTENSIONS: readonly string[] = ['.exe', '.com'];
const BATCH_EXTENSIONS = new Set(['.bat', '.cmd']);

/** How long a found program or a repository root is remembered. Short, so a new install is noticed. */
const REMEMBER_MS = 30_000;
const REMEMBER_LIMIT = 500;

/**
 * The Windows folder. `SystemRoot` is used only when it is a full path with a drive or share:
 * anything else would be read relative to the working folder.
 */
function windowsFolder(): string {
  const root = process.env.SystemRoot ?? process.env.windir ?? '';
  return win.isAbsolute(root) && win.parse(root).root.length > 1 ? win.normalize(root) : 'C:\\Windows';
}

/** A program that ships with Windows (`robocopy.exe`, `taskkill.exe`), by full path. */
export function windowsSystemProgram(name: string): string {
  return win.join(windowsFolder(), 'System32', name);
}

/**
 * `cmd.exe` by full path. Node's default is `%ComSpec%`, or a bare `cmd.exe` when that is
 * missing, and a bare name is looked up in the working folder first.
 */
export function windowsCommandShell(): string {
  return windowsSystemProgram('cmd.exe');
}

export interface WindowsProgramLookup {
  /** The folder the program will run in. It, and the repository it belongs to, are never searched. */
  cwd?: string;
  /** The PATH to search. Defaults to Pane's own. */
  path?: string;
  /** Defaults to Pane's own PATHEXT. */
  pathExt?: string;
  /** Restrict the search to these extensions (lower case, with the dot). */
  extensions?: readonly string[];
}

/** Whether `name` leaves the folder to Windows: no drive, no slash. */
export function isBareProgramName(name: string): boolean {
  return name.length > 0 && !/[\\/:]/.test(name);
}

function folderKey(folder: string): string {
  return win.resolve(folder).replace(/\\+$/, '').toLowerCase();
}

function isInside(folder: string, parent: string): boolean {
  return folder === parent || folder.startsWith(`${parent}\\`);
}

const repositoryRoots = new Map<string, { root: string; at: number }>();
const foundPrograms = new Map<string, { file: string; at: number }>();

/** Forget remembered lookups (tests, and after the PATH setting changes). */
export function clearWindowsProgramCache(): void {
  repositoryRoots.clear();
  foundPrograms.clear();
}

function remember<V>(memory: Map<string, V>, key: string, value: V): void {
  if (memory.size >= REMEMBER_LIMIT) memory.clear();
  memory.set(key, value);
}

interface OffLimits {
  /** The working folder. */
  exact: string;
  /** A folder that is off limits with everything inside it, when there is one. */
  tree: string | null;
}

/**
 * The folders a program must not come from, for a command running in `cwd`: the nearest folder
 * above it that holds `.git` (a repository or a worktree), and everything inside. The home
 * folder and anything above it never count as a repository, so tools installed under a home
 * folder kept in git are still found; then only `cwd` itself is off limits.
 */
function offLimits(cwd: string): OffLimits {
  const exact = folderKey(cwd);
  const remembered = repositoryRoots.get(exact);
  if (remembered && Date.now() - remembered.at < REMEMBER_MS) {
    return { exact, tree: remembered.root || null };
  }
  const home = folderKey(os.homedir());
  let tree = '';
  for (let folder = exact; ; folder = win.dirname(folder)) {
    if (isInside(home, folder)) break;
    if (fs.existsSync(win.join(folder, '.git'))) {
      tree = folder;
      break;
    }
    if (win.dirname(folder) === folder) break;
  }
  // A folder that is no repository is still off limits with everything in it.
  if (!tree && !isInside(home, exact)) tree = exact;
  remember(repositoryRoots, exact, { root: tree, at: Date.now() });
  return { exact, tree: tree || null };
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function extensionsToTry(name: string, lookup: WindowsProgramLookup): string[] {
  const fromPathExt = (lookup.pathExt ?? process.env.PATHEXT ?? '')
    .split(';')
    .map(ext => ext.trim().toLowerCase())
    .filter(ext => DEFAULT_EXTENSIONS.includes(ext));
  const allowed = lookup.extensions ?? DEFAULT_EXTENSIONS;
  const ordered = (fromPathExt.length > 0 ? fromPathExt : DEFAULT_EXTENSIONS).filter(ext => allowed.includes(ext));
  // A name that already ends in one of them is looked up as written.
  const own = win.extname(name).toLowerCase();
  if (allowed.includes(own)) return [''];
  return ordered;
}

/**
 * The full path of the program Windows should start for `name`, or null when the PATH has none.
 * Searches the PATH's folders in order, then the Windows folders (as Windows itself does), and
 * skips every folder that is not a full path or lies in the working folder's repository.
 * A name that already includes a folder is returned as written: the caller chose the file.
 */
export function findWindowsProgram(name: string, lookup: WindowsProgramLookup = {}): string | null {
  if (!isBareProgramName(name)) return name;
  const searchPath = lookup.path ?? process.env.PATH ?? '';
  const extensions = extensionsToTry(name, lookup);
  const limits = lookup.cwd ? offLimits(lookup.cwd) : null;
  const allowed = (folder: string): boolean => {
    if (!limits) return true;
    const key = folderKey(folder);
    return key !== limits.exact && !(limits.tree && isInside(key, limits.tree));
  };

  // Remembered per program and PATH, not per working folder: the answer is checked against this folder's limits.
  const memoryKey = `${name.toLowerCase()}\0${extensions.join(';')}\0${searchPath}`;
  const remembered = foundPrograms.get(memoryKey);
  if (remembered && Date.now() - remembered.at < REMEMBER_MS && allowed(win.dirname(remembered.file))) {
    return remembered.file;
  }

  const folders = searchPath.split(';').map(entry => entry.trim().replace(/^"(.*)"$/, '$1'));
  folders.push(win.join(windowsFolder(), 'System32'), windowsFolder());
  let unrestricted = true;
  for (const folder of folders) {
    // A relative entry (".", "bin", "") is read inside the working folder.
    if (!win.isAbsolute(folder) || win.parse(folder).root.length <= 1) continue;
    if (!allowed(folder)) {
      unrestricted = false;
      continue;
    }
    for (const extension of extensions) {
      const file = win.join(folder, `${name}${extension}`);
      if (isFile(file)) {
        // Only an answer no limit shaped is true for every working folder.
        if (unrestricted) remember(foundPrograms, memoryKey, { file, at: Date.now() });
        return file;
      }
    }
  }
  return null;
}

/**
 * The error Node gives for a program that does not exist, for a program the PATH does not have.
 * Callers already read `code === 'ENOENT'` as "not installed".
 */
export function programNotFoundError(name: string, args: readonly string[] = []): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException & { spawnargs?: readonly string[] } = new Error(
    `spawn ${name} ENOENT: ${name} is not on the PATH (the working folder is not searched)`,
  );
  error.code = 'ENOENT';
  error.errno = -4058;
  error.syscall = `spawn ${name}`;
  error.path = name;
  error.spawnargs = args;
  return error;
}

/**
 * What to hand to `spawn` or `execFile` for `name` when the child runs in `cwd`. On native
 * Windows: its full path from the PATH, never the working folder; throws Node's ENOENT when the
 * PATH has none. Everywhere else, and for a name that already includes a folder: `name`.
 */
export function windowsProgramToStart(name: string, lookup: WindowsProgramLookup = {}, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32' || !isBareProgramName(name)) return name;
  const found = findWindowsProgram(name, { extensions: DIRECT_START_EXTENSIONS, ...lookup });
  if (found === null) throw programNotFoundError(name);
  return found;
}

/** Commands `cmd` runs itself, with no program lookup. */
const CMD_BUILTINS = new Set([
  'assoc', 'break', 'cd', 'chdir', 'cls', 'color', 'copy', 'date', 'del', 'dir', 'echo', 'endlocal', 'erase', 'exit',
  'ftype', 'md', 'mkdir', 'mklink', 'move', 'path', 'pause', 'popd', 'prompt', 'pushd', 'rd', 'rem', 'ren', 'rename',
  'rmdir', 'set', 'setlocal', 'shift', 'time', 'title', 'type', 'ver', 'verify', 'vol',
]);

export interface SafeWindowsCommandLine {
  /** The line to give `cmd`. */
  command: string;
  /** The full paths written into it. */
  programs: string[];
  /**
   * True when a program could not be named by full path, so `cmd` must be told not to look in
   * the working folder (`NoDefaultCurrentDirectoryInExePath`). The line is then left as written.
   */
  lookupGuard: boolean;
}

interface Segment {
  start: number;
  end: number;
}

/** Splits a `cmd` line at `&&`, `||`, `&` and `|` outside quotes. Null when the line uses syntax this does not read. */
function splitCommandLine(command: string): Segment[] | null {
  const segments: Segment[] = [];
  let start = 0;
  let quoted = false;
  for (let index = 0; index < command.length; index++) {
    const char = command[index];
    if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && (char === '^' || char === '(' || char === ')')) {
      return null;
    } else if (!quoted && char === '&' && /[<>]/.test(command[index - 1] ?? '')) {
      // `2>&1` copies a handle; it does not join commands.
    } else if (!quoted && (char === '&' || char === '|')) {
      segments.push({ start, end: index });
      if (command[index + 1] === char) index++;
      start = index + 1;
    }
  }
  if (quoted) return null;
  segments.push({ start, end: command.length });
  return segments;
}

/**
 * Rewrites a `cmd` command line so every program it starts is named by full path, found by
 * `find` (which must not look in the working folder). `cmd` then has nothing to look up.
 *
 * Reads plain lines: programs with arguments, joined by `&&`, `||`, `&` or `|`, with quotes and
 * trailing redirection. For anything else (brackets, `^`, `call`, `for`, a variable as the
 * program) or a program `find` does not have, the line is returned unchanged with
 * `lookupGuard`, and the caller blocks the working folder the blunt way.
 */
export function safeWindowsCommandLine(
  command: string,
  find: (name: string) => string | null,
  options: { /** Leave a program `find` does not have as written, and rewrite the rest. */ keepUnfound?: boolean } = {},
): SafeWindowsCommandLine {
  const asWritten: SafeWindowsCommandLine = { command, programs: [], lookupGuard: true };
  const segments = splitCommandLine(command);
  if (segments === null) return asWritten;

  let rewritten = '';
  let copiedTo = 0;
  let unfound = false;
  const programs: string[] = [];
  for (const segment of segments) {
    const text = command.slice(segment.start, segment.end);
    const lead = text.length - text.trimStart().length;
    const body = text.slice(lead);
    const token = /^"([^"]*)"(?=\s|$)|^[^\s"<>=,;@%!]+(?=\s|$|[<>])/.exec(body);
    if (!token) return asWritten;
    const name = token[1] ?? token[0];
    if (name.length === 0) return asWritten;
    if (CMD_BUILTINS.has(name.toLowerCase()) && token[1] === undefined) continue;
    // Unquoted, `cmd` reads `tool/x` as the program `tool` with a switch.
    if (token[1] === undefined && name.includes('/')) return asWritten;
    if (!isBareProgramName(name)) continue;
    if (['call', 'start', 'for', 'if'].includes(name.toLowerCase())) return asWritten;
    const found = find(name);
    if (found === null && options.keepUnfound) {
      unfound = true;
      continue;
    }
    // `cmd` expands %NAME% even inside quotes.
    if (found === null || /[%"]/.test(found)) return asWritten;
    const tokenStart = segment.start + lead;
    rewritten += `${command.slice(copiedTo, tokenStart)}"${found}"`;
    copiedTo = tokenStart + token[0].length;
    programs.push(found);
  }
  return { command: rewritten + command.slice(copiedTo), programs, lookupGuard: unfound };
}

/**
 * Whether a batch file found on the PATH (`pnpm.cmd`, `npm.cmd`) could start a program out of
 * `cwd`. A batch file's own commands are looked up by `cmd`, working folder first: an npm shim
 * with no `node.exe` beside it runs `node`, and a `node.exe` in the repository would answer.
 * True when the working folder holds a program whose name appears in the batch file, and when
 * that cannot be worked out.
 */
export function batchFileCouldStartFrom(batchFile: string, cwd: string): boolean {
  if (!BATCH_EXTENSIONS.has(win.extname(batchFile).toLowerCase())) return false;
  try {
    if (fs.statSync(batchFile).size > 256 * 1024) return true;
    const text = fs.readFileSync(batchFile, 'utf8').toLowerCase();
    const words = new Set(text.split(/[^a-z0-9_.-]+/));
    return fs.readdirSync(cwd).some((entry) => {
      const extension = win.extname(entry).toLowerCase();
      if (!DEFAULT_EXTENSIONS.includes(extension)) return false;
      const lower = entry.toLowerCase();
      return words.has(lower) || words.has(lower.slice(0, -extension.length));
    });
  } catch {
    return true;
  }
}

/** The variable that makes `cmd` (and nothing else) skip the working folder when it looks for a program. */
const LOOKUP_GUARD = { NoDefaultCurrentDirectoryInExePath: '1' };

/**
 * Extra environment for a batch file Pane starts in `cwd` by full path: the guard when the
 * batch file could itself start a program out of `cwd`, nothing otherwise. Every program the
 * batch file starts inherits it, so it is added only when needed.
 */
export function windowsLookupGuardEnv(program: string, cwd: string | undefined, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (platform !== 'win32' || !cwd) return {};
  return batchFileCouldStartFrom(program, cwd) ? { ...LOOKUP_GUARD } : {};
}

export interface WindowsShellCommandOptions {
  /** The folder the line runs in. */
  cwd: string;
  /** The PATH the line will run with. */
  path?: string;
  env: NodeJS.ProcessEnv;
  /** A shell the caller chose. Anything but `cmd` reads the line its own way, so only the shell is found. */
  shell?: string;
  /**
   * The line was written by the person or the project (a run script, an IDE command), not by
   * Pane. Its programs still come from the PATH when the PATH has them, but one it does not have
   * may be a script in the working folder (`build.cmd`), as in a terminal.
   */
  localPrograms?: boolean;
}

/** What to hand to `exec` or `spawn` in place of the line and its options. */
export interface WindowsShellCommand {
  command: string;
  shell: string;
  env: NodeJS.ProcessEnv;
}

/**
 * How to run a `cmd` command line in `cwd` without `cmd` looking for a program there.
 *
 * - The shell is `cmd.exe` by full path (Node's default is `%ComSpec%`, or a bare `cmd.exe`).
 * - Each program in the line is replaced by its full path from the PATH, so `cmd` looks nothing up
 *   and the programs it starts inherit an untouched environment: an install's lifecycle scripts
 *   run as they do from a terminal.
 * - Where that cannot be done (a program the PATH does not have, syntax the rewrite does not read,
 *   a batch file that would itself run a program the working folder holds), the line runs as
 *   written with `NoDefaultCurrentDirectoryInExePath`, which makes `cmd` skip the working folder.
 *   That variable is inherited by everything the line starts, so it is the fallback, not the rule.
 */
export function windowsShellCommand(command: string, options: WindowsShellCommandOptions): WindowsShellCommand {
  const { cwd, env } = options;
  const lookup = { cwd, path: options.path };
  if (options.shell !== undefined && !/^(?:.*[\\/])?cmd(?:\.exe)?$/i.test(options.shell)) {
    return { command, shell: windowsProgramToStart(options.shell, lookup, 'win32'), env };
  }
  const line = safeWindowsCommandLine(command, name => findWindowsProgram(name, lookup), { keepUnfound: options.localPrograms });
  const guard = options.localPrograms
    ? false
    : line.lookupGuard || line.programs.some(program => batchFileCouldStartFrom(program, cwd));
  return { command: line.command, shell: windowsCommandShell(), env: guard ? { ...env, ...LOOKUP_GUARD } : env };
}
