import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { promisify } from 'util';
import { isShellProcessName } from '../services/agents/agentIdentity';

const execFileAsync = promisify(execFile);
const PS_TIMEOUT_MS = 2000;

/**
 * Executable path of the foreground process-group leader on the terminal
 * whose session leader is `shellPid`. POSIX only; undefined when unknown.
 * node-pty reports only the process name, which is not enough for binaries
 * named by version (Claude Code's native installer).
 */
export async function readForegroundExecutablePath(shellPid: number): Promise<string | undefined> {
  const foregroundPid = await readForegroundProcessGroup(shellPid);
  if (foregroundPid === undefined) return undefined;

  if (process.platform === 'linux') {
    return fs.readlink(`/proc/${foregroundPid}/exe`).catch(() => undefined);
  }
  const { stdout } = await execFileAsync('ps', ['-o', 'comm=', '-p', String(foregroundPid)], {
    encoding: 'utf8',
    timeout: PS_TIMEOUT_MS,
  });
  return stdout.trim() || undefined;
}

/**
 * The foreground process group of the terminal whose session leader is
 * `shellPid`: the shell's own pid while it sits at its prompt, a command's
 * group while one runs. POSIX only; undefined when unknown.
 */
export async function readForegroundProcessGroup(shellPid: number): Promise<number | undefined> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return undefined;
  const { stdout } = await execFileAsync('ps', ['-o', 'tpgid=', '-p', String(shellPid)], {
    encoding: 'utf8',
    timeout: PS_TIMEOUT_MS,
  });
  const group = Number.parseInt(stdout.trim(), 10);
  return Number.isInteger(group) && group > 0 ? group : undefined;
}

/** The terminal's foreground process group: its id, and each member's executable (a path on macOS, a name on Linux). */
export interface ForegroundGroup {
  pgid: number;
  members: string[];
}

/**
 * Every process in the foreground process group of the terminal whose session
 * leader is `shellPid`. A wrapper (`node telemetry.mjs`) and the agent it
 * started share one group; an interactive shell puts each job in a group of
 * its own. POSIX only; undefined when unknown.
 */
export async function readForegroundGroupMembers(shellPid: number): Promise<ForegroundGroup | undefined> {
  const pgid = await readForegroundProcessGroup(shellPid);
  if (pgid === undefined) return undefined;
  const { stdout } = await execFileAsync('ps', ['-A', '-o', 'pgid=,comm='], { encoding: 'utf8', timeout: PS_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 });
  const members: string[] = [];
  for (const line of stdout.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(.+?)\s*$/u);
    if (match && Number(match[1]) === pgid) members.push(match[2]);
  }
  return { pgid, members };
}

/**
 * Whether a runpane process was typed at the prompt of the terminal whose shell is `shellPid`: only shells
 * (a script, runpane's own launcher) and a runpane that handed over to a newer one stand between them. An
 * agent's command has the agent there. False when unsure, so an agent never passes for the person.
 */
export async function typedAtPrompt(runpanePid: number, shellPid: number): Promise<boolean> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return false;
  try {
    const { stdout } = await execFileAsync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: PS_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
    return onlyShellsBetween(stdout, runpanePid, shellPid);
  } catch {
    return false;
  }
}

const RUNPANE_COMMAND = /^\S*node \S*\/runpane(?:\.cjs)?(?: |$)/u;

export function onlyShellsBetween(psOutput: string, pid: number, shellPid: number): boolean {
  const rows = new Map(Array.from(psOutput.matchAll(/^\s*(\d+)\s+(\d+)\s+(.+)$/gmu), ([, id, parent, command]) => [Number(id), { parent: Number(parent), command }]));
  let current = pid;
  while (current !== shellPid) {
    const parent = rows.get(current)?.parent;
    const command = parent === undefined ? undefined : rows.get(parent)?.command;
    if (parent === undefined || command === undefined || !(isShellProcessName(command.split(' ')[0]) || RUNPANE_COMMAND.test(command))) return false;
    current = parent;
  }
  return pid !== shellPid;
}

/** Every shell with a job in the background or stopped, by pid. POSIX only. */
export async function readShellsWithJobs(): Promise<Set<number>> {
  const { stdout } = await execFileAsync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,tty='], { encoding: 'utf8', timeout: PS_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 });
  return shellsWithJobs(stdout);
}

/**
 * A shell's job is its own child, leads a process group and shares the shell's terminal. The helpers
 * prompts keep running are not: gitstatusd and powerlevel10k's worker are detached from the shell, and
 * zsh-async's has a terminal of its own.
 */
export function shellsWithJobs(psOutput: string): Set<number> {
  const rows = psOutput.split('\n').map(line => line.trim().split(/\s+/u)).filter(row => row.length === 4);
  const terminals = new Map(rows.map(([pid, , , tty]) => [pid, tty]));
  return new Set(rows.filter(([pid, parent, group, tty]) => pid === group && terminals.get(parent) === tty).map(([, parent]) => Number(parent)));
}

/** One snapshot so a job moving between foreground and background can't fall between two reads. */
export async function readTerminalProcesses(shellPid: number) {
  const { stdout } = await execFileAsync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,tpgid=,tty=,comm='], {
    encoding: 'utf8', timeout: PS_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024,
  });
  return terminalProcesses(stdout, shellPid);
}

export function terminalProcesses(psOutput: string, shellPid: number) {
  const rows = psOutput.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)(?:\s+(.+?))?\s*$/u.exec(line);
    if (!match) return [];
    const [, pid, parent, group, foreground, tty, name = ''] = match;
    return [{ pid: Number(pid), parent: Number(parent), group: Number(group), foreground: Number(foreground), tty, name }];
  });
  const shell = rows.find(row => row.pid === shellPid);
  if (!shell || shell.foreground <= 0 || shell.tty.startsWith('?')) return undefined;
  // Teardown also reaches orphans on this tty and children that left the tty.
  // Exempt the prompt workers described in shellsWithJobs, including a detached
  // powerlevel10k zsh whose process group leader has exited.
  const jobs = rows.filter(row => {
    if (row.pid === shellPid || (row.tty !== shell.tty && row.parent !== shellPid)) return false;
    if (row.group === shell.foreground && shell.foreground !== shellPid) return true;
    if (/(?:^|\/)gitstatusd(?:$|-)/u.test(row.name) && row.parent !== shellPid) return false;
    if (/(?:^|\/)-?zsh$/u.test(row.name)) {
      if (row.tty !== shell.tty && !row.tty.startsWith('?')) return false;
      if (row.parent === 1 && !rows.some(other => other.pid === row.group)) return false;
    }
    return true;
  });
  return { shell: shell.name, foreground: shell.foreground, jobs: jobs.map(row => row.name) };
}
