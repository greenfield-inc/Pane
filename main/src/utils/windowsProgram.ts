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
const DIRECT_START_EXTENSIONS: readonly string[] = ['.exe', '.com'];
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
function isBareProgramName(name: string): boolean {
  return name.length > 0 && !/[\\/:]/.test(name);
}

function folderKey(folder: string): string {
  return win.resolve(folder).replace(/\\+$/, '').toLowerCase();
}

function isInside(folder: string, parent: string): boolean {
  return folder === parent || folder.startsWith(`${parent}\\`);
}

const repositoryRoots = new Map<string, { trees: string[]; at: number }>();
const foundPrograms = new Map<string, { file: string | null; at: number }>();

/** Forget remembered lookups (tests). A changed PATH needs no clearing: it is part of each key. */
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
  /** Folders that are off limits with everything inside them. */
  trees: string[];
}

/**
 * The checkout a worktree or submodule belongs to. Its `.git` is a file naming a folder inside
 * that checkout's `.git` (`gitdir: C:/repo/.git/worktrees/name`). Null for an ordinary repository.
 */
function owningCheckout(folder: string): string | null {
  try {
    const gitDir = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(win.join(folder, '.git'), 'utf8'))?.[1];
    if (!gitDir) return null;
    const resolved = folderKey(win.resolve(folder, gitDir));
    const at = resolved.lastIndexOf('\\.git\\');
    return at > 0 ? resolved.slice(0, at) : null;
  } catch {
    // A directory, or unreadable: not a worktree.
    return null;
  }
}

/**
 * The folders a program must not come from, for a command running in `cwd`: the nearest folder
 * above it that holds `.git` (a repository or a worktree) with everything inside, and, for a
 * worktree, the checkout it belongs to: Pane's worktrees sit inside the main checkout, whose
 * files the repository controls just the same. The home folder and anything above it never
 * count as a repository, so tools installed under a home folder kept in git are still found;
 * then only `cwd` itself is off limits.
 */
function offLimits(cwd: string): OffLimits {
  const exact = folderKey(cwd);
  const remembered = repositoryRoots.get(exact);
  if (remembered && Date.now() - remembered.at < REMEMBER_MS) {
    return { exact, trees: remembered.trees };
  }
  const home = folderKey(os.homedir());
  const trees: string[] = [];
  for (let folder = exact; ; folder = win.dirname(folder)) {
    if (isInside(home, folder)) break;
    if (fs.existsSync(win.join(folder, '.git'))) {
      trees.push(folder);
      const owner = owningCheckout(folder);
      if (owner && !isInside(home, owner)) trees.push(owner);
      break;
    }
    if (win.dirname(folder) === folder) break;
  }
  // A folder that is no repository is still off limits with everything in it.
  if (trees.length === 0 && !isInside(home, exact)) trees.push(exact);
  remember(repositoryRoots, exact, { trees, at: Date.now() });
  return { exact, trees };
}

interface SearchFolders {
  folders: string[];
  /** True when a folder was left out because of `cwd`, so the answer holds for that folder only. */
  restricted: boolean;
}

/** The PATH's folders a program may come from when the command runs in `cwd`, in order. */
function searchFolders(searchPath: string, cwd: string | undefined): SearchFolders {
  const limits = cwd ? offLimits(cwd) : null;
  const folders: string[] = [];
  let restricted = false;
  for (const entry of searchPath.split(';')) {
    const folder = entry.trim().replace(/^"(.*)"$/, '$1');
    // A relative entry (".", "bin", "") is read inside the working folder.
    if (!win.isAbsolute(folder) || win.parse(folder).root.length <= 1) continue;
    const key = folderKey(folder);
    if (limits && (key === limits.exact || limits.trees.some(tree => isInside(key, tree)))) {
      restricted = true;
      continue;
    }
    folders.push(folder);
  }
  return { folders, restricted };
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
 * Searches the PATH's folders in order, then the Windows folders (so a system program is found
 * even with a bare PATH), and skips every folder that is not a full path or lies in the working
 * folder's repository. A name that already includes a folder is returned as written: the caller
 * chose the file.
 */
export function findWindowsProgram(name: string, lookup: WindowsProgramLookup = {}): string | null {
  if (!isBareProgramName(name)) return name;
  const searchPath = lookup.path ?? process.env.PATH ?? '';
  const extensions = extensionsToTry(name, lookup);
  const { folders, restricted } = searchFolders(searchPath, lookup.cwd);

  // Remembered per program and PATH, and only when no folder was skipped: that answer, found or
  // not, is true for every working folder. A miss is remembered too, so a tool that is not
  // installed does not cost a walk of the whole PATH on every call.
  const memoryKey = `${name.toLowerCase()}\0${extensions.join(';')}\0${searchPath}`;
  const remembered = foundPrograms.get(memoryKey);
  if (!restricted && remembered && Date.now() - remembered.at < REMEMBER_MS) return remembered.file;

  const candidates = [...folders, win.join(windowsFolder(), 'System32'), windowsFolder()]
    .flatMap(folder => extensions.map(extension => win.join(folder, `${name}${extension}`)));
  const found = candidates.find(isFile) ?? null;
  if (!restricted) remember(foundPrograms, memoryKey, { file: found, at: Date.now() });
  return found;
}

/**
 * The error Node gives for a program that does not exist, for a program the PATH does not have.
 * Callers already read `code === 'ENOENT'` as "not installed".
 */
function programNotFoundError(name: string, args: readonly string[] = []): NodeJS.ErrnoException {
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
   * the working folder (`NoDefaultCurrentDirectoryInExePath`).
   */
  lookupGuard: boolean;
  /** False when the line uses syntax this does not read; it is then left as written. */
  read: boolean;
}

/** Programs whose arguments are themselves a command line, which this does not read. */
const SHELL_PROGRAMS = new Set(['cmd', 'powershell', 'pwsh', 'start', 'for', 'if', 'forfiles']);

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
 * Reads plain lines: programs with arguments, joined by `&&`, `||`, `&` or `|`, with quotes,
 * trailing redirection and the `@` and `call` prefixes. For anything else (brackets, `^`, `for`,
 * `if`, a shell such as `cmd /c`, a variable as the program) or a program `find` does not
 * have, the line is returned unchanged with `lookupGuard`, and the caller blocks the working
 * folder the blunt way.
 */
export function safeWindowsCommandLine(
  command: string,
  find: (name: string) => string | null,
  options: { /** Leave a program `find` does not have as written, and rewrite the rest. */ keepUnfound?: boolean } = {},
): SafeWindowsCommandLine {
  const asWritten: SafeWindowsCommandLine = { command, programs: [], lookupGuard: true, read: false };
  const segments = splitCommandLine(command);
  if (segments === null) return asWritten;

  let rewritten = '';
  let copiedTo = 0;
  let unfound = false;
  const programs: string[] = [];
  for (const segment of segments) {
    const text = command.slice(segment.start, segment.end);
    // `@` hides the command and `call` runs a batch file and comes back; the program follows either.
    const lead = /^\s*@*\s*(?:call\s+)?/i.exec(text)?.[0].length ?? 0;
    const body = text.slice(lead);
    const token = /^"([^"]*)"(?=\s|$)|^[^\s"<>=,;@%!]+(?=\s|$|[<>])/.exec(body);
    if (!token) return asWritten;
    const name = token[1] ?? token[0];
    // `cmd` expands %NAME% (and !NAME!) even inside quotes, so the program is not known here.
    if (name.length === 0 || /[%!]/.test(name)) return asWritten;
    if (CMD_BUILTINS.has(name.toLowerCase()) && token[1] === undefined) continue;
    // Unquoted, `cmd` reads `tool/x` as the program `tool` with a switch.
    if (token[1] === undefined && name.includes('/')) return asWritten;
    if (SHELL_PROGRAMS.has(win.basename(name).toLowerCase().replace(/\.(exe|com)$/, ''))) return asWritten;
    if (!isBareProgramName(name)) continue;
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
  return { command: rewritten + command.slice(copiedTo), programs, lookupGuard: unfound, read: true };
}

/** Words of batch syntax that `cmd` never looks up as a program. */
const BATCH_KEYWORDS = new Set(['call', 'do', 'else', 'eof', 'equ', 'exist', 'for', 'geq', 'goto', 'gtr', 'if', 'in', 'leq', 'lss', 'neq', 'not', 'off', 'on', 'start']);

/**
 * The words of a `cmd` line that could be looked up as a program by bare name. The line is
 * split where `cmd` splits (quotes of every kind included, so `for /f %%i in ('node -v')` gives
 * `node`), and `g++` or `node.exe` comes out whole. A word that holds a folder
 * (`%~dp0\node_modules\npm\bin\npm-cli.js`) is dropped: `cmd` goes straight to that file, so a
 * project's `bin.js` or `npm.js` has nothing to answer for. A `/` is not a folder to `cmd`: it
 * reads `tool/x` as the program `tool` with a switch, so the part before it is kept.
 */
function wordsOf(text: string): string[] {
  return text.toLowerCase()
    .split(/[\s"'`&|()<>^=,;@]+/)
    .map(word => word.replace(/\/.*$/, '')).filter(word => !word.includes('\\'))
    .flatMap(word => word.split(/[%!:*?]+/))
    .filter(Boolean);
}

/**
 * The extensions `cmd` tries for a bare name: all of PATHEXT, not only the four Pane starts.
 * In the working folder `cmd` tries every one of them before it goes on to the PATH, so a
 * tracked `node.vbs` answers for `node` ahead of the PATH's `node.exe`.
 */
function lookedUpExtensions(pathExt: string | undefined): Set<string> {
  const fromPathExt = (pathExt ?? process.env.PATHEXT ?? '').split(';').map(extension => extension.trim().toLowerCase()).filter(Boolean);
  return new Set([...DEFAULT_EXTENSIONS, ...fromPathExt]);
}

/**
 * The words of a batch file that `cmd` could look up as a program: everything except comments,
 * labels, built-in commands and keywords. A project's `start.bat` or `exit.cmd` is not a program
 * the pnpm shim starts just because the shim says `start` or `exit`.
 */
function programWordsOfBatchFile(text: string): Set<string> {
  const words = new Set<string>();
  const labels = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*@?\s*(?:::|rem(?:\s|$))/i.test(line)) continue;
    const label = /^\s*:([^\s:]+)/.exec(line);
    if (label) {
      for (const word of wordsOf(label[1])) labels.add(word);
      continue;
    }
    for (const target of line.matchAll(/\bgoto\s+:?(\S+)/gi)) for (const word of wordsOf(target[1])) labels.add(word);
    for (const word of wordsOf(line)) words.add(word);
  }
  for (const word of [...words]) {
    if (labels.has(word) || CMD_BUILTINS.has(word) || BATCH_KEYWORDS.has(word)) words.delete(word);
  }
  return words;
}

/** Whether `cwd` holds a file `cmd` would run for one of `words` (`node.exe`, `npm.cmd`, `node.vbs`), named with or without its extension. */
function folderAnswersFor(words: Set<string>, cwd: string, pathExt: string | undefined): boolean {
  const extensions = lookedUpExtensions(pathExt);
  return fs.readdirSync(cwd).some((entry) => {
    const extension = win.extname(entry).toLowerCase();
    if (!extensions.has(extension)) return false;
    const lower = entry.toLowerCase();
    return words.has(lower) || words.has(lower.slice(0, -extension.length));
  });
}

/**
 * Whether a batch file found on the PATH (`pnpm.cmd`, `npm.cmd`) could start a program out of
 * `cwd`. A batch file's own commands are looked up by `cmd`, working folder first: an npm shim
 * with no `node.exe` beside it runs `node`, and a `node.exe` (or `node.vbs`: any PATHEXT
 * extension) in the repository would answer. True when the working folder holds a file the
 * batch file could look up, and when that cannot be worked out.
 */
export function batchFileCouldStartFrom(batchFile: string, cwd: string, pathExt?: string): boolean {
  if (!BATCH_EXTENSIONS.has(win.extname(batchFile).toLowerCase())) return false;
  try {
    if (fs.statSync(batchFile).size > 256 * 1024) return true;
    return folderAnswersFor(programWordsOfBatchFile(fs.readFileSync(batchFile, 'utf8')), cwd, pathExt);
  } catch {
    return true;
  }
}

/** The variable that makes `cmd` (and nothing else) skip the working folder when it looks for a program. */
export const LOOKUP_GUARD = { NoDefaultCurrentDirectoryInExePath: '1' };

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
  /** The PATH to look programs up on. Defaults to the PATH in `env`, the one the line runs with. */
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

/** The PATH key Windows will use from `env`: of several spellings, Node keeps the first in sorted order. */
function pathKeyOf(env: NodeJS.ProcessEnv): string | undefined {
  return Object.keys(env).filter(key => key.toUpperCase() === 'PATH').sort()[0];
}

/**
 * `env` for a line `cmd` has to look up itself: the variable that makes it skip the working
 * folder, and a PATH without the folders `findWindowsProgram` skips. The variable alone leaves
 * an entry such as `.` pointing `cmd` back at the working folder.
 *
 * `workingFolderLast` is for a line the person wrote: the PATH then ends with `.`, so `cmd`
 * still finds a script of the project's own (`build.cmd`), but only after every folder of the
 * PATH. Whatever the line does (moves into a subfolder, names `g++`, meets a tracked `npm.vbs`),
 * a program the PATH has is the one that runs.
 */
function guardedEnv(env: NodeJS.ProcessEnv, searchPath: string, cwd: string, workingFolderLast = false): NodeJS.ProcessEnv {
  const guarded: NodeJS.ProcessEnv = { ...env, ...LOOKUP_GUARD };
  // One PATH only: Windows reads the name in any letter case.
  for (const key of Object.keys(guarded)) if (key.toUpperCase() === 'PATH') delete guarded[key];
  const folders = searchFolders(searchPath, cwd).folders;
  guarded[pathKeyOf(env) ?? 'PATH'] = (workingFolderLast ? [...folders, '.'] : folders).join(';');
  return guarded;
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
 * - A line the person wrote (`localPrograms`) may name a script of the project's own
 *   (`build.cmd`). Read, its other programs are named by full path and the script is left for
 *   `cmd` to find. Unread, it runs with the variable and a PATH that ends with the working
 *   folder: the PATH's programs win, and the project's script is still found, last.
 *
 * For Windows only: callers branch on the platform first.
 */
export function windowsShellCommand(command: string, options: WindowsShellCommandOptions): WindowsShellCommand {
  const { cwd, env } = options;
  const pathKey = pathKeyOf(env);
  const searchPath = options.path ?? (pathKey === undefined ? undefined : env[pathKey]) ?? process.env.PATH ?? '';
  const lookup = { cwd, path: searchPath };
  if (options.shell !== undefined && !/^(?:.*[\\/])?cmd(?:\.exe)?$/i.test(options.shell)) {
    return { command, shell: windowsProgramToStart(options.shell, lookup, 'win32'), env };
  }
  const line = safeWindowsCommandLine(command, name => findWindowsProgram(name, lookup), { keepUnfound: options.localPrograms });
  const pathExtKey = Object.keys(env).find(key => key.toUpperCase() === 'PATHEXT');
  const pathExt = pathExtKey === undefined ? undefined : env[pathExtKey];
  const shimGuard = line.programs.some(program => batchFileCouldStartFrom(program, cwd, pathExt));
  // Pane's line: guarded whenever a program could not be named by full path. The person's line:
  // guarded whenever it could not be read, with the working folder last on the PATH so the
  // project's own scripts still run. No guessing at what an unread line will look up.
  const guard = shimGuard || (options.localPrograms ? !line.read : line.lookupGuard);
  return { command: line.command, shell: windowsCommandShell(), env: guard ? guardedEnv(env, searchPath, cwd, options.localPrograms) : env };
}
