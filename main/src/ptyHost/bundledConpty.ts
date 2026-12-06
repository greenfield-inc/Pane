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
 * is attached, and drops the answers a renderer's xterm.js writes to the same
 * questions so that each is answered once.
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

import type { IWindowsPtyForkOptions } from '@lydell/node-pty';

/** Set to `1` to keep terminal tabs on the ConPTY built into Windows. */
const DISABLE_BUNDLED_CONPTY_ENV = 'PANE_DISABLE_BUNDLED_CONPTY';

/**
 * What Pane answers to `CSI c`: a VT100 with the advanced video option, the
 * same answer xterm.js gives.
 */
export const DEVICE_ATTRIBUTES_REPLY = '\x1b[?1;2c';

// A device-attributes answer (`CSI ? Ps ; … c`) or a cursor-position answer
// (`CSI row ; column R`), wherever it sits in input.
// oxlint-disable-next-line no-control-regex -- matching escape sequences
const CONSOLE_QUERY_ANSWERS = /\x1b\[(?:\?[\d;]*c|\d+;\d+R)/g;

/** What decides a tab's ConPTY: the shell it runs, and whether Pane starts an agent in it. */
export interface ConptyTab {
  /** The tab's shell is Git Bash (not WSL, whose `wsl.exe` is a native program). */
  gitBash: boolean;
  /** Pane starts an agent in the tab, so the agent reads the keys, not the shell. */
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

/**
 * Input with every device-attributes and cursor-position answer removed.
 *
 * The main process answers both for a terminal on the bundled ConPTY, so the
 * answer a renderer's xterm.js writes to the same question would be a second
 * one, and the shell would print it as typed text. No key is lost: ConPTY
 * turns on win32-input-mode, where every key travels as `CSI … _`. (In
 * xterm's own encoding a modified F3 is `CSI 1 ; modifier R`.)
 */
export function withoutConsoleQueryAnswers(input: string): string {
  return input.includes('\x1b[') ? input.replace(CONSOLE_QUERY_ANSWERS, '') : input;
}

type SpawnPty<Pty> = (file: string, args: string[] | string, options: IWindowsPtyForkOptions) => Pty;

/**
 * Start a PTY on the bundled ConPTY, or on the built-in one when the bundled
 * one cannot start (its DLL is missing from the install, say). A failure that
 * is not about ConPTY, such as a shell that does not exist, fails the second
 * start the same way and reaches the caller unchanged. `bundledConpty` says
 * which one the PTY runs on.
 */
export function spawnOnBundledConpty<Pty>(
  spawn: SpawnPty<Pty>,
  file: string,
  args: string[] | string,
  options: IWindowsPtyForkOptions,
  warn: (message: string) => void = console.warn,
) {
  try {
    return { pty: spawn(file, args, { ...options, useConptyDll: true }), bundledConpty: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    warn(`[conpty] The bundled ConPTY did not start (${reason}). Starting ${file} on the ConPTY built into Windows; `
      + 'Programs that ask before reporting OSC 7501 status (Claude Code, Pi) will not report in this tab.');
    return { pty: spawn(file, args, options), bundledConpty: false };
  }
}
