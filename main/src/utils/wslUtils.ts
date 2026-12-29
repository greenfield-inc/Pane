import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import { reasonOf } from '../../../shared/paneError';
import { windowsSystemProgram } from './windowsProgram';

const execFileAsync = promisify(execFile);

// Cache WSL user's $HOME per distro (one-time detection per distro).
const wslHomeCache = new Map<string, string>();

interface WSLCommand {
  file: string;
  args: string[];
}

interface WSLShellSpawn {
  path: string;
  name: string;
  args: string[];
}

/**
 * Get the WSL user's $HOME directory for a given distro, cached after first call.
 * Used to save files to the WSL-native filesystem (e.g. pasted images) so that
 * CLI tools running inside WSL can read them at a normal Linux path instead of
 * a /mnt/c/... DrvFs path, which some tools (Claude Code CLI) can't attach.
 */
export async function getWSLHome(distro: string): Promise<string | null> {
  const cached = wslHomeCache.get(distro);
  if (cached) return cached;
  try {
    const { stdout } = await execFileAsync(
      'wsl.exe',
      ['-d', distro, '--', 'bash', '-c', 'echo "$HOME"'],
      { timeout: 5000, encoding: 'utf8', windowsHide: true }
    );
    const home = stdout.trim();
    if (home && home.startsWith('/')) {
      wslHomeCache.set(distro, home);
      return home;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Escape a value for bash single quotes — always uses Unix-style escaping.
 *
 * When building commands for WSL, the target shell is always Linux bash
 * regardless of the host OS. Safe on Windows because the escaped string goes
 * inside a bash -c argument passed to `wsl.exe --exec` — it never touches
 * cmd.exe, PowerShell or the distribution's default shell.
 */
export function escapeForBash(value: string): string {
  if (!value) return "''";
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

export interface WSLPathInfo {
  distro: string;
  linuxPath: string;
}

export interface WSLContext {
  enabled: boolean;
  distribution: string;
  linuxPath: string;
}

/**
 * Parse a Windows UNC path to extract WSL distro and Linux path.
 * Handles \\wsl.localhost\Distro\... and \\wsl$\Distro\...
 */
export function parseWSLPath(windowsPath: string): WSLPathInfo | null {
  const normalized = windowsPath.replace(/\\/g, '/');
  const match = normalized.match(/^\/\/(wsl\.localhost|wsl\$)\/([^/]+)(\/.*)?$/i);
  if (!match) return null;
  return {
    distro: match[2],
    linuxPath: match[3] || '/',
  };
}

export function isWSLUNCPath(pathStr: string): boolean {
  return parseWSLPath(pathStr) !== null;
}

/**
 * Convert a Linux path back to a Windows UNC path for fs module access.
 * Example: linuxToUNCPath('/home/user/project', 'Ubuntu')
 *   → '\\\\wsl.localhost\\Ubuntu\\home\\user\\project'
 */
export function linuxToUNCPath(linuxPath: string, distro: string): string {
  // Use wsl.localhost for modern Windows
  const windowsPath = linuxPath.replace(/\//g, '\\');
  return `\\\\wsl.localhost\\${distro}${windowsPath}`;
}

/**
 * Convert a Windows drive path to its default WSL mount path.
 * Example: 'C:\\Users\\me\\file.png' → '/mnt/c/Users/me/file.png'
 */
export function windowsPathToWSLMount(windowsPath: string): string {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(windowsPath);
  if (!match) return windowsPath;
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`;
}

/** Reverse the default drive-mount mapping used by windowsPathToWSLMount.
 * Access DrvFs files directly: WSL's UNC server can deny re-exporting drives.
 */
export function wslMountToWindowsPath(linuxPath: string): string {
  const match = /^\/mnt\/([a-z])(?:\/(.*))?$/.exec(path.posix.normalize(linuxPath));
  return match ? `${match[1].toUpperCase()}:\\${(match[2] ?? '').replace(/\//g, '\\')}` : linuxPath;
}

/**
 * Join path segments with forward slashes (for Linux paths on Windows).
 * NEVER use Node's path.join() for WSL Linux paths.
 */
export function posixJoin(...segments: string[]): string {
  return segments
    .join('/')
    .replace(/\/+/g, '/')  // collapse multiple slashes
    .replace(/\/$/, '');    // remove trailing slash
}

/**
 * Build args array for invoking wsl.exe directly via execFileSync/execFile.
 * Bypasses cmd.exe entirely, avoiding all cmd.exe escaping issues (%, ^, &, etc.).
 * If cwd provided, cd to it first inside the bash -c command.
 * --exec runs bash directly; `--` would pass the command line through the
 * user's default shell first, which re-parses the quoting.
 */
export function getWSLExecArgs(command: string, distro: string, cwd?: string): WSLCommand {
  let bashCommand = command;
  if (cwd) {
    bashCommand = `cd ${escapeForBash(cwd)} && ${command}`;
  }
  return {
    file: 'wsl.exe',
    args: ['-d', distro, '--exec', 'bash', '-c', bashCommand],
  };
}

/**
 * Build a WSLENV value that tells WSL to propagate the given Windows env var
 * names into the Linux environment of child shells.
 *
 * Background: env vars passed to `pty.spawn('wsl.exe', ..., {env})` are set on
 * the wsl.exe Windows process — they do NOT automatically cross the WSL boundary
 * into the bash process that wsl.exe launches. Microsoft's documented mechanism
 * for crossing that boundary is WSLENV: a colon-delimited list of variable names
 * (plus optional flags) that WSL copies from the Windows env into the Linux env
 * at shell startup. See: https://learn.microsoft.com/en-us/windows/wsl/filesystems#wslenv
 *
 * We append to any pre-existing WSLENV on the user's Windows environment so we
 * don't clobber their own tooling.
 */
export function buildWSLENV(varNames: readonly string[], env: NodeJS.ProcessEnv): string {
  // WSL sets a listed but missing variable to ''. Git treats that as an
  // explicit committer identity and ignores the user's Git configuration.
  const inherited = (process.env.WSLENV || '').split(':').filter(Boolean);
  const names = new Set(varNames);
  return [...inherited, ...names].filter(entry => {
    const name = entry.split('/')[0];
    return !names.has(name) || env[name];
  }).join(':');
}

/** WSL creates this link on WSL1 and WSL2; an absolute path ignores the user's PATH. */
export const WSLPATH = '/bin/wslpath';

/** runpane flags whose values are file paths, which a Windows CLI needs as Windows paths. */
export const RUNPANE_PATH_FLAGS = [
  '--pane-dir', '--pane-path', '--download-dir', '--file', '--path', '--input-file', '--initial-input-file',
  '--prompt-file', '--attach', '--body-file', '--summary-file', '--from-json',
];

/**
 * POSIX shell functions that WSL-to-Windows runpane bridges use on argument
 * values: `pane_windows_path` converts a Linux path (left as is when already
 * Windows-shaped or unconvertible), `pane_repo_selector` converts a --repo
 * value only when it looks like a path rather than a repo name or id.
 */
export const RUNPANE_WSL_PATH_FUNCTIONS = [
  'pane_windows_path() {',
  String.raw`  case "$1" in -|[A-Za-z]:*|\*) printf %s "$1" ;; *) ${WSLPATH} -aw "$1" 2>/dev/null || printf %s "$1" ;; esac`,
  '}',
  'pane_repo_selector() {',
  '  case "$1" in /*|./*|../*|.|..) pane_windows_path "$1" ;; *) printf %s "$1" ;; esac',
  '}',
];

/**
 * Get shell spawn info for opening an interactive WSL terminal, or for one that runs `command` as
 * its own program. Returns shape compatible with ShellDetector's ShellInfo.
 */
export function getWSLShellSpawn(distro: string, cwd?: string, windowsRcFile?: string, command?: string): WSLShellSpawn {
  // Use bash -c "cd ... && exec bash" instead of --cd flag.
  // The --cd flag is broken on many WSL versions (e.g., 2.5.9.0) for Linux paths.
  // --exec runs bash directly; `--` would pass the command line through the
  // user's default shell first, which re-parses the quoting.
  const args = ['-d', distro, '--exec', 'bash'];
  // The command gets an interactive terminal's environment (nvm and the like live in ~/.bashrc),
  // then runs in a plain `bash -c`: an interactive one prints "exit" into its output.
  const run = command === undefined ? '' : `c ${escapeForBash('exec bash -c "$1"')} pane ${escapeForBash(command)}`;
  // A Windows rcfile (Pane's runpane PATH setup) replaces the login shell when the distro can read it.
  const shell = windowsRcFile
    ? `{ rc=$(${WSLPATH} -u ${escapeForBash(windowsRcFile)} 2>/dev/null) && [ -r "$rc" ] && exec bash --rcfile "$rc" -i${run}; exec bash --login${run && ` -i${run}`}; }`
    : `exec bash --login${run && ` -i${run}`}`;
  if (cwd) {
    args.push('-c', `cd ${escapeForBash(cwd)} && ${shell}`);
  } else if (windowsRcFile || command !== undefined) {
    args.push('-c', shell);
  } else {
    args.push('--login');
  }
  // ConPTY resolves a bare name against the PTY host's PATH before it sees the child's environment.
  return { path: windowsSystemProgram('wsl.exe'), name: 'wsl', args };
}

/**
 * Build WSL context from a project record.
 * Returns null if project is not WSL-enabled.
 */
export function getWSLContextFromProject(project: {
  wsl_enabled?: boolean;
  wsl_distribution?: string | null;
  path: string;
}): WSLContext | null {
  if (!project.wsl_enabled || !project.wsl_distribution) return null;
  return {
    enabled: true,
    distribution: project.wsl_distribution,
    linuxPath: project.path,
  };
}

/**
 * Bump inotify limits inside WSL so file watchers (Claude Code, VS Code, etc.) don't exhaust them.
 * WSL2 doesn't persist sysctl changes across reboots, so this runs on every app launch.
 * Uses -u root to avoid sudo password prompts. Async and fire-and-forget — failures are silently ignored.
 */
export async function bumpWSLInotifyLimits(distros: string[]): Promise<void> {
  if (process.platform !== 'win32' || distros.length === 0) return;

  const { execFile } = await import('child_process');
  const { promisify } = await import('util');
  const execFileAsync = promisify(execFile);

  const unique = [...new Set(distros)];
  await Promise.allSettled(
    unique.map(distro =>
      execFileAsync('wsl.exe', [
        '-d', distro, '-u', 'root', '--',
        'sysctl', '-w',
        'fs.inotify.max_user_watches=2147483647',
        'fs.inotify.max_user_instances=8192',
      ], { timeout: 10000, windowsHide: true })
    )
  );
}

type RunWSL = (args: string[]) => Promise<Buffer>;

const runWSL: RunWSL = async args =>
  (await execFileAsync(windowsSystemProgram('wsl.exe'), args, { encoding: 'buffer', timeout: 5000, windowsHide: true })).stdout;

export async function listWSLDistributions(run: RunWSL = runWSL): Promise<string[]> {
  const output = await run(['-l', '-q']);
  return (output.includes(0) ? output.toString('utf16le') : output.toString('utf8'))
    .replace(/^\uFEFF/, '').replaceAll('\0', '').split(/\r?\n/).map(value => value.trim()).filter(Boolean);
}

/** The distribution `wsl.exe -l -v` marks with "*", or undefined without WSL. */
export async function getDefaultWSLDistribution(run: RunWSL = runWSL): Promise<string | undefined> {
  try {
    const output = await run(['-l', '-v']);
    const text = (output.includes(0) ? output.toString('utf16le') : output.toString('utf8')).replace(/^\uFEFF/, '').replaceAll('\0', '');
    return /^\s*\*\s+(\S+)/m.exec(text)?.[1];
  } catch {
    return undefined;
  }
}

/**
 * Validate that WSL is available and the specified distro is installed.
 * Returns error message if invalid, null if OK.
 */
export async function validateWSLAvailable(distro: string, run: RunWSL = runWSL): Promise<string | null> {
  if (!distro.trim()) return 'The repository has no WSL distribution configured.';
  let distros: string[];
  try {
    distros = await listWSLDistributions(run);
  } catch (error) {
    return `Could not list distributions with wsl.exe (${reasonOf(error)}).`;
  }

  const found = distros.some(d => d.toLowerCase() === distro.toLowerCase());
  if (!found) {
    return `WSL distribution '${distro}' is not installed. Available: ${distros.join(', ') || 'none'}`;
  }
  return null;
}
