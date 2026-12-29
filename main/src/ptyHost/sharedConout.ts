/**
 * One worker thread that reads the output of every terminal in the PTY host on Windows.
 *
 * Closing a ConPTY waits until its output has been read, so node-pty reads each
 * terminal's output pipe on another thread and passes the bytes on through a
 * second pipe. It starts that thread per terminal. Each is a whole JavaScript
 * engine of more than 10 MB that only copies bytes, and it outlives a program
 * that exits by itself. One thread can copy for all of them.
 *
 * `shareConoutWorker` puts `SharedConoutConnection` in the place of node-pty's
 * own `ConoutConnection` (`lib/windowsConoutConnection.js`), which it mirrors.
 *
 * No imports from Pane's services: the PTY host process loads this file.
 */

import { createRequire } from 'node:module';
import { createServer, Socket, type Server } from 'node:net';
import * as path from 'node:path';
import { parentPort, Worker, workerData, type MessagePort } from 'node:worker_threads';
import { platformPackageEntry } from './bundledConpty';

/** Marks the worker this file starts, as its `workerData`. */
export const CONOUT_WORKER = 'pane-conout';
/** As node-pty: a killed terminal's pipe closes this long after; on the bundled ConPTY, after its last output since. */
const FLUSH_DATA_INTERVAL_MS = 1000;

type ConoutRequest = { type: 'open' | 'close'; pipe: string };
type ConoutReply = { type: 'serving' } | { type: 'ready'; pipe: string } | { type: 'failed'; pipe: string; message: string };

/** The pipe the terminal's output is passed on through, named as node-pty names it. */
const relayPipe = (pipe: string) => `${pipe}-worker`;

/** The worker's side: passes each opened pipe's bytes on until the terminal's end closes or main says so. */
export function serveConout(port: Pick<MessagePort, 'on' | 'postMessage'>): void {
  const reply = (message: ConoutReply) => port.postMessage(message);
  const open = new Map<string, () => void>();
  port.on('message', ({ type, pipe }: ConoutRequest) => {
    if (type === 'close') open.get(pipe)?.();
    else open.set(pipe, relay(pipe, reply, () => open.delete(pipe)));
  });
  reply({ type: 'serving' });
}

function relay(pipe: string, reply: (message: ConoutReply) => void, closed: () => void): () => void {
  const conout = new Socket();
  let server: Server | undefined;
  let reader: Socket | undefined;
  let ready = false;
  const close = () => {
    conout.destroy();
    reader?.destroy();
    server?.close();
    closed();
  };
  // Every socket has an error listener: an error thrown here would end the output of all terminals.
  const failed = (error: Error) => {
    if (!ready) reply({ type: 'failed', pipe, message: error.message });
    ready = true;
    close();
  };
  conout.on('error', failed);
  // Its last output may still be on its way to the reader, whose own close then ends the relay.
  conout.on('close', () => {
    if (reader && !reader.destroyed) reader.end();
    else close();
  });
  conout.connect(pipe, () => {
    server = createServer(socket => {
      socket.on('error', () => socket.destroy());
      // The terminal has one reader. Anything else that opens the pipe is let go.
      if (reader) return void socket.destroy();
      reader = socket;
      server?.close();
      conout.pipe(socket);
      socket.on('close', () => {
        if (conout.destroyed) return close();
        // The terminal is gone from Pane, but a program its shell left running may still print,
        // and a pipe nobody reads would stop it once full.
        conout.unpipe(socket).resume();
      });
    });
    server.on('error', failed);
    server.listen(relayPipe(pipe), () => {
      ready = true;
      reply({ type: 'ready', pipe });
    });
  });
  return close;
}

/** Main's side of the thread, with the terminals it reads for by pipe. */
interface ConoutThread {
  post(request: ConoutRequest): void;
  readonly connections: Map<string, SharedConoutConnection>;
}

/** Stands in for node-pty's `ConoutConnection`: the same calls, one thread for all of them. */
export class SharedConoutConnection {
  private readonly readyListeners: Array<() => void> = [];
  private readonly errorListeners: Array<(error: Error) => void> = [];
  private isDisposed = false;
  private drainTimeout: NodeJS.Timeout | undefined;
  /** The thread reads this terminal's output, and its program was started. */
  isReady = false;

  constructor(
    private readonly pipe: string,
    private readonly useConptyDll: boolean,
    private readonly thread: ConoutThread,
  ) {
    thread.connections.set(pipe, this);
    thread.post({ type: 'open', pipe });
  }

  onReady(listener: () => void): void {
    this.readyListeners.push(listener);
  }

  onError(listener: (error: Error) => void): void {
    this.errorListeners.push(listener);
  }

  connectSocket(socket: Socket): void {
    socket.connect(relayPipe(this.pipe));
    // Main's end closes with the terminal, whether or not node-pty calls `dispose` for it.
    socket.once('close', () => this.thread.connections.delete(this.pipe));
  }

  dispose(): void {
    if (!this.useConptyDll && this.isDisposed) return;
    this.isDisposed = true;
    clearTimeout(this.drainTimeout);
    this.drainTimeout = setTimeout(() => {
      this.thread.connections.delete(this.pipe);
      this.thread.post({ type: 'close', pipe: this.pipe });
    }, FLUSH_DATA_INTERVAL_MS);
  }

  ready(): void {
    this.isReady = true;
    for (const listener of this.readyListeners) listener();
  }

  /** Reported only before the terminal was ready, as node-pty does; later its pipe closes. */
  fail(error: Error): void {
    if (this.isReady || this.isDisposed) return;
    for (const listener of this.errorListeners) listener(error);
  }
}

interface ConoutLibrary {
  ConoutConnection?: new (pipe: string, useConptyDll: boolean) => object;
}

function loadConoutLibrary(): ConoutLibrary | undefined {
  try {
    // SAFETY: the one field is optional here and checked by the caller; node-pty's Windows agent looks it up for each terminal.
    return createRequire(__filename)(path.join(path.dirname(platformPackageEntry()), 'windowsConoutConnection.js')) as ConoutLibrary;
  } catch (error) {
    console.warn('[ptyHost] could not load windowsConoutConnection:', error);
    return undefined;
  }
}

interface ShareConoutOptions {
  /** The thread ended while it read for terminals, whose output is lost. */
  onLost(): void;
  platform?: NodeJS.Platform;
  startWorker?(): Worker;
}

/**
 * Makes node-pty use one thread for the terminals this process opens from now on. When its files are
 * not as expected, or the thread does not start or ends, a terminal gets a thread of its own as
 * node-pty has it: more memory, and otherwise the same.
 */
export function shareConoutWorker({
  onLost,
  platform = process.platform,
  startWorker = () => new Worker(path.join(__dirname, 'sharedConout.js'), { name: CONOUT_WORKER, workerData: CONOUT_WORKER }),
}: ShareConoutOptions): void {
  if (platform !== 'win32') return;
  const library = loadConoutLibrary();
  const own = library?.ConoutConnection;
  if (!library || !own) {
    console.warn('[ptyHost] node-pty is not as expected, so each terminal keeps an output thread of its own');
    return;
  }
  const worker = startWorker();
  const connections = new Map<string, SharedConoutConnection>();
  const thread: ConoutThread = { post: request => worker.postMessage(request), connections };
  worker.on('message', (reply: ConoutReply) => {
    if (reply.type === 'serving') {
      library.ConoutConnection = class extends SharedConoutConnection {
        constructor(pipe: string, useConptyDll: boolean) { super(pipe, useConptyDll, thread); }
      };
    } else if (reply.type === 'ready') connections.get(reply.pipe)?.ready();
    else connections.get(reply.pipe)?.fail(new Error(reply.message));
  });
  let running = true;
  const ended = (error: Error) => {
    if (!running) return;
    running = false;
    console.error('[ptyHost] the terminal output thread ended:', error);
    library.ConoutConnection = own;
    const left = [...connections.values()];
    connections.clear();
    if (left.some(connection => connection.isReady)) onLost();
    for (const connection of left) connection.fail(error);
  };
  worker.on('error', ended);
  worker.on('exit', code => ended(new Error(`exit code ${code}`)));
}

// Only the thread started above serves; any other worker that loads this file does not.
if (parentPort && workerData === CONOUT_WORKER) serveConout(parentPort);
