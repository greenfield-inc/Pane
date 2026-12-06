import { spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import { windowsShellCommand } from '../../utils/windowsProgram';

/** What device_run reports about a command. */
export interface DeviceJobResult {
  jobId: string;
  owner: string;
  state: 'running' | 'exited';
  exitCode?: number;
  /** The last lines of combined output, starting with TAIL_CUT when earlier output was left out. */
  logTail: string;
}

const TAIL_BYTES = 16 * 1024;
const TAIL_CUT = '[earlier output cut]\n';
/** How long a job waits for its output after the shell exits (as workspaceMachine's execOnMachine does). */
const OUTPUT_DRAIN_MS = 500;

interface Job {
  id: string;
  owner: string;
  child: ChildProcess;
  tail: string;
  cut: boolean;
  exitCode?: number;
  exited: Promise<void>;
}

/**
 * Commands device_run starts (a build, Metro). Each belongs to one owner (a Pane, or a linked
 * computer's Pane), keeps a log tail and its exit code, and stops with its owner.
 */
export class DeviceJobs {
  private readonly jobs = new Map<string, Job>();

  /** `verbatim`: pass args to the shell unquoted (cmd.exe's `/s /c "<command>"`, which Node would escape). */
  constructor(private readonly options: { shell: () => { executable: string; args: (command: string) => string[]; verbatim?: boolean } }) {}

  /** Starts `command` in `cwd` and waits up to `waitMs` for it to exit. */
  async start(owner: string, command: string, cwd: string, waitMs: number, env: NodeJS.ProcessEnv = {}): Promise<DeviceJobResult> {
    const shell = this.options.shell();
    // On Windows the line's programs come from the PATH it will run with (the one in `env`), not the worktree it runs in.
    const line = process.platform === 'win32'
      ? windowsShellCommand(command, { cwd, env: { ...process.env, ...env }, localPrograms: true })
      : { command, env: { ...process.env, ...env } };
    const child = spawn(shell.executable, shell.args(line.command), {
      cwd,
      env: line.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
      windowsVerbatimArguments: shell.verbatim === true,
    });
    const job: Job = { id: randomUUID(), owner, child, tail: '', cut: false, exited: Promise.resolve() };
    const append = (chunk: Buffer) => {
      const tail = job.tail + chunk.toString('utf8');
      if (tail.length > TAIL_BYTES) job.cut = true;
      job.tail = tail.slice(-TAIL_BYTES);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    job.exited = new Promise<void>((resolve) => {
      child.once('error', (error) => { append(Buffer.from(`\n${error.message}\n`)); job.exitCode = 127; resolve(); });
      // 'exit' can fire before the last output is read, and a background process (`server &`) can hold
      // the pipes open long after it: answer at 'close', or OUTPUT_DRAIN_MS after 'exit' at the latest.
      child.once('exit', (code, signal) => {
        const finish = () => { job.exitCode ??= code ?? (signal ? 128 : 1); resolve(); };
        const drain = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish();
        }, OUTPUT_DRAIN_MS);
        child.once('close', () => { clearTimeout(drain); finish(); });
      });
    });
    this.jobs.set(job.id, job);
    return this.wait(owner, job.id, waitMs);
  }

  /** The job's state after waiting up to `waitMs` for it to exit. */
  async wait(owner: string, jobId: string, waitMs: number): Promise<DeviceJobResult> {
    const job = this.jobs.get(jobId);
    if (!job || job.owner !== owner) throw new Error(`No device job ${jobId} for this Pane`);
    if (waitMs > 0) await Promise.race([job.exited, new Promise((resolve) => setTimeout(resolve, waitMs).unref())]);
    return this.describe(job);
  }

  /** Stops every job `owner` started. */
  async stopAll(owner: string): Promise<number> {
    const mine = [...this.jobs.values()].filter(job => job.owner === owner);
    await Promise.all(mine.map(job => this.stop(job)));
    return mine.length;
  }

  running(owner?: string): DeviceJobResult[] {
    return [...this.jobs.values()].filter(job => job.exitCode === undefined && (owner === undefined || job.owner === owner)).map(job => this.describe(job));
  }

  private describe(job: Job): DeviceJobResult {
    const result: DeviceJobResult = { jobId: job.id, owner: job.owner, state: job.exitCode === undefined ? 'running' : 'exited', logTail: job.cut ? TAIL_CUT + job.tail.slice(job.tail.indexOf('\n') + 1) : job.tail };
    if (job.exitCode !== undefined) result.exitCode = job.exitCode;
    return result;
  }

  private async stop(job: Job): Promise<void> {
    this.jobs.delete(job.id);
    if (job.exitCode !== undefined || job.child.pid === undefined) return;
    try {
      // The job's whole process group: Metro and build tools start children of their own.
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(job.child.pid), '/t', '/f'], { windowsHide: true });
      else process.kill(-job.child.pid, 'SIGTERM');
    } catch {
      job.child.kill('SIGTERM');
    }
    await Promise.race([job.exited, new Promise((resolve) => setTimeout(resolve, 5_000).unref())]);
    if (job.exitCode === undefined && process.platform !== 'win32') {
      try { process.kill(-job.child.pid, 'SIGKILL'); } catch { /* gone */ }
    }
  }
}
