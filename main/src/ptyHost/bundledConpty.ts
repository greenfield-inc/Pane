/**
 * Which Windows console layer (ConPTY) a terminal tab runs on.
 *
 * Windows has a ConPTY built in, and node-pty ships a newer one beside its
 * native module (`conpty/conpty.dll` and `conpty/OpenConsole.exe`, the pair
 * Windows Terminal uses). They differ in one way Pane depends on: the built-in
 * one answers a program's device-attributes request (`CSI c`) itself, at once,
 * while the bundled one passes the request to the terminal and the answer back
 * in order. Agents that ask "do you read OSC 7501?" and then send `CSI c` give
 * up when that second answer arrives first, so only the bundled one lets them
 * report (docs/PROGRAM_STATUS.md, Windows).
 *
 * The bundled ConPTY also asks the terminal questions of its own and waits for
 * the answers: `CSI c` when it starts (three seconds before the shell prints
 * anything, unanswered), and the cursor position (`CSI 6 n`) after a resize
 * (typed keys wait half a second or more, and PowerShell's prompt stalls). So
 * only a terminal that always answers may use it. `TerminalPanelManager` does,
 * from the main process's own model of the screen, whether or not a renderer
 * is attached. It answers the requests the built-in ConPTY answered itself
 * (`CSI c`, `CSI > c`, `CSI 5 n`, `CSI 6 n`, `CSI ? 6 n`), in the order they
 * were asked, and drops the answers a renderer's xterm.js writes to the same
 * requests so that each is answered once.
 *
 * Git Bash is the exception. On the bundled ConPTY its MSYS runtime (seen with
 * Git for Windows 2.55.0, MSYS 3.6.9) reorders what a person types while a
 * native Windows program is finishing, and its prompt runs `git.exe` after
 * every command. A program that reads the keys itself, as an agent does, is
 * not affected. So a plain Git Bash tab stays on the built-in ConPTY, and a
 * tab Pane starts an agent in uses the bundled one whatever its shell. What
 * remains: once that agent exits, its tab is a Git Bash prompt on the bundled
 * ConPTY, where text typed ahead of the prompt can arrive out of order.
 *
 * No imports from Pane's services: the PTY host process loads this file.
 */

import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { IWindowsPtyForkOptions } from '@lydell/node-pty';

/** Set to `1` to keep terminal tabs on the ConPTY built into Windows. */
const DISABLE_BUNDLED_CONPTY_ENV = 'PANE_DISABLE_BUNDLED_CONPTY';

/**
 * What Pane answers to `CSI c`: a VT100 with the advanced video option, the
 * same answer xterm.js gives.
 */
export const DEVICE_ATTRIBUTES_REPLY = '\x1b[?1;2c';
/** What Pane answers to `CSI > c` (secondary device attributes), as xterm.js does. */
export const SECONDARY_DEVICE_ATTRIBUTES_REPLY = '\x1b[>0;276;0c';
/** What Pane answers to `CSI 5 n` (device status): ready. */
export const DEVICE_STATUS_REPLY = '\x1b[0n';

// An answer to one of the requests the main process answers on the bundled
// ConPTY, wherever it sits in input: device attributes (`CSI ? … c`,
// `CSI > … c`), device status (`CSI 0 n`), and the cursor position
// (`CSI row ; column R`, `CSI ? row ; column R`).
// oxlint-disable-next-line no-control-regex -- matching escape sequences
const CONSOLE_QUERY_ANSWERS = /\x1b\[(?:[?>][\d;]*c|0n|\??\d+;\d+R)/g;
const BRACKETED_PASTE_START = '\x1b[200~';

/** What decides a tab's ConPTY: the shell it runs, and whether Pane starts an agent in it. */
export interface ConptyTab {
  /** The tab's shell is Git Bash (not WSL, whose `wsl.exe` is a native program). */
  gitBash: boolean;
  /** Pane starts an agent in the tab ({@link paneStartsAgent}), so the agent reads the keys, not the shell. */
  startsAgent: boolean;
}

/**
 * Whether this terminal tab should try the bundled ConPTY: on Windows, every
 * tab except a plain Git Bash one (see the top of this file).
 */
export function prefersBundledConpty(
  tab: ConptyTab,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (platform !== 'win32' || env[DISABLE_BUNDLED_CONPTY_ENV] === '1') return false;
  return tab.startsAgent || !tab.gitBash;
}

/** What a tab's saved state says about how it was launched. */
export interface TabLaunch {
  /** The command Pane types into the tab's shell when it starts. */
  initialCommand?: string;
  /** The `initialCommand` Pane started an agent with, saved at that start. */
  agentLaunch?: string;
  agentType?: string;
  /** How Pane knows `agentType`: `declared`, `command`, `process` or `screen`. */
  agentDetection?: string;
}

/**
 * Whether Pane itself starts an agent in this tab: it types a launch command,
 * and that command names an agent or was declared to run one. An agent the
 * person started by hand, which Pane only noticed from the process or the
 * screen, does not count: at its next start that tab is a plain shell again.
 * `agentLaunch` keeps the answer for a launch command across restarts, after
 * a later detection has replaced `agentDetection`.
 */
export function paneStartsAgent(launch: TabLaunch, commandNamesAgent: boolean): boolean {
  if (!launch.initialCommand) return false;
  if (launch.agentLaunch === launch.initialCommand || commandNamesAgent) return true;
  return Boolean(launch.agentType) && launch.agentDetection !== 'process' && launch.agentDetection !== 'screen';
}

/**
 * Input from a viewer with its answers to the console requests removed.
 *
 * The main process answers them for a terminal on the bundled ConPTY, so the
 * answer a renderer's xterm.js writes to the same request would be a second
 * one, and the shell would print it as typed text. No key is lost: ConPTY
 * turns on win32-input-mode, where every key travels as `CSI … _`. (In
 * xterm's own encoding a modified F3 is `CSI 1 ; modifier R`.) A bracketed
 * paste is passed on whole, whatever it contains.
 */
export function withoutConsoleQueryAnswers(input: string): string {
  if (!input.includes('\x1b[') || input.includes(BRACKETED_PASTE_START)) return input;
  return input.replace(CONSOLE_QUERY_ANSWERS, '');
}

const BUNDLED_CONPTY_FILES = [path.join('conpty', 'conpty.dll'), path.join('conpty', 'OpenConsole.exe')];

/** The entry (`lib/index.js`) of node-pty's package for this machine; its `package.json` is not exported. */
export function platformPackageEntry(): string {
  return createRequire(createRequire(__filename).resolve('@lydell/node-pty')).resolve(`@lydell/node-pty-${process.platform}-${process.arch}`);
}

/**
 * The folder node-pty loads its native module from on this machine, in the
 * order node-pty itself looks, or undefined when it cannot be found. Inside a
 * packaged app the files sit beside `app.asar`, not in it.
 */
function nativeModuleDirectory(): string | undefined {
  try {
    const root = path.dirname(path.dirname(platformPackageEntry())).replace(/([\\/])app\.asar([\\/])/u, '$1app.asar.unpacked$2');
    return [path.join('build', 'Release'), path.join('build', 'Debug'), path.join('prebuilds', `${process.platform}-${process.arch}`)]
      .map(directory => path.join(root, directory))
      .find(directory => fs.existsSync(path.join(directory, 'conpty.node')));
  } catch {
    return undefined;
  }
}

/**
 * Why the bundled ConPTY cannot start here, or undefined when its files are in
 * place. node-pty reports a missing `conpty.dll` itself, but with only
 * `OpenConsole.exe` missing the DLL quietly uses the console host built into
 * Windows, so both are looked for before asking for the bundled one.
 */
export function bundledConptyProblem(
  findDirectory: () => string | undefined = nativeModuleDirectory,
  exists: (file: string) => boolean = fs.existsSync,
): string | undefined {
  const directory = findDirectory();
  if (!directory) return 'node-pty\'s native module was not found';
  const missing = BUNDLED_CONPTY_FILES.filter(file => !exists(path.join(directory, file)));
  return missing.length > 0 ? `${missing.join(' and ')} missing from ${directory}` : undefined;
}

type SpawnPty<Pty> = (file: string, args: string[] | string, options: IWindowsPtyForkOptions) => Pty;

const BUILT_IN_NOTE = 'Programs that ask before reporting OSC 7501 status (Claude Code, Pi) will not report in this tab.';

/**
 * Start a PTY on the bundled ConPTY, or on the built-in one when the bundled
 * one cannot start: its files are missing from the install (`problem`), or
 * starting it fails with an error about ConPTY. Any other failure, such as a
 * shell that does not exist, reaches the caller as it is. `bundledConpty` says
 * which one the PTY runs on.
 */
export function spawnOnBundledConpty<Pty>(
  spawn: SpawnPty<Pty>,
  file: string,
  args: string[] | string,
  options: IWindowsPtyForkOptions,
  warn: (message: string) => void = console.warn,
  findProblem: () => string | undefined = bundledConptyProblem,
) {
  const problem = findProblem();
  if (problem) {
    warn(`[conpty] The bundled ConPTY cannot start (${problem}). Starting ${file} on the ConPTY built into Windows. ${BUILT_IN_NOTE} Reinstall Pane to restore the files.`);
    return { pty: spawn(file, args, options), bundledConpty: false };
  }
  try {
    return { pty: spawn(file, args, { ...options, useConptyDll: true }), bundledConpty: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (!/conpty|pseudo ?console/iu.test(reason)) throw error;
    warn(`[conpty] The bundled ConPTY did not start (${reason}). Starting ${file} on the ConPTY built into Windows. ${BUILT_IN_NOTE}`);
    return { pty: spawn(file, args, options), bundledConpty: false };
  }
}
