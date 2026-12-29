import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';
import * as pty from '@lydell/node-pty';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { platformPackageEntry } from './bundledConpty';
import { CONOUT_WORKER, serveConout, SharedConoutConnection, shareConoutWorker } from './sharedConout';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

const pipeName = () => process.platform === 'win32'
  ? `\\\\.\\pipe\\pane-conout-${randomUUID()}`
  : path.join(tmpdir(), `pc-${randomUUID().slice(0, 8)}`);

/** A terminal's output pipe, as ConPTY holds it: `write` prints, `end` is the program's exit. */
async function terminal(): Promise<{ pipe: string; output: Promise<Socket> }> {
  const pipe = pipeName();
  const server: Server = createServer();
  const output = once(server, 'connection').then(([socket]: Socket[]) => {
    cleanups.push(() => socket.destroy());
    return socket.on('error', () => undefined);
  });
  server.listen(pipe);
  await once(server, 'listening');
  cleanups.push(() => server.close());
  return { pipe, output };
}

function worker() {
  const { port1, port2 } = new MessageChannel();
  serveConout(port2);
  const replies: Array<{ type: string; pipe: string }> = [];
  port1.on('message', reply => replies.push(reply));
  cleanups.push(() => port1.close());
  return { port: port1, replies };
}

async function open(host: ReturnType<typeof worker>, pipe: string): Promise<{ reader: Socket; text: () => string }> {
  host.port.postMessage({ type: 'open', pipe });
  await vi.waitFor(() => expect(host.replies).toContainEqual({ type: 'ready', pipe }));
  const reader = connect(`${pipe}-worker`).setEncoding('utf8');
  let text = '';
  reader.on('data', data => { text += data; });
  cleanups.push(() => reader.destroy());
  await once(reader, 'connect');
  return { reader, text: () => text };
}

const refused = (pipe: string) => new Promise<boolean>(resolve => {
  const probe = connect(`${pipe}-worker`);
  probe.on('error', () => resolve(true)).on('connect', () => { probe.destroy(); resolve(false); });
});

describe('serveConout', () => {
  it('passes the output of several terminals on, each to its own reader', async () => {
    const host = worker();
    const [first, second] = [await terminal(), await terminal()];
    const [one, two] = [await open(host, first.pipe), await open(host, second.pipe)];
    (await first.output).write('first ─ ❯');
    (await second.output).write('second');
    await vi.waitFor(() => expect([one.text(), two.text()]).toEqual(['first ─ ❯', 'second']));
  });

  it('delivers the last output of a program that exits, then keeps nothing of that terminal', async () => {
    const host = worker();
    const [ending, other] = [await terminal(), await terminal()];
    const [last, still] = [await open(host, ending.pipe), await open(host, other.pipe)];
    const output = 'x'.repeat(300_000);
    (await ending.output).end(`${output}the end`);
    await once(last.reader, 'close');
    expect(last.text()).toBe(`${output}the end`);
    await vi.waitFor(async () => expect(await refused(ending.pipe)).toBe(true));
    (await other.output).write('still here');
    await vi.waitFor(() => expect(still.text()).toBe('still here'));
  });

  it('says so when a pipe is not there, closes one on request, and goes on with the others', async () => {
    const host = worker();
    const [closing, other] = [await terminal(), await terminal()];
    const [closed, still] = [await open(host, closing.pipe), await open(host, other.pipe)];
    const missing = pipeName();
    host.port.postMessage({ type: 'open', pipe: missing });
    await vi.waitFor(() => expect(host.replies).toContainEqual(expect.objectContaining({ type: 'failed', pipe: missing })));
    host.port.postMessage({ type: 'close', pipe: closing.pipe });
    await once(closed.reader, 'close');
    await once(await closing.output, 'close');
    (await other.output).write('still here');
    await vi.waitFor(() => expect(still.text()).toBe('still here'));
  });

  it('reads on for a program that outlives its terminal, until that program ends', async () => {
    const host = worker();
    const left = await terminal();
    const { reader } = await open(host, left.pipe);
    const program = await left.output;
    reader.destroy();
    await once(reader, 'close');
    // More than a pipe holds: with nobody reading, the last write would never finish.
    for (let i = 0; i < 20; i++) await new Promise<void>((resolve, reject) => program.write('x'.repeat(100_000), error => error ? reject(error) : resolve()));
    program.end();
    await once(program, 'close');
  });

  it('keeps the terminal going when something else opens its pipe', async () => {
    const host = worker();
    const { pipe, output } = await terminal();
    const { text } = await open(host, pipe);
    // Refused, or let go at once. Not `once`, which throws when it is refused.
    const other = connect(`${pipe}-worker`).on('error', () => undefined);
    await new Promise(resolve => other.resume().on('close', resolve));
    (await output).write('still here');
    await vi.waitFor(() => expect(text()).toBe('still here'));
  });
});

describe('SharedConoutConnection', () => {
  function connection(useConptyDll = false) {
    const host = { post: vi.fn(), connections: new Map<string, SharedConoutConnection>() };
    const conout = new SharedConoutConnection('a-pipe', useConptyDll, host);
    const [ready, failed] = [vi.fn(), vi.fn()];
    conout.onReady(ready);
    conout.onError(failed);
    return { host, conout, ready, failed };
  }

  it('opens its pipe, and reports a failure only until it is ready', () => {
    const { host, conout, ready, failed } = connection();
    expect(host.post).toHaveBeenCalledWith({ type: 'open', pipe: 'a-pipe' });
    conout.fail(new Error('no such pipe'));
    expect(failed).toHaveBeenCalledTimes(1);
    host.connections.get('a-pipe')?.ready();
    expect(ready).toHaveBeenCalledTimes(1);
    conout.fail(new Error('the thread ended'));
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('closes its pipe a second after it was let go, counted again from late output on the bundled ConPTY', () => {
    vi.useFakeTimers();
    cleanups.push(() => vi.useRealTimers());
    const { host, conout } = connection(true);
    conout.dispose();
    vi.advanceTimersByTime(900);
    conout.dispose();
    vi.advanceTimersByTime(900);
    expect(host.post).not.toHaveBeenCalledWith({ type: 'close', pipe: 'a-pipe' });
    vi.advanceTimersByTime(100);
    expect(host.post).toHaveBeenCalledWith({ type: 'close', pipe: 'a-pipe' });
    expect(host.connections.size).toBe(0);
  });
});

describe('shareConoutWorker', () => {
  it('starts nothing on other systems', () => {
    const startWorker = vi.fn();
    shareConoutWorker({ platform: 'linux', startWorker, onLost: vi.fn() });
    expect(startWorker).not.toHaveBeenCalled();
  });

  describe.runIf(process.platform === 'win32')('on Windows', () => {
    /** node-pty's own class, which starts a thread per terminal, stands out as an error here. */
    const OWN = 'a thread of its own';
    const openTerminal = () => pty.spawn('cmd.exe', ['/d', '/c', 'echo from the terminal'], { cols: 80, rows: 24 });

    function share(startWorker: () => Worker) {
      const library = createRequire(__filename)(path.join(path.dirname(platformPackageEntry()), 'windowsConoutConnection.js'));
      const real = library.ConoutConnection;
      cleanups.push(() => { library.ConoutConnection = real; });
      expect(Object.keys(real.prototype)).toEqual(expect.arrayContaining(['dispose', 'connectSocket']));
      library.ConoutConnection = class { constructor() { throw new Error(OWN); } };
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      cleanups.push(() => errors.mockRestore());
      const onLost = vi.fn();
      const worker = startWorker();
      cleanups.push(() => void worker.terminate());
      shareConoutWorker({ startWorker: () => worker, onLost });
      return { worker, onLost, isShared: () => library.ConoutConnection.prototype instanceof SharedConoutConnection };
    }

    /** The thread as the app starts it, from a compiled copy: tests run without a build. */
    function compiledWorker(): Worker {
      const folder = mkdtempSync(path.join(tmpdir(), 'pane-conout-'));
      cleanups.push(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
      for (const name of ['sharedConout', 'bundledConpty']) {
        const source = readFileSync(path.join(__dirname, `${name}.ts`), 'utf8');
        writeFileSync(path.join(folder, `${name}.js`), ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText);
      }
      return new Worker(path.join(folder, 'sharedConout.js'), { workerData: CONOUT_WORKER });
    }

    // A new node-pty that opens terminals another way fails here, not by quietly using more memory.
    it('reads for every terminal node-pty opens, and hands back to its own class when the thread ends', async () => {
      const { worker, onLost, isShared } = share(compiledWorker);
      expect(openTerminal).toThrow(OWN);
      await vi.waitFor(() => expect(isShared()).toBe(true), 10_000);
      const texts = await Promise.all([0, 1, 2].map(() => new Promise<string>(resolve => {
        const terminal = openTerminal();
        let text = '';
        terminal.onData(data => { text += data; });
        terminal.onExit(() => resolve(text));
      })));
      for (const text of texts) expect(text).toContain('from the terminal');
      await worker.terminate();
      await vi.waitFor(() => expect(isShared()).toBe(false));
      expect(openTerminal).toThrow(OWN);
      expect(onLost).not.toHaveBeenCalled();
    }, 30_000);

    it('says so when the thread ends under an open terminal', async () => {
      const { worker, onLost, isShared } = share(compiledWorker);
      await vi.waitFor(() => expect(isShared()).toBe(true), 10_000);
      const terminal = pty.spawn('cmd.exe', ['/d', '/q', '/k', 'echo open'], { cols: 80, rows: 24 });
      await new Promise<void>(resolve => { terminal.onData(() => resolve()); });
      // Not a request: the thread throws.
      worker.postMessage(null);
      await vi.waitFor(() => expect(onLost).toHaveBeenCalledTimes(1));
      terminal.kill();
    }, 30_000);

    it('leaves node-pty as it is when the thread does not start', async () => {
      const { worker, onLost, isShared } = share(() => new Worker('throw new Error(1)', { eval: true }));
      await new Promise(resolve => { worker.on('exit', resolve); });
      expect(isShared()).toBe(false);
      expect(onLost).not.toHaveBeenCalled();
    });
  });
});
