import { execFile, spawn, type ChildProcess } from 'child_process';
import * as os from 'os';
import { isDevelopmentBuild } from './appDirectory';
import { ShellDetector } from './shellDetector';
import { windowsCommandShell, windowsSystemProgram } from './windowsProgram';
import type { EnvironmentOptOut } from '../../../shared/types/config';
import { reasonOf } from '../../../shared/paneError';

const ANSWER_TIMEOUT_MS = 10_000;
const END_OF_ANSWER = 'PANE_ENVIRONMENT_END';

/** What the login shell exports. Undefined until it has answered, null when it did not. */
let shellExports: Map<string, string> | null | undefined;
let answer: Promise<void> | undefined;

/** Any value but 0 and false counts, as the leaderboard and `runpane` read DO_NOT_TRACK. */
function isTurnedOn(value: string | undefined): boolean {
  return !['', '0', 'false'].includes((value ?? '').trim().toLowerCase());
}

/**
 * Whether Pane's environment says no to analytics: DO_NOT_TRACK or RUNPANE_TELEMETRY_DISABLED, or a Pane run
 * from source or with CI set. Every test launch is a new install to PostHog, so those never send, whatever else
 * is set. Only CI itself counts: a person can have JENKINS_URL set for a command-line tool.
 *
 * A Pane opened by its icon doesn't get what a shell file exports, so the shell its terminals use is
 * asked once, and nothing is sent until it has answered. A shell that never answers can't be read as a yes.
 */
export function environmentOptOut(): EnvironmentOptOut {
  if (process.env.RUNPANE_TELEMETRY_DISABLED || isTurnedOn(process.env.DO_NOT_TRACK)) return 'opted-out';
  if (isTurnedOn(process.env.CI) || isDevelopmentBuild()) return 'development';
  // Set to 0 or false for Pane itself, which outranks a shell file.
  if (process.env.DO_NOT_TRACK) return 'allowed';
  if (shellExports === undefined) return 'asking';
  return shellExports === null ? 'unanswered' : 'allowed';
}

/** Settles once environmentOptOut() no longer says 'asking'. Never rejects. The first call names the shell to ask. */
export function askEnvironmentOptOut(preferredShell?: string, timeoutMs = ANSWER_TIMEOUT_MS): Promise<void> {
  return environmentOptOut() === 'asking' ? askShell(preferredShell, timeoutMs) : Promise.resolve();
}

function askShell(preferredShell?: string, timeoutMs = ANSWER_TIMEOUT_MS): Promise<void> {
  answer ??= readShellExports(preferredShell, timeoutMs).then((exports) => {
    shellExports = exports;
    // Also for what Pane starts: a `runpane` run by an agent has Pane's environment, not the shell's. Each
    // keeps its own name, since a Pane that restarts itself inherits them and the leaderboard reads only one.
    if (isTurnedOn(exports?.get('DO_NOT_TRACK'))) process.env.DO_NOT_TRACK = exports?.get('DO_NOT_TRACK');
    if (exports?.get('RUNPANE_TELEMETRY_DISABLED')) process.env.RUNPANE_TELEMETRY_DISABLED = exports.get('RUNPANE_TELEMETRY_DISABLED');
  });
  return answer;
}

/** DO_NOT_TRACK alone, for the leaderboard: the person joins it by hand, so a silent shell doesn't stop it. */
export async function isDoNotTrackSet(): Promise<boolean> {
  // Asked even when RUNPANE_TELEMETRY_DISABLED has settled analytics: that one says nothing about the leaderboard.
  if (!process.env.DO_NOT_TRACK) await askShell();
  return isTurnedOn(process.env.DO_NOT_TRACK);
}

function shellQuestion(name: string): string[] {
  const environment = process.platform === 'win32' && name !== 'gitbash' ? `& '${windowsCommandShell()}' /d /c set` : '/usr/bin/env';
  const command = `${environment}; echo ${END_OF_ANSWER}`;
  if (name === 'powershell' || name === 'pwsh') return ['-NoLogo', '-Command', command];
  if (name === 'csh' || name === 'tcsh') return ['-ic', command];
  // A login bash skips .bashrc unless a profile loads it, and Pane's terminals read it.
  const bashrc = name === 'bash' || name === 'gitbash' ? '[ -r ~/.bashrc ] && . ~/.bashrc; ' : '';
  // Interactive too: zsh reads .zshrc, where most exports are, only then.
  return ['-l', '-i', '-c', bashrc + command];
}

/** The shell and whatever its startup files started. */
function stopShell(child: ChildProcess): void {
  try {
    if (!child.pid) return;
    // Git's bash.exe only starts the real one, so its children go too.
    if (process.platform === 'win32') execFile(windowsSystemProgram('taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    // It ended meanwhile.
  }
}

function readShellExports(preferredShell: string | undefined, timeoutMs: number): Promise<Map<string, string> | null> {
  return new Promise((resolve) => {
    const noAnswer = (reason: string) => {
      console.warn(`[Analytics] The login shell did not say whether DO_NOT_TRACK is set (${reason}), so Pane sends no analytics until it is restarted.`);
      resolve(null);
    };
    try {
      const shell = ShellDetector.getDefaultShell(preferredShell);
      // cmd.exe reads no startup file: what it would export, Pane already has.
      if (shell.name === 'cmd') return resolve(new Map());

      const child = spawn(shell.path, shellQuestion(shell.name), {
        cwd: os.homedir(),
        // Its own session on macOS and Linux: an interactive shell would take over the terminal Pane was started from.
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      const timer = setTimeout(() => {
        child.stdout.destroy();
        stopShell(child);
        noAnswer(`no answer in ${timeoutMs / 1000} seconds`);
      }, timeoutMs);
      let output = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        output += chunk;
        // Not the shell's exit: something a startup file left running can hold its output open.
        if (!new RegExp(`^${END_OF_ANSWER}`, 'm').test(output)) return;
        clearTimeout(timer);
        resolve(new Map([...output.matchAll(/^(DO_NOT_TRACK|RUNPANE_TELEMETRY_DISABLED)=(.*?)\r?$/gm)].map(([, name, value]) => [name, value])));
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        noAnswer(error.message);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (!output.includes(END_OF_ANSWER)) noAnswer(`it ended with code ${code}`);
      });
    } catch (error) {
      noAnswer(reasonOf(error));
    }
  });
}
