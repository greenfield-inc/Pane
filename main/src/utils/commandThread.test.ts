import { spawn } from 'child_process';
import { once } from 'events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { serialize } from 'v8';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Worker } from 'worker_threads';
import { PaneError } from '../../../shared/paneError';
import { buildCommandThread, builtCommandThread } from '../test/builtCommandThread';
import { createCommandThread, execFileStoppingTree, type FileExecutor } from './commandThread';
import { isProcessAlive, waitForProcessesToExit } from './processTree';

it.skipIf(process.platform === 'win32')('starts commands on the calling thread on other systems', async () => {
  await expect(execFileStoppingTree(process.execPath, ['-p', '1 + 1'], {})).resolves.toMatchObject({ stdout: '2\n' });
});

describe.runIf(process.platform === 'win32')('the command thread', () => {
  const node = process.execPath;
  const onMain = createCommandThread(() => undefined);
  let thread: ReturnType<typeof builtCommandThread>;
  let folder: string;
  beforeAll(() => {
    thread = builtCommandThread();
    folder = mkdtempSync(join(tmpdir(), 'pane-command-thread-'));
  });
  afterEach(() => { vi.restoreAllMocks(); });
  afterAll(async () => {
    await thread.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  /** Everything a caller can see of a result. A stack names the place it was made, which differs. */
  async function outcome(execute: FileExecutor, ...command: Parameters<FileExecutor>) {
    try {
      return { output: await execute(...command) };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { error, type: Object.getPrototypeOf(error), message: error.message, fields: { ...error } };
    }
  }

  const script = (code: string) => ['-e', code];
  it.each<[string, Parameters<FileExecutor>, object]>([
    ['output on both streams', [node, script('console.log("out"); console.error("err")'), {}], { output: { stdout: 'out\n', stderr: 'err\n' } }],
    ['text outside ASCII', [node, script('process.stdout.write("h\u00e9 \u65e5\u672c \ud83d\ude80")'), {}], { output: { stdout: 'h\u00e9 \u65e5\u672c \ud83d\ude80' } }],
    ['long output, cut inside a character', [node, script(`process.stdout.write('x' + '\u{1F680}'.repeat(5_000_000)); console.error('e'.repeat(5_000_000)); process.exitCode = 3`), { maxBuffer: 64_000_000 }],
      { fields: { code: 3, stdout: `x${'\u{1F680}'.repeat(5_000_000)}`, stderr: `${'e'.repeat(5_000_000)}\n` } }],
    ['bytes', [node, script('process.stdout.write(Buffer.from([0, 255, 128]))'), { encoding: 'buffer' }], { output: { stdout: Buffer.from([0, 255, 128]) } }],
    ['an exit code', [node, script('console.log("out"); console.error("err"); process.exitCode = 3'), {}],
      { fields: { code: 3, killed: false, signal: null, stdout: 'out\n', stderr: 'err\n' } }],
    ['bytes with an exit code', [node, script('process.stdout.write(Buffer.from([255])); process.exitCode = 3'), { encoding: 'buffer' }],
      { fields: { code: 3, stdout: Buffer.from([255]) } }],
    ['a missing program', ['C:\\pane-missing\\nothing.exe', ['a'], {}], { fields: { code: 'ENOENT', syscall: 'spawn C:\\pane-missing\\nothing.exe', spawnargs: ['a'] } }],
    ['an argument Node refuses', [node, ['a\0b'], {}], { type: TypeError.prototype, fields: { code: 'ERR_INVALID_ARG_VALUE' } }],
    ['too much output', [node, script('process.stdout.write("x".repeat(5000))'), { maxBuffer: 1000 }],
      { type: RangeError.prototype, message: 'stdout maxBuffer length exceeded', fields: { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout: 'x'.repeat(1000) } }],
    ['a timeout', [node, script('console.log("out"); setTimeout(() => {}, 60000)'), { timeout: 1500 }], { type: PaneError.prototype, message: 'The command timed out.', fields: { code: 'COMMAND_TIMEOUT', next: 'Retry with a longer timeout.', killed: true, signal: 'SIGTERM', stdout: 'out\n' } }],
  ])('gives what a command started on the main thread gives: %s', async (_name, command, expected) => {
    const [here, there] = await Promise.all([outcome(onMain, ...command), outcome(thread.execute, ...command)]);

    expect(there).toMatchObject(expected);
    expect(there).toStrictEqual(here);
  }, 20_000);

  it('sends a failed command\'s long output once, and gives the error Node gives', async () => {
    const long = 'e'.repeat(6_000_000);
    const code = `console.error('e'.repeat(6_000_000)); process.exitCode = 3`;
    const own = builtCommandThread();
    await own.execute(node, ['-p', '1'], {});
    let received = 0;
    own.workers[0].prependListener('message', message => { received += serialize(message).length; });

    const { error } = await outcome(own.execute, node, script(code), { maxBuffer: 64_000_000 });
    await own.stop();

    const message = `Command failed: ${node} -e ${code}\n<output>\n`;
    expect(error?.message.replace(long, '<output>')).toBe(message);
    expect(error?.stack?.replace(long, '<output>').slice(0, message.length + 15)).toBe(`Error: ${message}\n    at `);
    expect(received).toBeGreaterThan(6_000_000);
    expect(received).toBeLessThan(7_000_000);
  }, 20_000);

  it('gives each of many commands its own result', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => thread.execute(node, ['-p', `${index} * 2`], {})));

    expect(results.map(result => Number(result.stdout))).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38]);
  }, 30_000);

  it.each<[string, (worker: Worker) => void]>([
    ['fails', worker => worker.postMessage(null)],
    ['sends a result that cannot be read', worker => { worker.emit('messageerror', new Error('unreadable')); }],
  ])('stops and reports the running commands when the thread %s, runs none again, and starts a new thread', async (name, end) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const own = builtCommandThread();
    const started = join(folder, name);
    const run = (name: string) => own.execute(node, script(`require('fs').appendFileSync(process.argv[1], process.pid + '\\n'); setTimeout(() => {}, 60000)`).concat(started + name), {});
    const running = Promise.allSettled([run('1'), run('2')]);
    const starts = (name: string) => readFileSync(started + name, 'utf8').trim().split('\n').map(Number);
    await vi.waitFor(() => { starts('1'); starts('2'); }, 10_000);

    end(own.workers[0]);

    const interrupted = { status: 'rejected', reason: expect.objectContaining({ code: 'COMMAND_THREAD_ENDED' }) };
    expect(await running).toEqual([interrupted, interrupted]);
    await expect(own.execute(node, ['-p', '"next"'], {})).resolves.toMatchObject({ stdout: 'next\n' });
    expect(own.workers).toHaveLength(2);
    const pids = [...starts('1'), ...starts('2')];
    expect(pids).toHaveLength(2);
    expect(await waitForProcessesToExit(pids, 5_000)).toEqual([]);
    await own.stop();
  }, 30_000);

  it.each<[string, () => Worker]>([
    ['cannot be created', () => { throw new Error('no thread'); }],
    ['ends before it serves', () => new Worker('throw new Error("broken")', { eval: true })],
  ])('runs commands on the main thread when the other %s', async (_name, start) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const execute = createCommandThread(start);

    const results = await Promise.all([1, 2].map(value => execute(node, ['-p', String(value)], {})));

    expect(results.map(result => result.stdout)).toEqual(['1\n', '2\n']);
  }, 20_000);

  it('still stops a command by its abort signal', async () => {
    const abort = new AbortController();
    const running = thread.execute(node, script('setTimeout(() => {}, 60000)'), { signal: abort.signal });
    abort.abort();
    await expect(running).rejects.toMatchObject({ code: 'ABORT_ERR' });
  });

  describe('in a process of its own', () => {
    /** Starts a process that loads the thread from the file beside it, as the app does. */
    function host(code: string) {
      const cwd = mkdtempSync(join(folder, 'host-'));
      buildCommandThread(join(cwd, 'commandThread.js'));
      writeFileSync(join(cwd, 'host.cjs'), `const { execFileStoppingTree: run } = require('./commandThread.js');\n${code}`);
      return { cwd, process: spawn(node, ['host.cjs'], { cwd, stdio: ['ignore', 'pipe', 'inherit'], timeout: 14_000 }) };
    }

    it('keeps the process alive for a running command and not after it', async () => {
      const { process: child } = host(`
        const wait = text => run(process.execPath, ['-e', 'setTimeout(() => console.log("' + text + '"), 300)'], {}).then(({ stdout }) => process.stdout.write(stdout));
        wait('first').then(() => wait('second'));
      `);
      let output = '';
      child.stdout.on('data', data => { output += data; });
      expect(await once(child, 'close')).toEqual([0, null]);
      expect(output).toBe('first\nsecond\n');
    }, 15_000);

    it('lets the process exit after a first command that could not be copied to the thread', async () => {
      const { process: child } = host(`
        const cwd = require('url').pathToFileURL(__dirname);
        run(process.execPath, ['-p', '42'], { cwd }).then(({ stdout }) => process.stdout.write(stdout));
      `);
      let output = '';
      child.stdout.on('data', data => { output += data; });
      expect(await once(child, 'close')).toEqual([0, null]);
      expect(output).toBe('42\n');
    }, 20_000);

    it('ends a running command and what it started when the process exits', async () => {
      const { cwd, process: child } = host(`
        run(process.execPath, ['-e', \`
          const child = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
          require('fs').writeFileSync('pids', process.pid + ' ' + child.pid);
          setTimeout(() => {}, 60000);
        \`], {});
        setInterval(() => { if (require('fs').existsSync('exit')) process.exit(0); }, 50);
      `);
      const pids = await vi.waitFor(() => {
        const found = readFileSync(join(cwd, 'pids'), 'utf8').split(' ').map(Number);
        expect(found).toHaveLength(2);
        return found;
      }, 10_000);
      expect(pids.every(isProcessAlive)).toBe(true);
      writeFileSync(join(cwd, 'exit'), '');
      await once(child, 'close');
      expect(await waitForProcessesToExit(pids, 5_000)).toEqual([]);
    }, 20_000);
  });
});
