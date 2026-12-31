import { execFile, type ExecFileOptions } from 'child_process';
import { existsSync } from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { parentPort, SHARE_ENV, Worker, workerData, type MessagePort } from 'worker_threads';
import { PaneError, reasonOf } from '../../../shared/paneError';
import { createWindowsJob } from './windowsJobObject';
import { windowsSystemProgram } from './windowsProgram';

/**
 * Starts commands from a thread of their own on Windows, where starting a program holds the
 * calling thread for several milliseconds. This file is both ends: the thread, and what sends to it.
 */

interface CommandOutput {
  stdout: string | Buffer;
  stderr: string | Buffer;
}

export type FileExecutor = (file: string, args: readonly string[], options: ExecFileOptions) => Promise<CommandOutput>;

interface CommandRequest {
  type: 'run';
  id: number;
  file: string;
  args: readonly string[];
  options: ExecFileOptions;
}

type CommandReply =
  /** The thread is serving. Without it, no command it was sent has started. */
  | { type: 'ready' }
  /** Part of a long output, ahead of the result. The next follows once this one is taken. */
  | { type: 'piece'; id: number; name: keyof CommandOutput; text: string }
  | { type: 'done'; id: number; output: CommandOutput }
  /**
   * `fields` holds what a copied Error loses: code, killed, stdout and so on. `stderrAt` is set when
   * stderr was cut from the end of the error's message, and from this place in its stack.
   */
  | { type: 'failed'; id: number; error: Error; fields: Partial<CommandOutput & PaneError>; stderrAt?: number };

const COMMAND_THREAD = 'pane-commands';
/** Receiving tens of MB at once would hold the main thread longer than reading them there did. */
const PIECE_LENGTH = 4 * 1024 * 1024;
const nodeExecFileAsync = promisify(execFile);
const openJobs = new Set<NonNullable<ReturnType<typeof createWindowsJob>>>();

/**
 * `execFile` whose timeout stops the whole process tree. Node's own timeout
 * stops only the direct child, and on Windows that is often a launcher (Git for
 * Windows' cmd\git.exe runs the real git as its child): the real program kept
 * running in its folder, which Windows then could not delete (EBUSY).
 */
const runStoppingTree: FileExecutor = (file, args, options) => {
  const { timeout, ...rest } = options;
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const job = createWindowsJob();
    if (job) openJobs.add(job);
    const complete = (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) => {
      clearTimeout(timer);
      if (job) openJobs.delete(job);
      if (!error && !timedOut) {
        job?.release();
        resolve({ stdout, stderr });
        return;
      }
      job?.close();
      // Match Node's timeout failure, which callers read as `killed`.
      const failure = error ?? new PaneError('COMMAND_TIMEOUT', 'The command timed out.', 'Retry with a longer timeout.');
      reject(Object.assign(failure, { stdout, stderr }, timedOut ? { killed: true, signal: 'SIGTERM' } : {}));
    };
    let child;
    try {
      child = execFile(file, args, rest, complete);
    } catch (error) {
      if (job) openJobs.delete(job);
      job?.close();
      throw error;
    }
    const assigned = job?.assign(child.pid);
    if (!assigned) job?.close();
    // A failed command's descendants can hold the callback's pipes open.
    child.once('exit', code => { if (code !== 0) job?.close(); });
    if (!timeout) return;
    timer = setTimeout(() => {
      timedOut = true;
      if (assigned) {
        job?.close();
        return;
      }
      if (child.pid === undefined) {
        child.kill();
        return;
      }
      execFile(windowsSystemProgram('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => child.kill());
    }, timeout);
  });
};

/** Node repeats a failed command's stderr in the message and the stack. Copying it once is enough. */
function cutStderr(error: Error, stderr: string): number | undefined {
  const { message, stack = '' } = error;
  const messageAt = stack.indexOf(message);
  if (!stderr || !message.endsWith(stderr) || messageAt < 0) return undefined;
  const end = messageAt + message.length;
  const stderrAt = end - stderr.length;
  error.message = message.slice(0, -stderr.length);
  error.stack = stack.slice(0, stderrAt) + stack.slice(end);
  return stderrAt;
}

function serveCommands(port: MessagePort): void {
  const post = (reply: CommandReply) => port.postMessage(reply);
  // Pane outlives this thread, and with it the jobs: commands reported as stopped must stop.
  process.once('exit', () => { for (const job of openJobs) job.close(); });
  // Whatever cannot be received or sent ends the thread, which settles every command it runs.
  const fail = (error: Error) => { setImmediate(() => { throw error; }); };
  port.on('messageerror', fail);

  const taken = new Map<number, () => void>();
  const sendLongOutput = async (id: number, output: Partial<CommandOutput>) => {
    for (const name of ['stdout', 'stderr'] as const) {
      const text = output[name];
      if (text === undefined || text instanceof Buffer || text.length <= PIECE_LENGTH) continue;
      for (let at = 0; at < text.length; at += PIECE_LENGTH) {
        const next = new Promise<void>(resolve => { taken.set(id, resolve); });
        post({ type: 'piece', id, name, text: String(text.slice(at, at + PIECE_LENGTH)) });
        await next;
      }
      taken.delete(id);
      output[name] = '';
    }
  };

  port.on('message', (request: CommandRequest | { type: 'taken'; id: number }) => {
    const { id } = request;
    if (request.type === 'taken') {
      taken.get(id)?.();
      return;
    }
    runStoppingTree(request.file, request.args, request.options).then(
      async output => {
        await sendLongOutput(id, output);
        post({ type: 'done', id, output });
      },
      async (error: Error) => {
        const fields: Partial<CommandOutput & PaneError> = { ...error };
        const stderrAt = cutStderr(error, String(fields.stderr ?? ''));
        await sendLongOutput(id, fields);
        post({ type: 'failed', id, error, fields, stderrAt });
      },
    ).catch(fail);
  });
  post({ type: 'ready' });
}

type Pieces = Record<keyof CommandOutput, string[]>;

/** Joins what came in pieces. A Buffer arrives as a plain Uint8Array. */
function restoreOutput<T extends Partial<CommandOutput>>(output: T, pieces: Pieces): T {
  for (const name of ['stdout', 'stderr'] as const) {
    const value: string | Uint8Array | undefined = output[name];
    if (pieces[name].length > 0) output[name] = pieces[name].join('');
    else if (value instanceof Uint8Array) output[name] = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return output;
}

function startCommandThread(): Worker | undefined {
  const file = path.join(__dirname, 'commandThread.js');
  // Absent when the sources run without a build, as in unit tests.
  return existsSync(file) ? new Worker(file, { name: COMMAND_THREAD, workerData: COMMAND_THREAD, env: SHARE_ENV }) : undefined;
}

/**
 * Runs commands on one thread, started with the first command and replaced after it ends. A command
 * runs on the calling thread instead only when it certainly never started on the other.
 */
export function createCommandThread(startWorker: () => Worker | undefined = startCommandThread): FileExecutor {
  type Waiting = { resolve(output: CommandOutput): void; reject(error: Error): void; runHere(): void; pieces: Pieces };
  let send: ((request: Pick<CommandRequest, 'file' | 'args' | 'options'>, command: Waiting) => void) | undefined;
  let unavailable = false;

  const open = (): typeof send => {
    const worker = startWorker();
    if (!worker) return undefined;
    const waiting = new Map<number, Waiting>();
    let nextId = 1;
    let ready = false;
    let reason = 'it exited';
    worker.on('message', (reply: CommandReply) => {
      if (reply.type === 'ready') {
        ready = true;
        return;
      }
      const command = waiting.get(reply.id);
      if (!command) return;
      if (reply.type === 'piece') {
        command.pieces[reply.name].push(reply.text);
        worker.postMessage({ type: 'taken', id: reply.id });
        return;
      }
      waiting.delete(reply.id);
      if (waiting.size === 0) worker.unref();
      if (reply.type === 'done') command.resolve(restoreOutput(reply.output, command.pieces));
      else {
        const { error, stderrAt } = reply;
        const fields = restoreOutput(reply.fields, command.pieces);
        if (stderrAt !== undefined) {
          const { stack = '' } = error;
          const stderr = String(fields.stderr);
          error.message += stderr;
          error.stack = stack.slice(0, stderrAt) + stderr + stack.slice(stderrAt);
        }
        const failure = fields.name === 'PaneError' ? new PaneError(fields.code ?? '', error.message, fields.next) : error;
        failure.stack = error.stack;
        command.reject(Object.assign(failure, fields));
      }
    });
    // Which command it was for is unknown. This is not a request: the thread throws, and stops its commands.
    worker.on('messageerror', () => worker.postMessage(null));
    worker.on('error', error => { reason = reasonOf(error); });
    // Node delivers every message the thread sent before this event.
    worker.on('exit', () => {
      send = undefined;
      unavailable = !ready;
      console.error(`[CommandThread] The thread that runs commands ${ready ? 'ended' : 'did not start'}: ${reason}`);
      for (const command of waiting.values()) {
        if (!ready) command.runHere();
        else {
          command.reject(new PaneError('COMMAND_THREAD_ENDED',
            `The command was interrupted because the thread that runs commands ended: ${reason}. It may have made changes.`,
            'Check whether it took effect before running it again.'));
        }
      }
      waiting.clear();
    });
    // Listening keeps the process alive. Only a command that was sent should.
    worker.unref();
    return (request, command) => {
      const id = nextId++;
      worker.postMessage({ type: 'run', id, ...request });
      waiting.set(id, command);
      worker.ref();
    };
  };

  return (file, args, options) => {
    // A signal is copied without an error, as an object that never aborts.
    if (unavailable || options.signal) return runStoppingTree(file, args, options);
    return new Promise((resolve, reject) => {
      const runHere = () => { runStoppingTree(file, args, options).then(resolve, reject); };
      try {
        send ??= open();
        if (send) send({ file, args, options }, { resolve, reject, runHere, pieces: { stdout: [], stderr: [] } });
        else runHere();
      } catch {
        // The thread could not be created, or the options could not be copied to it.
        runHere();
      }
    });
  };
}

const runOnThread = createCommandThread();

export const execFileStoppingTree: FileExecutor = (file, args, options) =>
  process.platform === 'win32' ? runOnThread(file, args, options) : nodeExecFileAsync(file, args, options);

// Only the thread started above serves; any other worker that loads this file does not.
if (parentPort && workerData === COMMAND_THREAD) serveCommands(parentPort);
