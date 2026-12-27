import { exec, execFile, ExecOptions, ExecFileOptions } from 'child_process';
import { promisify } from 'util';
import { PaneError } from '../../../shared/paneError';
import { shellPathWhenReady } from './shellPath';
import { WSLContext, buildWSLENV, escapeForBash, getWSLExecArgs } from './wslUtils';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { windowsProgramToStart, windowsShellCommand, windowsSystemProgram } from './windowsProgram';
import { createWindowsJob } from './windowsJobObject';

const nodeExecAsync = promisify(exec);
/**
 * Default output a command may print before Node stops it. Large enough that a real command's
 * output fits (a verbose build, git status on a huge worktree); past it the command fails loudly.
 */
export const COMMAND_OUTPUT_LIMIT = 256 * 1024 * 1024;
const nodeExecFileAsync = promisify(execFile);

type FileExecutor = (file: string, args: readonly string[], options: ExecFileOptions) => Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;

/**
 * `execFile` whose timeout stops the whole process tree. Node's own timeout
 * stops only the direct child, and on Windows that is often a launcher (Git for
 * Windows' cmd\git.exe runs the real git as its child): the real program kept
 * running in its folder, which Windows then could not delete (EBUSY).
 */
const execFileStoppingTree: FileExecutor = (file, args, options) => {
  if (process.platform !== 'win32') return nodeExecFileAsync(file, args, options);
  const { timeout, ...rest } = options;
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const job = createWindowsJob();
    const complete = (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) => {
      clearTimeout(timer);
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

/**
 * On native Windows every program is started by a full path found on the PATH, never by a name
 * Windows would first look for in the working folder (a repository). See `windowsProgram.ts`.
 */
function startsWindowsPrograms(): boolean {
  return process.platform === 'win32';
}

/** `wsl.exe` by full path: its child has no working folder of its own, so it would be looked up in Pane's. */
function wslProgram(file: string): string {
  return startsWindowsPrograms() ? windowsSystemProgram(file) : file;
}

function decodeStringCwd(cwd: string | URL): string | undefined {
  try {
    return decodeBoundary(cwd, boundary.string);
  } catch {
    return undefined;
  }
}

/**
 * `env` with WSLENV naming every variable that differs from Pane's own environment, so
 * WSL copies them into the Linux shell. Values stay in the environment, never in the
 * `wsl.exe` command line, which the process list and Pane's log show.
 */
function withWSLENV(env: NodeJS.ProcessEnv, mergedEnv?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const extra = getExtraEnvVars(mergedEnv);
  return extra ? { ...env, WSLENV: buildWSLENV(Object.keys(extra), env) } : env;
}

/**
 * Compute env vars that differ from the current process.env.
 * These need to be forwarded explicitly into WSL bash sessions
 * since wsl.exe does not automatically pass Windows env vars through.
 */
function getExtraEnvVars(mergedEnv?: Record<string, string | undefined>): Record<string, string> | undefined {
  if (!mergedEnv) return undefined;
  const extra: Record<string, string> = {};
  for (const [key, value] of Object.entries(mergedEnv)) {
    if (key === 'PATH' || value === undefined) continue;
    if (process.env[key] !== value) {
      extra[key] = value;
    }
  }
  return Object.keys(extra).length > 0 ? extra : undefined;
}

interface ExtendedExecAsyncOptions extends ExecOptions {
  timeout?: number;
  silent?: boolean;
  /**
   * The command line was written by the person or the project (a build script), not by Pane.
   * On Windows a program the PATH does not have may then be a script in the working folder.
   */
  localPrograms?: boolean;
}

export interface ExecFileAsyncOptions extends ExecFileOptions {
  okExitCodes?: number[];
  silent?: boolean;
}

export interface ExecFileResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface ExecFileFailure extends Error {
  code?: number | string;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
}

export class CommandExecutor {
  constructor(private readonly fileExecutor: FileExecutor = execFileStoppingTree) {}

  async execAsync(command: string, options?: ExtendedExecAsyncOptions, wslContext?: WSLContext | null): Promise<{ stdout: string; stderr: string }> {
    const cwd = options?.cwd || process.cwd();
    const shellPath = await shellPathWhenReady();
    const silentMode = options?.silent === true;

    if (wslContext) {
      // Invoke wsl.exe directly via execFile — bypasses cmd.exe entirely
      const { cwd: _cwd, silent: _silent, localPrograms: _localPrograms, ...cleanOptions } = options || {};
      const wslCwd = decodeStringCwd(cwd);
      const { file, args } = getWSLExecArgs(command, wslContext.distribution, wslCwd);

      if (!silentMode) {
        console.log(`[CommandExecutor] Executing async (WSL): ${file} ${args.join(' ')} in ${cwd}`);
      }
      const timeout = cleanOptions?.timeout ?? 60_000;
      const maxBuffer = cleanOptions?.maxBuffer || COMMAND_OUTPUT_LIMIT;
      const wslOptions: ExecFileOptions = {
        ...cleanOptions,
        timeout,
        maxBuffer,
        env: withWSLENV({ ...process.env, ...cleanOptions?.env, PATH: shellPath }, cleanOptions?.env),
      };

      try {
        const result = await execFileStoppingTree(wslProgram(file), args, wslOptions);

        if (result.stdout && !silentMode) {
          const stdout = String(result.stdout);
          const lines = stdout.split('\n');
          const preview = lines[0].substring(0, 100) +
                          (lines.length > 1 ? ` ... (${lines.length} lines)` : '');
          console.log(`[CommandExecutor] Async Success: ${preview}`);
        }

        return { stdout: String(result.stdout), stderr: String(result.stderr) };
      } catch (error: unknown) {
        if (!silentMode) {
          console.error(`[CommandExecutor] Async Failed (WSL): ${command}`);
          console.error(`[CommandExecutor] Async Error: ${error instanceof Error ? error.message : String(error)}`);
        }
        throw error;
      }
    }

    if (!silentMode) {
      console.log(`[CommandExecutor] Executing async: ${command} in ${cwd}`);
    }

    const timeout = options?.timeout ?? 60_000;
    const maxBuffer = options?.maxBuffer || COMMAND_OUTPUT_LIMIT;
    const { silent: _silent, localPrograms, ...cleanOptions } = options || {};

    let commandLine = command;
    let enhancedOptions: ExecOptions = {
      ...cleanOptions,
      timeout,
      maxBuffer,
      env: {
        ...process.env,
        ...cleanOptions?.env,
        PATH: shellPath
      }
    };
    if (startsWindowsPrograms()) {
      const safe = windowsShellCommand(command, {
        cwd: decodeStringCwd(cwd) ?? process.cwd(),
        path: shellPath,
        env: enhancedOptions.env ?? process.env,
        shell: cleanOptions.shell,
        localPrograms,
      });
      commandLine = safe.command;
      enhancedOptions = { ...enhancedOptions, shell: safe.shell, env: safe.env };
    }

    try {
      const result = startsWindowsPrograms()
        ? await execFileStoppingTree(commandLine, [], enhancedOptions)
        : await nodeExecAsync(commandLine, enhancedOptions);

      if (result.stdout && !silentMode) {
        const stdout = String(result.stdout);
        const lines = stdout.split('\n');
        const preview = lines[0].substring(0, 100) +
                        (lines.length > 1 ? ` ... (${lines.length} lines)` : '');
        console.log(`[CommandExecutor] Async Success: ${preview}`);
      }

      return { stdout: String(result.stdout), stderr: String(result.stderr) };
    } catch (error: unknown) {
      if (!silentMode) {
        console.error(`[CommandExecutor] Async Failed: ${command}`);
        console.error(`[CommandExecutor] Async Error: ${error instanceof Error ? error.message : String(error)}`);
      }
      throw error;
    }
  }

  async execFileAsync(
    file: string,
    args: readonly string[],
    options?: ExecFileAsyncOptions,
    wslContext?: WSLContext | null,
  ): Promise<ExecFileResult> {
    const cwd = options?.cwd || process.cwd();
    const shellPath = await shellPathWhenReady();
    const silentMode = options?.silent === true;
    const { okExitCodes = [], silent: _silent, ...cleanOptions } = options || {};
    void _silent;
    let executable = file;
    let executableArgs = [...args];
    let executionOptions: ExecFileOptions = {
      ...cleanOptions,
      cwd,
      timeout: cleanOptions.timeout || 60_000,
      maxBuffer: cleanOptions.maxBuffer || COMMAND_OUTPUT_LIMIT,
      env: { ...process.env, ...cleanOptions.env, PATH: shellPath },
    };

    if (wslContext) {
      const wslCwd = decodeStringCwd(cwd);
      const command = [file, ...args].map(escapeForBash).join(' ');
      const wrapped = getWSLExecArgs(command, wslContext.distribution, wslCwd);
      executable = wslProgram(wrapped.file);
      executableArgs = wrapped.args;
      executionOptions = { ...executionOptions, cwd: undefined, env: withWSLENV(executionOptions.env ?? process.env, cleanOptions.env) };
    }

    if (!silentMode) console.log(`[CommandExecutor] Executing file: ${executable} ${executableArgs.join(' ')} in ${cwd}`);
    try {
      if (!wslContext && startsWindowsPrograms()) {
        // Throws the ENOENT Node would give, for a program the PATH does not have.
        executable = windowsProgramToStart(file, { cwd: decodeStringCwd(cwd) ?? process.cwd(), path: shellPath });
      }
      const result = await this.fileExecutor(executable, executableArgs, executionOptions);
      return { stdout: String(result.stdout), stderr: String(result.stderr), exitCode: 0 };
    } catch (cause: unknown) {
      // SAFETY: Node's execFile rejection contract supplies Error plus code/stdout/stderr.
      const error = cause as ExecFileFailure;
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
      let numericCode: number | null = null;
      try { numericCode = decodeBoundary(error.code, boundary.number); } catch { numericCode = null; }
      if (numericCode !== null && okExitCodes.includes(numericCode)) {
        return { stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? ''), exitCode: numericCode };
      }
      if (!silentMode) console.error(`[CommandExecutor] File execution failed: ${error.message}`);
      throw error;
    }
  }
}

// Export a singleton instance
export const commandExecutor = new CommandExecutor();
