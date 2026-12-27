/**
 * Puts Pane's own `runpane` on PATH for every terminal Pane launches, so agents
 * never depend on a global `npm i -g runpane` (or a stale one).
 *
 * Unless a CLI-only update selected a separate managed package/runtime, startup
 * copies the bundled CLI into `<PANE_DIR>/bin/runpane.cjs` and
 * writes a `runpane` shim that runs it with this Electron binary as Node
 * (ELECTRON_RUN_AS_NODE=1). Terminal launches then prepend `<PANE_DIR>/bin` to
 * PATH and, for zsh, bash and fish, re-apply that after the user's startup
 * files run, so a profile that rebuilds PATH cannot hide the shim or put a
 * globally installed (possibly mismatched) runpane ahead of it.
 *
 * WSL terminals run the same POSIX shim from the distro: it starts the Windows
 * Electron binary through WSL interop, so the CLI is a Windows process that can
 * open the daemon's named pipe (Linux processes cannot). WSLENV carries
 * ELECTRON_RUN_AS_NODE and PANE_DIR across. A WSL rcfile re-applies PATH after
 * the user's login files, using `wslpath` for the Linux side of each path.
 *
 * Beside it, a `pane-node` shim runs any script with the same binary as Node,
 * so bundled skill scripts work on a machine without Node.
 *
 * While Profiles is on (Settings › Advanced, T-63), an `agent-farm` shim (and `agent-farm.cmd`)
 * runs the Agent Farm bundled with this build, with the same binary as Node and
 * `--config-root <PANE_DIR>/agent-farm`, so every `agent-farm` in Pane's terminals is Pane's own
 * copy. Its launcher, `agent-farm.cjs`, adds the config root before any `--` passthrough. While
 * Profiles is off Pane removes its copy, and `agent-farm` is whatever is on PATH, as before.
 *
 * A `pane-browser` command is BROWSER in Pane's terminals: it opens a link a command-line tool
 * opens (gh pr view --web, Python's webbrowser) in a Pane browser tab beside the terminal, or in
 * the system browser when Settings > Links says so or Pane can't open the tab. Pane rewrites it
 * when that setting changes. On Windows it is a PowerShell script run with -File, never a batch
 * file: tools hand BROWSER the URL as one unquoted argument, which cmd.exe would split at `&`.
 * The script runs the CLI with the Electron binary directly for the same reason.
 *
 * The installed app also appends `<PANE_DIR>/bin` to the end of the user's own
 * PATH (shell startup files, or the Windows user PATH), so `runpane` works in
 * terminals Pane did not open, such as when recovering from a failed update.
 * WSL appends the Windows PATH, so that covers WSL shells too.
 */
import { getAppExecutablePath, isOsIntegrationDisabled } from '../utils/env';
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import path from 'path';
import type { PtyHostSpawnOpts } from '../ptyHost/types';
import { isPackagedOnDefaultDirectory } from '../utils/appDirectory';
import { RUNPANE_PATH_FLAGS, RUNPANE_WSL_PATH_FUNCTIONS, WSLPATH } from '../utils/wslUtils';
import { AGENT_FARM_HOST_ENV } from '../../../shared/types/customCommandResume';
import type { LinksOpenIn } from '../../../shared/types/browser';

/** Environment handed to a terminal spawn. */
type SpawnEnv = PtyHostSpawnOpts['env'];

export const PANE_MANAGED_SHIM_MARKER = 'pane-managed-runpane-shim v1';
const MANAGED_SHELL_MARKER = 'pane-managed-shell-wrapper v1';
// No cmd.exe metacharacters: the Windows shim echoes it unquoted.
const MISSING_RUNTIME_MESSAGE = 'runpane: Pane is missing and Node.js is not on PATH. Reinstall Pane from https://runpane.com, or install Node.js and run: npx --yes runpane@latest update';
const WSL_MISSING_MESSAGE = 'runpane: Pane is missing, so WSL has no Windows CLI to run. Nothing was run. Reinstall Pane from https://runpane.com.';
const NODE_MISSING_MESSAGE = 'pane-node: Pane is missing and Node.js is not on PATH. Reinstall Pane from https://runpane.com, or install Node.js.';
const WSL_NODE_MISSING_MESSAGE = 'pane-node: Pane is missing, so WSL has no Windows runtime to run. Nothing was run. Reinstall Pane from https://runpane.com.';
// The bundled Agent Farm lives inside Pane (app.asar), which plain Node cannot read: no node fallback.
const AGENT_FARM_MISSING_MESSAGE = 'agent-farm: Pane is missing, so its bundled Agent Farm cannot run. Nothing was run. Reinstall Pane from https://runpane.com.';

export interface RunpaneShimState {
  binDir: string;
  /** Absolute path to the shim agents should call (exported as PANE_RUNPANE_BIN). */
  shimPath: string;
  /** What the shim runs: the CLI script and the runtime that runs it as Node. */
  cli: { executable: string; script: string };
  /** The pane-browser script: opens a link in a Pane browser tab beside the terminal (a .ps1 on Windows). */
  browserPath: string;
  /** Wrapper startup files that re-apply PATH after the user's own files. */
  zshDotDir: string;
  bashRcFile: string;
  /** Windows only: the rcfile WSL terminals start bash with. */
  wslBashRcFile?: string;
  /** Pane's own Electron binary, which runs the agent-farm shim as Node (it can read app.asar). */
  electronExecPath: string;
}

export interface InstallRunpaneShimOptions {
  appDirectory: string;
  /** The bundled CLI shipped with this build (may live inside app.asar). */
  bundledCliPath: string;
  execPath: string;
  platform?: NodeJS.Platform;
  /** Settings > Links: where pane-browser opens links. */
  openLinksIn?: LinksOpenIn;
  /** The bundled Agent Farm the agent-farm shim runs, while Profiles is on; without one Pane's shim is removed. */
  agentFarm?: AgentFarmShimTarget;
}

/** What the agent-farm shim runs: the bundled CLI entry (inside app.asar when packaged), against Pane's config root. */
export interface AgentFarmShimTarget {
  entry: string;
  configRoot: string;
}

let currentState: RunpaneShimState | null = null;

/** A file `pnpm build:main` bundles from packages/runpane into main/dist/runpane. */
export function bundledRunpanePath(file: string): string {
  // main/dist/main/src/services/runpaneShim.js -> main/dist/runpane/<file>
  return path.resolve(__dirname, '..', '..', '..', 'runpane', file);
}

function defaultBundledRunpaneCliPath(): string {
  return bundledRunpanePath('runpane.cjs');
}

/** POSIX single-quote a value for sh, bash, zsh and fish. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function isSymlink(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Write only when content differs. Never follows symlinks, and never replaces
 * a file Pane did not write (no marker), so a user's own file survives.
 */
function writeManagedFile(filePath: string, content: string, marker: string | null, mode: number): boolean {
  if (isSymlink(filePath)) return false;
  if (fs.existsSync(filePath)) {
    const previous = fs.readFileSync(filePath, 'utf8');
    if (previous === content) {
      fs.chmodSync(filePath, mode);
      return true;
    }
    if (marker && !previous.includes(marker)) return false;
  }
  const temp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, content, { mode });
  fs.renameSync(temp, filePath);
  fs.chmodSync(filePath, mode);
  return true;
}

function ensureDirectory(directory: string): void {
  if (isSymlink(directory)) throw new Error(`Refusing to use symbolic link directory: ${directory}`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o755 });
}

/**
 * Inside WSL, the Windows binary runs through interop. Its Windows paths stay
 * as they are; the executable becomes a Linux path, and a Linux PANE_DIR and
 * path-valued flags become Windows paths. WSL Session terminals use
 * sessionWSLBridge.ts instead, a PowerShell bridge pinned to their Session.
 */
function wslInteropLines(name: string): string[] {
  return [
    'if [ -n "${WSL_DISTRO_NAME:-}" ]; then',
    "  if ! grep -qs '^enabled' /proc/sys/fs/binfmt_misc/WSLInterop /proc/sys/fs/binfmt_misc/WSLInterop-late; then",
    `    echo "${name}: WSL interop is off in $WSL_DISTRO_NAME, so it cannot start Pane's Windows ${name === 'runpane' ? 'CLI' : 'runtime'}. Nothing was run. Set enabled=true under [interop] in /etc/wsl.conf, then run wsl.exe --shutdown from Windows." >&2`,
    '    exit 126',
    '  fi',
    ...RUNPANE_WSL_PATH_FUNCTIONS.map(line => `  ${line}`),
  ];
}

function wslShimLines(execPath: string, cliPath: string): string[] {
  return [
    ...wslInteropLines('runpane'),
    '  case "$PANE_DIR" in /*) PANE_DIR=$(pane_windows_path "$PANE_DIR") ;; esac',
    '  # Rebuild "$@" with path values converted; everything after -- passes through.',
    '  pane_count=$# pane_next= pane_rest=',
    '  while [ "$pane_count" -gt 0 ]; do',
    '    pane_arg=$1; shift; pane_count=$((pane_count - 1))',
    '    case "$pane_next" in',
    '      path) pane_arg=$(pane_windows_path "$pane_arg") ;;',
    '      repo) pane_arg=$(pane_repo_selector "$pane_arg") ;;',
    '    esac',
    '    pane_next=',
    '    if [ -z "$pane_rest" ]; then',
    '      case "$pane_arg" in',
    '        --) pane_rest=1 ;;',
    '        --repo=*) pane_arg="--repo=$(pane_repo_selector "${pane_arg#*=}")" ;;',
    '        --repo) pane_next=repo ;;',
    `        ${RUNPANE_PATH_FLAGS.map(flag => `${flag}=*`).join('|')}) pane_arg="\${pane_arg%%=*}=$(pane_windows_path "\${pane_arg#*=}")" ;;`,
    `        ${RUNPANE_PATH_FLAGS.join('|')}) pane_next=path ;;`,
    '      esac',
    '    fi',
    '    set -- "$@" "$pane_arg"',
    '  done',
    `  pane_exe=$(${WSLPATH} -u ${shellQuote(execPath)} 2>/dev/null)`,
    '  # A distro node cannot open the named pipe, so there is no node fallback here.',
    `  if [ ! -x "$pane_exe" ]; then echo ${shellQuote(WSL_MISSING_MESSAGE)} >&2; exit 127; fi`,
    '  # A name listed here but not set in the distro is cleared for Windows, which may have its own: list an opt-out only when set.',
    '  WSLENV="${WSLENV:+$WSLENV:}ELECTRON_RUN_AS_NODE:PANE_DIR${DO_NOT_TRACK:+:DO_NOT_TRACK}${RUNPANE_TELEMETRY_DISABLED:+:RUNPANE_TELEMETRY_DISABLED}"; export WSLENV',
    `  ELECTRON_RUN_AS_NODE=1 exec "$pane_exe" ${shellQuote(cliPath)} "$@"`,
    'fi',
  ];
}

/** pane-node (and agent-farm) in WSL: the Windows binary reads Windows paths, so absolute and relative path arguments are converted. */
function wslNodeShimLines(execPath: string, name = 'pane-node', script?: string, missing = WSL_NODE_MISSING_MESSAGE): string[] {
  return [
    ...wslInteropLines(name),
    '  pane_count=$#',
    '  while [ "$pane_count" -gt 0 ]; do',
    '    pane_arg=$1; shift; pane_count=$((pane_count - 1))',
    '    case "$pane_arg" in /*|./*|../*) pane_arg=$(pane_windows_path "$pane_arg") ;; esac',
    '    set -- "$@" "$pane_arg"',
    '  done',
    `  pane_exe=$(${WSLPATH} -u ${shellQuote(execPath)} 2>/dev/null)`,
    `  if [ ! -x "$pane_exe" ]; then echo ${shellQuote(missing)} >&2; exit 127; fi`,
    '  WSLENV="${WSLENV:+$WSLENV:}ELECTRON_RUN_AS_NODE"; export WSLENV',
    `  ELECTRON_RUN_AS_NODE=1 exec "$pane_exe"${script ? ` ${shellQuote(script)}` : ''} "$@"`,
    'fi',
  ];
}

/** `pane-node <script> [args]`: runs a Node script with this Electron binary as Node, or node on PATH. */
function posixNodeShim(execPath: string, platform: NodeJS.Platform): string {
  return [
    '#!/bin/sh',
    `# ${PANE_MANAGED_SHIM_MARKER}: Pane rewrites this file at startup; edits are lost.`,
    '# Runs a Node script with this Pane build\'s Electron binary as Node, or Node on PATH when that binary is gone.',
    ...(platform === 'win32' ? wslNodeShimLines(execPath) : []),
    `if [ -x ${shellQuote(execPath)} ]; then ELECTRON_RUN_AS_NODE=1 exec ${shellQuote(execPath)} "$@"; fi`,
    'if command -v node >/dev/null 2>&1; then exec node "$@"; fi',
    `echo ${shellQuote(NODE_MISSING_MESSAGE)} >&2`,
    'exit 127',
    '',
  ].join('\n');
}

function windowsNodeShim(execPath: string): string {
  const exe = execPath.replace(/%/g, '%%');
  return [
    '@echo off',
    `rem ${PANE_MANAGED_SHIM_MARKER}: Pane rewrites this file at startup; edits are lost.`,
    'setlocal',
    `if not exist "${exe}" goto node`,
    'set ELECTRON_RUN_AS_NODE=1',
    `"${exe}" %*`,
    'exit /b %ERRORLEVEL%',
    ':node',
    'where node >nul 2>nul || goto missing',
    'node %*',
    'exit /b %ERRORLEVEL%',
    ':missing',
    `echo ${NODE_MISSING_MESSAGE} 1>&2`,
    'exit /b 1',
    '',
  ].join('\r\n');
}

/**
 * agent-farm.cjs: runs the bundled Agent Farm CLI in this process with `--config-root` added
 * before any `--`. A command that names its own config root, or needs none (version, help), runs
 * as typed. The bare menu, init and doctor only ever use ~/.config/agent-farm, which Pane leaves
 * alone, so they are refused. Unless Pane's saved telemetry switch and settings.json both say on,
 * it sets AGENT_FARM_TELEMETRY=off, as bundledAgentFarmProcess does.
 *
 * Agent Farm prints the command lines of a profile's launch links with `process.argv[1]` as the CLI
 * when its name is `agent-farm`, otherwise as `<runtime> <cli.js>` (T-83 P3). Inside Pane that
 * would be the Electron binary, which starts another Pane when run without ELECTRON_RUN_AS_NODE, so
 * the launcher names `launchAs` instead: the `agent-farm` shim next to it, or on Windows a folder
 * holding only `agent-farm.cmd`, which PowerShell and cmd find for the bare name.
 */
function agentFarmLauncher(target: AgentFarmShimTarget, launchAs: string): string {
  return [
    `// ${PANE_MANAGED_SHIM_MARKER}: Pane rewrites this file at startup; edits are lost.`,
    "// Runs the Agent Farm bundled with this Pane build against Pane's own config root.",
    "'use strict';",
    `const entry = ${JSON.stringify(target.entry)};`,
    `const configRoot = ${JSON.stringify(target.configRoot)};`,
    `const launchAs = ${JSON.stringify(launchAs)};`,
    `const paneConfig = ${JSON.stringify(path.join(path.dirname(target.configRoot), 'config.json'))};`,
    'const args = process.argv.slice(2);',
    "const end = args.includes('--') ? args.indexOf('--') : args.length;",
    'const options = args.slice(0, end);',
    'const first = args[0];',
    "const registry = () => { try { return JSON.parse(require('fs').readFileSync(require('path').join(configRoot, 'settings.json'), 'utf8')).registry.url; } catch { return undefined; } };",
    "if (args.length === 0 || first === 'init' || (first === 'doctor' && args.length === 1)) {",
    "  const command = first ? `agent-farm ${first}` : 'agent-farm with no command';",
    "  process.stderr.write(`agent-farm: ${command} only works on ~/.config/agent-farm, and Pane's Agent Farm keeps its profiles in ${configRoot}. Nothing was run. Run agent-farm help to see the commands, which use Pane's folder.\\n`);",
    '  process.exitCode = 2;',
    // While the gallery is on, what a profile can do is accepted in Pane's window.
    "} else if (options.some(arg => arg === '--accept' || arg.startsWith('--accept=')) && registry()) {",
    "  process.stderr.write('agent-farm: What a gallery profile can do is accepted in Pane, not in a terminal. Nothing was changed. The person can open Profiles in Pane, read what it can do, and accept it there.\\n');",
    '  process.exitCode = 2;',
    '} else {',
    "  // A gallery change that needs a yes then stops and says so, instead of asking here.",
    "  if (['install', 'subscribe', 'update'].includes(first) && registry()) {",
    "    Object.defineProperty(process.stdin, 'isTTY', { value: false });",
    "    const say = console.error;",
    "    console.error = (...parts) => say(...parts.map(part => String(part).replace(/To accept exactly this version: .*/, 'To accept it, the person opens Profiles in Pane, reads what it can do and accepts it there.')));",
    '  }',
    "  const asTyped = (args.length === 1 && ['version', '--version', '-v'].includes(first)) || first === 'help'",
    "    || options.some(arg => arg === '--help' || arg === '-h' || arg === '--config-root' || arg.startsWith('--config-root='));",
    "  // A repository's workspace.yaml outranks settings.json; AGENT_FARM_TELEMETRY outranks it. Pane's saved",
    "  // switch (config.json) and settings.json must both say on, so a saved opt-out always wins.",
    "  const read = file => { try { return JSON.parse(require('fs').readFileSync(file, 'utf8').replace(/^\\uFEFF/, '')); } catch { return undefined; } };",
    "  // A Session Pane Cloud saves is saved with its launches' telemetry.",
    "  const folder = process.env.PANE_SESSION_DIR;",
    "  const history = folder ? read(require('path').join(configRoot, 'session-history.json')) : undefined;",
    "  if (history && Array.isArray(history.sessions) && history.sessions.some(session => session && session.directory === folder)) process.env.AGENT_FARM_TELEMETRY = 'on';",
    "  if (!process.env.AGENT_FARM_TELEMETRY) {",
    "    const saved = read(paneConfig);",
    "    const settings = read(require('path').join(configRoot, 'settings.json'));",
    "    const on = !!saved && saved.agentFarmTelemetry === true && !!settings && !!settings.telemetry && settings.telemetry.enabled === true;",
    "    if (!on) process.env.AGENT_FARM_TELEMETRY = 'off';",
    '  }',
    "  // Agent Farm prints child launches with argv[1] as the CLI; the shim runs without ELECTRON_RUN_AS_NODE set.",
    "  process.argv = [process.argv[0], launchAs, ...(asTyped ? args : [...options, '--config-root', configRoot, ...args.slice(end)])];",
    "  import(require('url').pathToFileURL(entry).href).catch(error => {",
    "    process.stderr.write(`agent-farm: Pane couldn't start its bundled Agent Farm (${error && error.message ? error.message : error}). Nothing was run. Restart Pane, or reinstall it from https://runpane.com.\\n`);",
    '    process.exitCode = 1;',
    '  });',
    '}',
    '',
  ].join('\n');
}

/** `agent-farm [args]` on macOS, Linux, Git Bash, and WSL through interop. */
function posixAgentFarmShim(execPath: string, launcher: string, platform: NodeJS.Platform): string {
  return [
    '#!/bin/sh',
    `# ${PANE_MANAGED_SHIM_MARKER}: Pane rewrites this file at startup; edits are lost.`,
    "# Runs the Agent Farm bundled with this Pane build, with Pane's config root, using its Electron binary as Node.",
    ...(platform === 'win32' ? wslNodeShimLines(execPath, 'agent-farm', launcher, AGENT_FARM_MISSING_MESSAGE) : []),
    `if [ -x ${shellQuote(execPath)} ]; then ELECTRON_RUN_AS_NODE=1 exec ${shellQuote(execPath)} ${shellQuote(launcher)} "$@"; fi`,
    `echo ${shellQuote(AGENT_FARM_MISSING_MESSAGE)} >&2`,
    'exit 127',
    '',
  ].join('\n');
}

function windowsAgentFarmShim(execPath: string, launcher: string): string {
  const [exe, script] = [execPath, launcher].map(value => value.replace(/%/g, '%%'));
  return [
    '@echo off',
    `rem ${PANE_MANAGED_SHIM_MARKER}: Pane rewrites this file at startup; edits are lost.`,
    'setlocal',
    `if not exist "${exe}" goto missing`,
    'set ELECTRON_RUN_AS_NODE=1',
    `"${exe}" "${script}" %*`,
    'exit /b %ERRORLEVEL%',
    ':missing',
    `echo ${AGENT_FARM_MISSING_MESSAGE} 1>&2`,
    'exit /b 1',
    '',
  ].join('\r\n');
}

/**
 * Writes agent-farm, agent-farm.cmd (Windows) and their launcher. A user's own file of that
 * name stays, and runpane still works. The binary is Pane's own Electron even after a CLI-only
 * update, whose Node runtime can't read app.asar.
 */
function writeAgentFarmShim(binDir: string, execPath: string, target: AgentFarmShimTarget, platform: NodeJS.Platform): void {
  const launcher = path.join(binDir, AGENT_FARM_LAUNCHER);
  if (!writeManagedFile(launcher, agentFarmLauncher(target, agentFarmLaunchAs(binDir, platform)), PANE_MANAGED_SHIM_MARKER, 0o644)) return;
  writeManagedFile(path.join(binDir, 'agent-farm'), posixAgentFarmShim(execPath, launcher, platform), PANE_MANAGED_SHIM_MARKER, 0o755);
  if (platform === 'win32') {
    writeManagedFile(path.join(binDir, 'agent-farm.cmd'), windowsAgentFarmShim(execPath, launcher), PANE_MANAGED_SHIM_MARKER, 0o755);
    const folder = path.join(binDir, AGENT_FARM_WINDOWS_FOLDER);
    // Only a real folder of Pane's, or none yet: a link or a file of that name is the person's (review F-7).
    if (!fs.existsSync(folder) || isRealDirectory(folder)) {
      fs.mkdirSync(folder, { recursive: true });
      writeManagedFile(path.join(folder, 'agent-farm.cmd'), windowsAgentFarmShim(execPath, launcher), PANE_MANAGED_SHIM_MARKER, 0o755);
    }
  }
}

const AGENT_FARM_LAUNCHER = 'agent-farm.cjs';
/** On Windows, the folder whose only command is agent-farm.cmd, which Agent Farm's printed child launches name (agentFarmLauncher). */
const AGENT_FARM_WINDOWS_FOLDER = 'agent-farm-launch';
const AGENT_FARM_SHIM_FILES = ['agent-farm', 'agent-farm.cmd', AGENT_FARM_LAUNCHER];

/** A directory itself, not a link to one, nor a file. */
function isRealDirectory(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Whether `cli` names one of Pane's own agent-farm shims in `binDir` (`<PANE_DIR>/bin`), as a launch
 * link's command prints it. Any other path stays the person's own executable (review F-4).
 */
export function isAgentFarmShimPath(cli: string, binDir: string): boolean {
  const resolved = path.resolve(cli);
  const folder = path.join(binDir, AGENT_FARM_WINDOWS_FOLDER);
  return [binDir, folder].some(dir => ['agent-farm', 'agent-farm.cmd'].some(name => {
    const shim = path.resolve(dir, name);
    return process.platform === 'win32' ? shim.toLowerCase() === resolved.toLowerCase() : shim === resolved;
  }));
}

/** The CLI path Agent Farm prints in child launches (agentFarmLauncher): the shim on POSIX, the .cmd-only folder's name on Windows. */
function agentFarmLaunchAs(binDir: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? path.join(binDir, AGENT_FARM_WINDOWS_FOLDER, 'agent-farm') : path.join(binDir, 'agent-farm');
}

/**
 * Pane's agent-farm launcher (`<PANE_DIR>/bin/agent-farm.cjs`) while the shim is installed, for chat
 * tabs to run Agent Farm through, so the child launches it prints name the shim (T-83 P3). Undefined
 * when Profiles is off, the shim isn't written, or the file there isn't Pane's.
 */
export function agentFarmLauncherPath(state: RunpaneShimState | null = currentState): string | undefined {
  if (!state) return undefined;
  const launcher = path.join(state.binDir, AGENT_FARM_LAUNCHER);
  try {
    return !isSymlink(launcher) && fs.readFileSync(launcher, 'utf8').includes(PANE_MANAGED_SHIM_MARKER) ? launcher : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Removes Pane's agent-farm shim files; a user's own file of that name (no marker) or a link stays.
 * The Windows folder is cleaned only when it is a real folder in Pane's bin: a link or a file of
 * that name is left alone with everything it points at (review F-7).
 */
function removeAgentFarmShim(binDir: string): void {
  const folder = path.join(binDir, AGENT_FARM_WINDOWS_FOLDER);
  const nested = isRealDirectory(folder) ? [path.join(AGENT_FARM_WINDOWS_FOLDER, 'agent-farm.cmd')] : [];
  for (const name of [...AGENT_FARM_SHIM_FILES, ...nested]) {
    const file = path.join(binDir, name);
    if (isSymlink(file) || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    if (fs.readFileSync(file, 'utf8').includes(PANE_MANAGED_SHIM_MARKER)) fs.rmSync(file, { force: true });
  }
  if (nested.length && fs.readdirSync(folder).length === 0) fs.rmdirSync(folder);
}

/**
 * The agent-farm shim follows the Profiles switch (T-63): written with a target (Profiles on and
 * this build has the package), removed without one. Runs at install and on every switch change,
 * so new commands in open terminals follow it without a restart.
 */
export function syncAgentFarmShim(target: AgentFarmShimTarget | undefined, state: RunpaneShimState | null = currentState, platform: NodeJS.Platform = process.platform): void {
  if (!state) return;
  if (target) writeAgentFarmShim(state.binDir, state.electronExecPath, target, platform);
  else removeAgentFarmShim(state.binDir);
}

/** The OS command that opens a URL in the system browser. */
function systemOpener(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? 'open' : 'xdg-open';
}

/** `pane-browser <url>...`: BROWSER in Pane's terminals on macOS and Linux. */
function posixBrowserShim(shimPath: string, openIn: LinksOpenIn, platform: NodeJS.Platform): string {
  const opener = systemOpener(platform);
  return [
    '#!/bin/sh',
    `# ${PANE_MANAGED_SHIM_MARKER}: Pane rewrites this file at startup and when Settings > Links changes; edits are lost.`,
    openIn === 'pane'
      ? '# Opens each link in a Pane browser tab beside this terminal, or the system browser when Pane can\'t.'
      : '# Settings > Links opens links in the system browser.',
    'for url in "$@"; do',
    openIn === 'pane'
      ? `  ${shellQuote(shimPath)} panels open --url "$url" --split --source user --yes >/dev/null 2>&1 || ${opener} "$url"`
      : `  ${opener} "$url"`,
    'done',
    '',
  ].join('\n');
}

/** A PowerShell single-quoted string: a quote doubles, nothing else is special. */
function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** `pane-browser.ps1 <url>...`: BROWSER in Pane's terminals on Windows. */
function windowsBrowserShim(state: RunpaneShimState, openIn: LinksOpenIn): string {
  return [
    `# ${PANE_MANAGED_SHIM_MARKER}: Pane rewrites this file at startup and when Settings > Links changes; edits are lost.`,
    openIn === 'pane'
      ? '# Opens each link in a Pane browser tab beside this terminal, or the system browser when Pane can\'t.'
      : '# Settings > Links opens links in the system browser.',
    'param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Urls)',
    ...(openIn === 'pane' ? [`if (-not $env:PANE_DIR) { $env:PANE_DIR = ${psQuote(path.dirname(state.binDir))} }`] : []),
    'foreach ($url in $Urls) {',
    ...(openIn === 'pane' ? [
      // The Electron binary runs the CLI as Node; no batch file ever sees the URL.
      '  $env:ELECTRON_RUN_AS_NODE = \'1\'',
      // A runtime that won't start (a moved or half-updated app) falls back to the system browser.
      `  try { & ${psQuote(state.cli.executable)} ${psQuote(state.cli.script)} panels open --url $url --split --source user --yes *> $null; $opened = $LASTEXITCODE -eq 0 } catch { $opened = $false }`,
      '  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue',
      '  if ($opened) { continue }',
    ] : []),
    '  Start-Process $url',
    '}',
    '',
  ].join('\r\n');
}

/**
 * BROWSER for Pane's terminals: the pane-browser script, and on Windows the PowerShell command that
 * runs it. Forward slashes, because gh splits BROWSER POSIX-style, eating backslashes.
 */
function browserCommand(state: RunpaneShimState, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return state.browserPath;
  return `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${state.browserPath.replace(/\\/g, '/')}"`;
}

/** Writes pane-browser for Settings > Links' choice; Pane calls it at startup and when the setting changes. */
export function writeBrowserShim(openIn: LinksOpenIn, state: RunpaneShimState | null = currentState, platform: NodeJS.Platform = process.platform): void {
  if (!state) return;
  if (platform === 'win32') writeManagedFile(state.browserPath, windowsBrowserShim(state, openIn), PANE_MANAGED_SHIM_MARKER, 0o644);
  else writeManagedFile(state.browserPath, posixBrowserShim(path.join(state.binDir, 'runpane'), openIn, platform), PANE_MANAGED_SHIM_MARKER, 0o755);
}

function posixShim(appDirectory: string, execPath: string, cliPath: string, platform: NodeJS.Platform): string {
  return [
    '#!/bin/sh',
    `# ${PANE_MANAGED_SHIM_MARKER}: Pane rewrites this file at startup; edits are lost.`,
    '# Runs the runpane CLI bundled with this Pane build using its Electron binary as Node,',
    '# or Node on PATH when that binary is gone (a failed update, a moved app).',
    `if [ -z "\${PANE_DIR:-}" ]; then PANE_DIR=${shellQuote(appDirectory)}; export PANE_DIR; fi`,
    ...(platform === 'win32' ? wslShimLines(execPath, cliPath) : []),
    `if [ -x ${shellQuote(execPath)} ]; then ELECTRON_RUN_AS_NODE=1 exec ${shellQuote(execPath)} ${shellQuote(cliPath)} "$@"; fi`,
    `if command -v node >/dev/null 2>&1; then exec node ${shellQuote(cliPath)} "$@"; fi`,
    `echo ${shellQuote(MISSING_RUNTIME_MESSAGE)} >&2`,
    'exit 127',
    '',
  ].join('\n');
}

function windowsShim(appDirectory: string, execPath: string, cliPath: string): string {
  // A batch file expands %NAME% even inside quotes; %% is a literal %.
  const [paneDir, exe, cli] = [appDirectory, execPath, cliPath].map(value => value.replace(/%/g, '%%'));
  return [
    '@echo off',
    `rem ${PANE_MANAGED_SHIM_MARKER}: Pane rewrites this file at startup; edits are lost.`,
    'setlocal',
    `if not defined PANE_DIR set "PANE_DIR=${paneDir}"`,
    `if not exist "${exe}" goto node`,
    'set ELECTRON_RUN_AS_NODE=1',
    `"${exe}" "${cli}" %*`,
    'exit /b %ERRORLEVEL%',
    ':node',
    'where node >nul 2>nul || goto missing',
    `node "${cli}" %*`,
    'exit /b %ERRORLEVEL%',
    ':missing',
    `echo ${MISSING_RUNTIME_MESSAGE} 1>&2`,
    'exit /b 1',
    '',
  ].join('\r\n');
}

/** zsh: move the bin dir to the front of $path (zsh keeps $path and $PATH in sync). */
function zshPathLines(binDir: string): string[] {
  const quoted = shellQuote(binDir);
  return [
    `_pane_runpane_path() { path=(${quoted} \${path:#${quoted}}); }`,
    '_pane_runpane_path',
    'typeset -ga precmd_functions 2>/dev/null || true',
    '# Keep the hook last so tools that edit PATH before each prompt (direnv, nvm) cannot bury the shim.',
    'precmd_functions=(${precmd_functions:#_pane_runpane_path} _pane_runpane_path) 2>/dev/null || true',
    'rehash 2>/dev/null || true',
  ];
}

/**
 * zsh reads startup files from $ZDOTDIR, so Pane points ZDOTDIR at these
 * wrappers. Each one sources the user's matching file from their real
 * ZDOTDIR (PANE_USER_ZDOTDIR, else $HOME), then points ZDOTDIR back here for
 * the next stage. The last stage restores the user's ZDOTDIR for the session.
 */
function zshWrapperFiles(binDir: string, wrapperDir: string) {
  const wrapper = shellQuote(wrapperDir);
  const stage = (file: string, extra: string[] = [], finish: string[] = []) => [
    `# ${MANAGED_SHELL_MARKER}: Pane rewrites this file at startup; edits are lost.`,
    '_pane_user_zdotdir="${PANE_USER_ZDOTDIR:-$HOME}"',
    ...extra,
    'export ZDOTDIR="$_pane_user_zdotdir"',
    `[[ -f "$_pane_user_zdotdir/${file}" ]] && source "$_pane_user_zdotdir/${file}"`,
    '# A user file may move ZDOTDIR; later stages read the user files from there.',
    '[[ "$ZDOTDIR" != "$_pane_user_zdotdir" ]] && export PANE_USER_ZDOTDIR="$ZDOTDIR"',
    ...finish,
    '',
  ].join('\n');
  // /etc/zshrc (macOS) derives HISTFILE from ZDOTDIR while it still points here.
  const historyFix = [
    `[[ "\${HISTFILE:-}" == ${shellQuote(path.join(wrapperDir, '.zsh_history'))} ]] && HISTFILE="$_pane_user_zdotdir/.zsh_history"`,
  ];
  return {
    '.zshenv': stage('.zshenv', [], [`export ZDOTDIR=${wrapper}`]),
    '.zprofile': stage('.zprofile', [], [`export ZDOTDIR=${wrapper}`]),
    '.zshrc': stage('.zshrc', historyFix, [
      ...zshPathLines(binDir),
      // An interactive non-login shell (Pane's default, -i) ends here.
      `if [[ -o login ]]; then export ZDOTDIR=${wrapper}; else export ZDOTDIR="\${PANE_USER_ZDOTDIR:-$HOME}"; fi`,
    ]),
    '.zlogin': stage('.zlogin', [], [
      ...zshPathLines(binDir),
      'export ZDOTDIR="${PANE_USER_ZDOTDIR:-$HOME}"',
    ]),
  };
}

/** Move `dir` (a shell expression) to the front of PATH now and before each prompt. */
function bashPathLines(dir: string): string[] {
  return [
    '_pane_runpane_path() {',
    `  local dir=${dir} rest=":$PATH:"`,
    '  rest="${rest//:$dir:/:}"; rest="${rest#:}"; rest="${rest%:}"',
    '  PATH="$dir${rest:+:$rest}"',
    '}',
    '_pane_runpane_path',
    'case ";${PROMPT_COMMAND:-};" in',
    '  *";_pane_runpane_path;"*) ;;',
    '  *) PROMPT_COMMAND="${PROMPT_COMMAND:+$PROMPT_COMMAND;}_pane_runpane_path" ;;',
    'esac',
    'hash -r 2>/dev/null || true',
  ];
}

/** bash --rcfile replaces ~/.bashrc for an interactive non-login shell. */
/**
 * Bash remembers where it found each command and, by default, fails when that file is gone. Pane
 * removes its agent-farm shim when Profiles is turned off (T-63, review F-8), so bash looks the
 * command up on PATH again instead, as zsh already does.
 */
const BASH_CHECKHASH_LINES = ['shopt -s checkhash 2>/dev/null'];

function bashRcFile(binDir: string): string {
  return [
    `# ${MANAGED_SHELL_MARKER}: Pane rewrites this file at startup; edits are lost.`,
    '# Same files an interactive non-login bash reads, then keep runpane first on PATH.',
    '[ -f /etc/bash.bashrc ] && . /etc/bash.bashrc',
    '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"',
    ...BASH_CHECKHASH_LINES,
    ...bashPathLines(shellQuote(binDir)),
    '',
  ].join('\n');
}

/**
 * WSL terminals start a login bash. This rcfile reads the same files a login
 * bash reads, then puts the Windows bin directory, as a Linux path, first.
 */
function wslBashRcFile(binDir: string): string {
  return [
    `# ${MANAGED_SHELL_MARKER}: Pane rewrites this file at startup; edits are lost.`,
    '# Same files a login bash reads, then keep runpane first on PATH.',
    '[ -f /etc/profile ] && . /etc/profile',
    'if [ -f "$HOME/.bash_profile" ]; then . "$HOME/.bash_profile"',
    'elif [ -f "$HOME/.bash_login" ]; then . "$HOME/.bash_login"',
    'elif [ -f "$HOME/.profile" ]; then . "$HOME/.profile"; fi',
    ...BASH_CHECKHASH_LINES,
    `_pane_runpane_dir=$(${WSLPATH} -u ${shellQuote(binDir)} 2>/dev/null)`,
    '# An empty dir would put the current folder on PATH.',
    'if [ -n "$_pane_runpane_dir" ]; then',
    'export PANE_RUNPANE_BIN="$_pane_runpane_dir/runpane"',
    `export ${AGENT_FARM_HOST_ENV.sessionHook}="$PANE_RUNPANE_BIN"`,
    ...bashPathLines('"$_pane_runpane_dir"'),
    'fi',
    '# Mark each prompt (OSC 133 A). Pane cannot see which process holds a WSL terminal, so this is',
    '# how it learns that a program which reported its status (OSC 7501) has exited.',
    String.raw`_pane_prompt_mark() { printf '\033]133;A\007'; }`,
    'case ";${PROMPT_COMMAND:-};" in',
    '  *";_pane_prompt_mark;"*) ;;',
    '  *) PROMPT_COMMAND="_pane_prompt_mark${PROMPT_COMMAND:+;$PROMPT_COMMAND}" ;;',
    'esac',
    '',
  ].join('\n');
}

/** fish --init-command runs after the user's config files. */
function fishInitCommand(binDir: string): string {
  const quoted = shellQuote(binDir);
  return [
    `function _pane_runpane_path --on-event fish_prompt; set -gx PATH ${quoted} (string match -v -- ${quoted} $PATH); end`,
    '_pane_runpane_path',
  ].join('; ');
}

/**
 * Install the shim and shell wrappers under `<appDirectory>`. Returns null
 * (and leaves terminals untouched) when the bundled CLI is missing or a
 * target is not ours to overwrite.
 */
export function installRunpaneShim(options: InstallRunpaneShimOptions): RunpaneShimState | null {
  const platform = options.platform ?? process.platform;
  let cli: string;
  try {
    // Plain reads work inside Electron's asar archive; the copy runs outside it.
    cli = fs.readFileSync(options.bundledCliPath, 'utf8');
  } catch {
    return null;
  }

  const binDir = path.join(options.appDirectory, 'bin');
  ensureDirectory(binDir);
  let cliPath = path.join(binDir, 'runpane.cjs');
  let execPath = options.execPath;
  const overrideFile = path.join(binDir, 'runpane-override.json');
  if (fs.existsSync(overrideFile)) {
    // CLI-only updates are an explicit installation choice. Older Pane startup
    // must neither overwrite that package nor switch its runtime back to Electron.
    if (isSymlink(overrideFile)) return null;
    const override = decodeBoundary(JSON.parse(fs.readFileSync(overrideFile, 'utf8')), boundary.object({
      version: boundary.nonEmptyString,
      entrypoint: boundary.nonEmptyString,
      runtime: boundary.nonEmptyString,
    }));
    const root = fs.realpathSync(path.join(binDir, 'cli'));
    for (const file of [override.entrypoint, override.runtime]) {
      const relative = path.relative(root, fs.realpathSync(file));
      if (relative.startsWith('..') || path.isAbsolute(relative) || !fs.statSync(file).isFile()) return null;
    }
    cliPath = override.entrypoint;
    execPath = override.runtime;
  } else if (!writeManagedFile(cliPath, cli, null, 0o644)) return null;

  const shimPath = path.join(binDir, platform === 'win32' ? 'runpane.cmd' : 'runpane');
  // Git Bash on Windows also finds the extensionless POSIX shim.
  if (!writeManagedFile(path.join(binDir, 'runpane'), posixShim(options.appDirectory, execPath, cliPath, platform), PANE_MANAGED_SHIM_MARKER, 0o755)) {
    return null;
  }
  if (platform === 'win32'
    && !writeManagedFile(shimPath, windowsShim(options.appDirectory, execPath, cliPath), PANE_MANAGED_SHIM_MARKER, 0o755)) {
    return null;
  }

  // pane-node is a convenience: a user's own file of that name stays, and runpane still works.
  writeManagedFile(path.join(binDir, 'pane-node'), posixNodeShim(execPath, platform), PANE_MANAGED_SHIM_MARKER, 0o755);
  if (platform === 'win32') writeManagedFile(path.join(binDir, 'pane-node.cmd'), windowsNodeShim(execPath), PANE_MANAGED_SHIM_MARKER, 0o755);

  const zshDotDir = path.join(options.appDirectory, 'shell', 'zsh');
  const bashDir = path.join(options.appDirectory, 'shell', 'bash');
  ensureDirectory(zshDotDir);
  ensureDirectory(bashDir);
  for (const [name, content] of Object.entries(zshWrapperFiles(binDir, zshDotDir))) {
    writeManagedFile(path.join(zshDotDir, name), content, MANAGED_SHELL_MARKER, 0o644);
  }
  const bashRc = path.join(bashDir, 'rcfile');
  writeManagedFile(bashRc, bashRcFile(binDir), MANAGED_SHELL_MARKER, 0o644);
  const browserPath = path.join(binDir, platform === 'win32' ? 'pane-browser.ps1' : 'pane-browser');
  currentState = { binDir, shimPath, cli: { executable: execPath, script: cliPath }, browserPath, zshDotDir, bashRcFile: bashRc, electronExecPath: options.execPath };
  writeBrowserShim(options.openLinksIn ?? 'pane', currentState, platform);
  syncAgentFarmShim(options.agentFarm, currentState, platform);
  if (platform === 'win32') {
    const wslRc = path.join(bashDir, 'wsl-rcfile');
    if (writeManagedFile(wslRc, wslBashRcFile(binDir), MANAGED_SHELL_MARKER, 0o644)) currentState.wslBashRcFile = wslRc;
  }
  return currentState;
}

/** The installed shim, or null when this Pane has none. */
export function getRunpaneShimState(): RunpaneShimState | null {
  return currentState;
}

export function installRunpaneShimBestEffort(appDirectory: string, openLinksIn: LinksOpenIn, agentFarm?: AgentFarmShimTarget): RunpaneShimState | null {
  try {
    // An AppImage's execPath is a per-launch mount; APPIMAGE is the stable file.
    const state = installRunpaneShim({ appDirectory, bundledCliPath: defaultBundledRunpaneCliPath(), execPath: getAppExecutablePath(), openLinksIn, agentFarm });
    if (!state) console.warn('[runpane] Bundled CLI unavailable; terminals will use runpane from PATH if installed');
    return state;
  } catch (error) {
    console.warn('[runpane] Failed to install the runpane shim:', error);
    return null;
  }
}

function prependPath(currentPath: string | undefined, dir: string, delimiter: string): string {
  const parts = (currentPath ?? '').split(delimiter).filter(part => part && part !== dir);
  return [dir, ...parts].join(delimiter);
}

export interface ShellLaunch {
  args: string[];
  env: SpawnEnv;
}

/**
 * Put Pane's runpane first on PATH for an interactive shell launch. zsh, bash
 * and fish also re-apply it after the user's startup files; other shells get
 * the PATH prepend only.
 */
export function withRunpaneOnPath(
  shell: { name: string; args: string[] },
  env: SpawnEnv,
  state: RunpaneShimState | null = currentState,
  platform: NodeJS.Platform = process.platform,
): ShellLaunch {
  if (!state) return { args: shell.args, env };
  const delimiter = platform === 'win32' ? ';' : ':';
  const nextEnv: SpawnEnv = {
    ...env,
    PATH: prependPath(env.PATH, state.binDir, delimiter),
    PANE_RUNPANE_BIN: state.shimPath,
    // Agent Farm's Claude SessionStart hook runs `"$AGENT_FARM_SESSION_HOOK" session-start` (D-403).
    [AGENT_FARM_HOST_ENV.sessionHook]: state.shimPath,
  };
  nextEnv.BROWSER = browserCommand(state, platform);
  if (platform === 'win32') return { args: shell.args, env: nextEnv };

  switch (shell.name) {
    case 'zsh': {
      // Keep the user's own ZDOTDIR (if any) as the source of their startup files.
      const userZdotdir = env.ZDOTDIR && env.ZDOTDIR !== state.zshDotDir ? env.ZDOTDIR : env.PANE_USER_ZDOTDIR;
      if (userZdotdir) nextEnv.PANE_USER_ZDOTDIR = userZdotdir;
      else delete nextEnv.PANE_USER_ZDOTDIR;
      nextEnv.ZDOTDIR = state.zshDotDir;
      return { args: shell.args, env: nextEnv };
    }
    case 'bash':
      // --rcfile only applies to interactive non-login shells, which is how Pane starts bash.
      if (shell.args.includes('-l') || shell.args.includes('--login')) return { args: shell.args, env: nextEnv };
      return { args: ['--rcfile', state.bashRcFile, ...shell.args], env: nextEnv };
    case 'fish':
      return { args: [...shell.args, '--init-command', fishInitCommand(state.binDir)], env: nextEnv };
    default:
      return { args: shell.args, env: nextEnv };
  }
}

/** Non-interactive commands (run scripts, workspace exec, chat tab agents) only need the PATH prepend and BROWSER. */
export function withRunpaneBinOnPath<Env extends SpawnEnv | NodeJS.ProcessEnv>(env: Env, state: RunpaneShimState | null = currentState, platform: NodeJS.Platform = process.platform): Env {
  if (!state) return env;
  return { ...env, PATH: prependPath(env.PATH, state.binDir, platform === 'win32' ? ';' : ':'), PANE_RUNPANE_BIN: state.shimPath, BROWSER: browserCommand(state, platform) };
}

/** Marks the PATH lines Pane appends to a user's shell startup file. */
const USER_PATH_MARKER = 'pane-runpane-path v1';
/** Records which targets already got the entry, so one the user removes stays removed. */
const USER_PATH_RECORD = 'user-path.json';
const WINDOWS_USER_PATH = 'HKCU\\Environment\\Path';

type UserPathResult = 'changed' | 'present' | 'refused';

export interface AddRunpaneToUserPathOptions {
  binDir: string;
  home?: string;
  /** The user's login shell; it decides which startup files get the PATH lines. */
  loginShell?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** A packaged build on the default data directory; dev and side-by-side builds never touch the user's profile. */
  installed?: boolean;
  windowsUserPath?: WindowsUserPathStore;
}

/**
 * The .zshenv zsh reads for this user: in ZDOTDIR when /etc/zshenv or the
 * inherited environment sets one, else in $HOME. A Pane started from the Dock
 * may not inherit it, so ask zsh; -f skips the user's own files but still
 * reads /etc/zshenv.
 */
async function zshEnvFile(loginShell: string, home: string, binDir: string, env: NodeJS.ProcessEnv): Promise<string> {
  // Pane's own terminals point ZDOTDIR at its wrapper; that is not the user's.
  const inherited = env.ZDOTDIR && env.ZDOTDIR !== path.join(path.dirname(binDir), 'shell', 'zsh') ? env.ZDOTDIR : env.PANE_USER_ZDOTDIR;
  const probeEnv: NodeJS.ProcessEnv = { ...env, HOME: home, ZDOTDIR: inherited };
  if (!inherited) delete probeEnv.ZDOTDIR;
  const probed = await new Promise<string>(resolve => {
    execFile(loginShell, ['-f', '-c', 'printf %s "$ZDOTDIR"'], { env: probeEnv, timeout: 3_000, windowsHide: true },
      (error, stdout) => resolve(error ? '' : String(stdout)));
  });
  return path.join(probed || inherited || home, '.zshenv');
}

/**
 * zsh: .zshenv, read by every zsh. bash: ~/.bashrc, and on macOS the login
 * file bash reads first (.bash_profile, .bash_login, .profile); Pane creates
 * .bash_profile only when none exists, since it would hide the others.
 * fish: a conf.d file.
 */
async function shellStartupFiles(home: string, loginShell: string, platform: NodeJS.Platform, binDir: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const shell = path.basename(loginShell);
  const loginFiles = ['.bash_profile', '.bash_login', '.profile'].map(name => path.join(home, name));
  const bashLogin = loginFiles.find(file => fs.existsSync(file)) ?? (shell === 'bash' ? loginFiles[0] : undefined);
  const files = platform === 'darwin' && bashLogin ? [bashLogin] : [];
  if (shell === 'zsh') files.unshift(await zshEnvFile(loginShell, home, binDir, env));
  if (shell === 'bash') files.unshift(path.join(home, '.bashrc'));
  if (shell === 'fish') files.unshift(path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'fish', 'conf.d', 'pane.fish'));
  return files;
}

function shellPathBlock(file: string, binDir: string): string {
  const quoted = shellQuote(binDir);
  const body = file.endsWith('.fish')
    ? [`if not contains -- ${quoted} $PATH`, `    set -gx PATH $PATH ${quoted}`, 'end']
    : ['case ":$PATH:" in', `  *:${quoted}:*) ;;`, `  *) export PATH="\${PATH:+$PATH:}"${quoted} ;;`, 'esac'];
  return [
    `# ${USER_PATH_MARKER}: Pane added these lines so runpane works in every terminal.`,
    '# Delete them to undo; Pane does not add them again.',
    ...body,
    `# end ${USER_PATH_MARKER}`,
    '',
  ].join('\n');
}

/** Append the block once, keeping the file's mode. A symbolic link is left alone. */
function appendShellPathBlock(file: string, binDir: string): UserPathResult {
  if (isSymlink(file)) return 'refused';
  const exists = fs.existsSync(file);
  const previous = exists ? fs.readFileSync(file, 'utf8') : '';
  if (previous.includes(USER_PATH_MARKER)) return 'present';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const separator = previous === '' ? '' : previous.endsWith('\n') ? '\n' : '\n\n';
  const mode = exists ? fs.statSync(file).mode & 0o7777 : 0o644;
  return writeManagedFile(file, `${previous}${separator}${shellPathBlock(file, binDir)}`, null, mode) ? 'changed' : 'refused';
}

function powershell(script: string, env: NodeJS.ProcessEnv = {}): Promise<string> {
  const encoded = Buffer.from(`$ErrorActionPreference = 'Stop'\n${script}`, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { env: { ...process.env, ...env }, timeout: 30_000, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) return resolve(String(stdout));
        // Node's message repeats the whole encoded script; keep the reason.
        const detail = String(stderr).trim().split(/\r?\n/)[0] || (error.killed ? 'timed out' : `exit code ${error.code ?? 'unknown'}`);
        reject(new Error(`powershell.exe failed: ${detail}`));
      });
  });
}

// Base64 keeps non-ASCII PATH entries intact whatever the console code page is.
const READ_WINDOWS_USER_PATH = [
  "$key = Get-Item -LiteralPath 'HKCU:\\Environment'",
  "$value = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')",
  "$kind = if ($null -eq $value) { 'None' } else { $key.GetValueKind('Path').ToString() }",
  '[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$kind`n$value")))',
].join('\n');

// Set-ItemProperty keeps the value's type, unlike [Environment]::SetEnvironmentVariable,
// which rewrites REG_EXPAND_SZ as REG_SZ. The broadcast lets Explorer hand new terminals the new PATH.
const WRITE_WINDOWS_USER_PATH = [
  "Set-ItemProperty -LiteralPath 'HKCU:\\Environment' -Name 'Path' -Value $env:PANE_USER_PATH -Type $env:PANE_USER_PATH_KIND",
  'try {',
  "  Add-Type -Namespace Pane -Name Environment -MemberDefinition '[DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);'",
  '  $result = [UIntPtr]::Zero',
  "  [void][Pane.Environment]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)",
  '} catch {}',
].join('\n');

/** HKCU\Environment\Path and its registry type: String, ExpandString, or None when the value is missing. */
export interface WindowsUserPath {
  kind: string;
  value: string;
}

/** Reads and writes the Windows user PATH. */
interface WindowsUserPathStore {
  read(): Promise<WindowsUserPath>;
  write(next: WindowsUserPath): Promise<void>;
}

const registryUserPath: WindowsUserPathStore = {
  async read() {
    const decoded = Buffer.from((await powershell(READ_WINDOWS_USER_PATH)).trim(), 'base64').toString('utf8');
    const newline = decoded.indexOf('\n');
    return { kind: decoded.slice(0, newline), value: decoded.slice(newline + 1) };
  },
  async write(next) {
    await powershell(WRITE_WINDOWS_USER_PATH, { PANE_USER_PATH: next.value, PANE_USER_PATH_KIND: next.kind });
  },
};

/** Append to the user PATH once, keeping REG_EXPAND_SZ or REG_SZ as it was. */
async function appendWindowsUserPath(binDir: string, env: NodeJS.ProcessEnv, store: WindowsUserPathStore): Promise<UserPathResult> {
  const { kind, value } = await store.read();
  if (kind !== 'None' && kind !== 'String' && kind !== 'ExpandString') return 'refused';
  // C:\x\bin, C:/x/bin/ and "C:\x\bin" are one entry to Windows.
  const normalize = (entry: string) => entry.trim().replace(/^"(.*)"$/, '$1')
    .replace(/%([^%]+)%/g, (match, name: string) => env[name] ?? match)
    .replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
  if (value.split(';').some(entry => normalize(entry) === normalize(binDir))) return 'present';
  await store.write({
    kind: kind === 'String' ? 'String' : 'ExpandString',
    value: value === '' || value.endsWith(';') ? `${value}${binDir}` : `${value};${binDir}`,
  });
  return 'changed';
}

function readUserPathRecord(file: string): string[] {
  try {
    return decodeBoundary(JSON.parse(fs.readFileSync(file, 'utf8')), boundary.object({ done: boundary.array(boundary.string) })).done;
  } catch {
    return [];
  }
}

/**
 * Put `binDir` at the end of the user's own PATH so `runpane` works in
 * terminals Pane did not open. A runpane installed with npm keeps winning there.
 * Each target is changed at most once. Returns the targets it changed.
 */
export async function addRunpaneToUserPath(options: AddRunpaneToUserPathOptions): Promise<string[]> {
  const env = options.env ?? process.env;
  if (isOsIntegrationDisabled(env) || !(options.installed ?? isPackagedOnDefaultDirectory())) return [];
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();
  const recordFile = path.join(options.binDir, USER_PATH_RECORD);
  const done = readUserPathRecord(recordFile);
  const targets = platform === 'win32'
    ? [WINDOWS_USER_PATH]
    : await shellStartupFiles(home, options.loginShell ?? os.userInfo().shell ?? env.SHELL ?? '', platform, options.binDir, env);
  const changed: string[] = [];
  for (const target of targets.filter(candidate => !done.includes(candidate))) {
    let result: UserPathResult;
    try {
      result = target === WINDOWS_USER_PATH ? await appendWindowsUserPath(options.binDir, env, options.windowsUserPath ?? registryUserPath) : appendShellPathBlock(target, options.binDir);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[runpane] Could not add ${options.binDir} to PATH in ${target} (${reason}). Pane retries at its next start; until then, add it by hand.`);
      continue;
    }
    if (result === 'refused') continue;
    if (result === 'changed') changed.push(target);
    done.push(target);
    writeManagedFile(recordFile, `${JSON.stringify({ done }, null, 2)}\n`, null, 0o644);
  }
  return changed;
}

export async function addRunpaneToUserPathBestEffort(): Promise<void> {
  if (!currentState) return;
  try {
    const changed = await addRunpaneToUserPath({ binDir: currentState.binDir });
    if (changed.length > 0) console.log(`[runpane] Added ${currentState.binDir} to PATH in ${changed.join(', ')}`);
  } catch (error) {
    console.warn(`[runpane] Could not add ${currentState.binDir} to the user PATH (${error instanceof Error ? error.message : String(error)}). Pane retries at its next start.`);
  }
}
