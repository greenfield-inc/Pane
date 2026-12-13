/**
 * Main-side supervisor for the ptyHost UtilityProcess.
 *
 * Owns:
 * - the `UtilityProcess` handle and its lifecycle (start, exit, backoff restart)
 * - the main-side end of the RPC `MessageChannelMain` to `ptyHostMain.ts`
 * - a per-BrowserWindow `MessageChannelMain` pair for renderer ack/write and
 *   exit frames (delivered via `webContents.postMessage('ptyHost-port', ...)`)
 * - live `PtyHandle` shims keyed by `ptyId`, used by the managers as an
 *   `IPty`-compatible surface
 *
 * Responsibilities:
 * - wire the RPC channel and fan data events to `PtyHandle`s (for SQLite /
 *   sync-block strip / alt-screen detection in main). Main then sends the
 *   filtered bytes to the renderer over `terminal:output`, never this port.
 * - stand up the per-window renderer port: the supervisor creates the
 *   channel, retains both ends, and posts one to the renderer
 * - heartbeat + restart with manager-state-preserving respawn + exponential backoff
 *
 * Wire constraints enforced here (see plan gotchas lines 320-340, 734-743):
 * - Every `MessagePortMain` is held by the supervisor (the RPC port on the
 *   lifecycle phase, window ports in a map); closure locals would let GC
 *   close the channel.
 * - `.start()` is called on every port before `.on('message', ...)` or
 *   `.postMessage(...)`.
 * - The init frame is exactly `{ type: 'init' }` with the RPC port in the
 *   `transfer` array (see `ptyHostMain.ts:110-132`).
 * - The host sends `{ type: 'host-ready' }` on UtilityProcess `parentPort`
 *   after it attaches the transferred RPC port. `start()` does not resolve
 *   before this handshake lands.
 * - The lifecycle is one `PtyHostPhase` value; see that type.
 * - Heartbeat frames are raw `{ type: 'heartbeat-ping' | 'heartbeat-pong' }`;
 *   NOT RPC-framed.
 * - No renderer-facing reconnect banner; log-only per locked decision.
 */

import { EventEmitter } from 'events';
import * as path from 'path';
import {
  MessageChannelMain,
  utilityProcess,
  type MessagePortMain,
  type UtilityProcess,
  type WebContents,
} from 'electron';

import {
  isPtyHostResponse,
  RpcDispatcher,
} from './rpc';
import type {
  PtyHostEvent,
  PtyHostRequest,
  PtyHostSpawnOpts,
  PtyHostSpawnResult,
  PtyHostSuccessResult,
} from './types';
import { boundary, decodeBoundary, type BoundarySchema, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import { PaneError } from '../../../shared/paneError';

/** Max restart attempts before we give up and leave the host down. */
const MAX_RESTART_ATTEMPTS = 5;
/** Heartbeat ping interval in ms. */
const HEARTBEAT_INTERVAL_MS = 10_000;
/** Max time (ms) with no pong before we kill the host and let restart fire. */
const HEARTBEAT_DEAD_MS = 30_000;
/** Reset the restart counter only after the host has stayed up this long. */
const RESTART_STABLE_MS = 60_000;
/** Fail startup if the child does not confirm the RPC port was attached. */
const STARTUP_READY_TIMEOUT_MS = 5_000;

/**
 * Narrow shape of inbound frames on the RPC port. The supervisor multiplexes
 * four kinds: the two heartbeat events, data/exit events, and RPC responses.
 * The rest is handled in `onRpcMessage` via the shared `isPtyHostResponse`.
 */
const heartbeatPongSchema = boundary.object({ type: boundary.literal('heartbeat-pong') });
const hostReadySchema = boundary.object({ type: boundary.literal('host-ready') });
const dataEventSchema = boundary.object({
  type: boundary.literal('data'), ptyId: boundary.string, data: boundary.string,
});
const exitEventSchema = boundary.object({
  type: boundary.literal('exit'),
  ptyId: boundary.string,
  exitCode: boundary.nullable(boundary.number),
  signal: boundary.nullable(boundary.number),
});
const rendererFrameSchema = boundary.union(
  boundary.object({ type: boundary.literal('ack'), ptyId: boundary.string, bytes: boundary.number }),
  boundary.object({ type: boundary.literal('write'), ptyId: boundary.string, data: boundary.string }),
);

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

function stoppedError(): PaneError {
  return new PaneError(
    'PTY_HOST_STOPPED',
    'Pane\'s terminal host is stopped because Pane is quitting, so this terminal request was not sent.',
    'Restart Pane.',
  );
}

function decodeFrame<Value>(frame: JsonValue, schema: BoundarySchema<Value>): Value | undefined {
  try {
    return decodeBoundary(frame, schema);
  } catch {
    return undefined;
  }
}

/** Listener signatures kept explicit so `PtyHandle` type stays analyzable. */
type DataListener = (data: string) => void;
type ExitListener = (exitCode: number | null, signal: number | null) => void;

interface DisposableListener {
  dispose(): void;
}

/**
 * Thin `IPty`-compatible shim.
 *
 * The managers (`terminalPanelManager`, `ClaudeCodeManager`, ...) treat this
 * as a stand-in for `pty.IPty` so their existing `onData` / `onExit` wiring
 * continues to work across the async seam. `pid` is cached from the spawn
 * response so synchronous `.pid` reads in the three `killProcessTree`
 * implementations keep working.
 *
 * Chunks D/E replace the direct `pty.IPty` with this shim in each manager.
 */
export class PtyHandle {
  readonly id: string;
  readonly pid: number;
  private readonly dataListeners = new Set<DataListener>();
  private readonly exitListeners = new Set<ExitListener>();
  private exited = false;

  constructor(
    id: string,
    pid: number,
    private readonly supervisor: PtyHostSupervisor,
  ) {
    this.id = id;
    this.pid = pid;
  }

  /**
   * Subscribe to PTY byte output. Returns an `IDisposable`-shaped object so
   * callers that previously used `pty.onData(...).dispose()` keep working.
   */
  onData(listener: DataListener): DisposableListener {
    this.dataListeners.add(listener);
    return {
      dispose: () => {
        this.dataListeners.delete(listener);
      },
    };
  }

  /**
   * Subscribe to PTY exit. Callback receives `{exitCode, signal}` verbatim
   * from the host; `signal` is the raw number so SIGSEGV/SIGABRT/SIGBUS
   * detection at `setupProcessHandlers` in `claudeCodeManager.ts` keeps working.
   */
  onExit(listener: ExitListener): DisposableListener {
    this.exitListeners.add(listener);
    return {
      dispose: () => {
        this.exitListeners.delete(listener);
      },
    };
  }

  /** Used by the supervisor to fan incoming data frames to listeners. */
  emitData(data: string): void {
    for (const listener of this.dataListeners) {
      try {
        listener(data);
      } catch (err) {
        console.error('[ptyHost] onData listener threw', err);
      }
    }
  }

  /**
   * Used by the supervisor to fan incoming real exit frames.
   * Idempotent: once `exited` is set, subsequent calls are no-ops so a real
   * repeated host exit frames don't double-fire.
   */
  emitExit(exitCode: number | null, signal: number | null): void {
    if (this.exited) return;
    this.exited = true;
    for (const listener of this.exitListeners) {
      try {
        listener(exitCode, signal);
      } catch (err) {
        console.error('[ptyHost] onExit listener threw', err);
      }
    }
  }

  async write(data: string): Promise<void> {
    await this.supervisor.write(this.id, data);
  }

  async resize(cols: number, rows: number): Promise<void> {
    await this.supervisor.resize(this.id, cols, rows);
  }

  async kill(signal?: NodeJS.Signals): Promise<void> {
    await this.supervisor.kill(this.id, signal);
  }

  async pause(): Promise<void> {
    await this.supervisor.pause(this.id);
  }

  async resume(): Promise<void> {
    await this.supervisor.resume(this.id);
  }
}

/**
 * Per-window MessageChannel pair. Both ends are retained on the supervisor
 * because port GC closes the channel (plan gotcha line 323).
 */
interface WindowPortPair {
  mainPort: MessagePortMain;
  rendererPort: MessagePortMain;
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: Error) => void;
}

function createDeferred(): Deferred {
  let resolve: () => void = () => undefined;
  let reject: (err: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Waiters get the rejection; an outage nobody waited on must not surface as
  // an unhandled rejection in main.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/**
 * The supervisor's whole lifecycle. Each timer and handle lives on the one
 * phase where it is valid, so leaving a phase (`release`) is the only place
 * they are cleared.
 *
 * `restarts` counts restarts since the host was last stable. `ready` settles
 * once per outage: it is created when the host goes down (or on the first
 * `start()`), carried across every `starting`/`backoff` retry, resolved on
 * `running` and rejected on `failed`/`stopped`.
 *
 * `rpcPort` is main's end of the RPC channel to `ptyHostMain.ts`. The phase
 * keeps it referenced: port GC would close the channel.
 */
type PtyHostPhase =
  | { kind: 'idle' }
  | {
    kind: 'starting';
    proc: UtilityProcess;
    rpcPort: MessagePortMain;
    startupTimer: NodeJS.Timeout;
    restarts: number;
    ready: Deferred;
  }
  | {
    kind: 'running';
    proc: UtilityProcess;
    rpcPort: MessagePortMain;
    heartbeatTimer: NodeJS.Timeout;
    pongTimer: NodeJS.Timeout | null;
    stableTimer: NodeJS.Timeout | null;
    restarts: number;
  }
  | { kind: 'backoff'; restartTimer: NodeJS.Timeout; restarts: number; ready: Deferred }
  | { kind: 'failed'; error: Error }
  | { kind: 'stopped' };

export class PtyHostSupervisor extends EventEmitter {
  private phase: PtyHostPhase = { kind: 'idle' };
  /** Per-BrowserWindow data port pairs keyed by `webContents.id`. */
  private readonly windowPorts = new Map<number, WindowPortPair>();
  /** Live PTY shims keyed by host-allocated `ptyId`. */
  private readonly liveHandles = new Map<string, PtyHandle>();
  private readonly dispatcher = new RpcDispatcher();

  /**
   * Bring the host up. Resolves once the host confirmed the RPC port, rejects
   * when startup fails. Idempotent: a call while the host is starting or
   * running joins it, and a call during backoff retries now instead of forking
   * a second host. A failed supervisor can be started again; a stopped one
   * cannot.
   */
  start(): Promise<void> {
    const phase = this.phase;
    switch (phase.kind) {
      case 'running':
        return Promise.resolve();
      case 'starting':
        return phase.ready.promise;
      case 'backoff':
        clearTimeout(phase.restartTimer);
        this.fork(phase.restarts, phase.ready);
        return phase.ready.promise;
      case 'stopped':
        return Promise.reject(stoppedError());
      case 'idle':
      case 'failed': {
        const ready = createDeferred();
        this.fork(0, ready);
        return ready.promise;
      }
    }
  }

  /**
   * Shut the host down for good: kill the UtilityProcess, cancel every timer
   * (a pending restart included) and reject everything waiting on the host.
   * Idempotent. Called on app quit so nothing forks after it.
   */
  stop(): void {
    const phase = this.phase;
    if (phase.kind === 'stopped') return;
    this.phase = { kind: 'stopped' };
    const error = stoppedError();
    this.release(phase);
    this.dispatcher.rejectAll(error);
    this.liveHandles.clear();
    if (phase.kind === 'starting' || phase.kind === 'backoff') {
      phase.ready.reject(error);
    }
  }

  /** Clear the timers and handles a phase owns. The caller sets the next phase. */
  private release(phase: PtyHostPhase): void {
    switch (phase.kind) {
      case 'starting':
        clearTimeout(phase.startupTimer);
        break;
      case 'running':
        clearInterval(phase.heartbeatTimer);
        if (phase.pongTimer) clearTimeout(phase.pongTimer);
        if (phase.stableTimer) clearTimeout(phase.stableTimer);
        break;
      case 'backoff':
        clearTimeout(phase.restartTimer);
        return;
      default:
        return;
    }
    phase.rpcPort.close();
    // No-op when the process already exited. Its `exit` event is ignored
    // because the phase no longer holds this process.
    phase.proc.kill();
  }

  /** Fork the UtilityProcess, wire the RPC channel and enter `starting`. */
  private fork(restarts: number, ready: Deferred): void {
    // After TypeScript build, supervisor lives at
    //   main/dist/main/src/ptyHost/ptyHostSupervisor.js
    // (per `main/tsconfig.json` preserved-source layout + `main/package.json:5`).
    // `ptyHostMain.js` is its sibling. Do NOT hardcode `main/dist/ptyHost/...`.
    const entry = path.join(__dirname, 'ptyHostMain.js');

    // Creating the channel or forking can throw. Nothing holds a process yet,
    // so only the port needs closing before the start counts as failed.
    let channel: MessageChannelMain | undefined;
    let proc: UtilityProcess;
    try {
      channel = new MessageChannelMain();
      const execArgv = process.env.PANE_PTY_HOST_DEBUG ? ['--inspect-brk=9230'] : [];
      proc = utilityProcess.fork(entry, [], {
        serviceName: 'pane-pty-host',
        stdio: 'pipe',
        execArgv,
      });
    } catch (cause) {
      channel?.port1.close();
      this.onStartFailed(restarts, ready, toError(cause));
      return;
    }
    const { port1: rpcPort, port2 } = channel;

    const startupTimer = setTimeout(() => {
      console.error(`[ptyHost] host did not signal ready within ${STARTUP_READY_TIMEOUT_MS}ms; killing host`);
      this.onHostDown(proc, new Error('PTY_HOST_READY_TIMEOUT'));
    }, STARTUP_READY_TIMEOUT_MS);

    this.phase = { kind: 'starting', proc, rpcPort, startupTimer, restarts, ready };

    try {
      this.wireHost(proc, rpcPort, port2);
    } catch (cause) {
      // The phase holds the process, so this kills it and releases the rest.
      this.onHostDown(proc, toError(cause));
    }
  }

  /** Send the host its RPC port and listen to both. */
  private wireHost(proc: UtilityProcess, rpcPort: MessagePortMain, port2: MessagePortMain): void {
    // Pipe UtilityProcess stdout/stderr into main's console with a `[ptyHost]`
    // prefix so operators can correlate host logs with main (plan line 423).
    proc.stdout?.on('data', (chunk: Buffer) => {
      process.stdout.write(`[ptyHost] ${chunk.toString()}`);
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      process.stderr.write(`[ptyHost] ${chunk.toString()}`);
    });

    // Post the init frame with port2 in the transfer array. Shape is fixed by
    // `ptyHostMain.ts:67-69, 110-132`: `{ type: 'init' }` + `[port2]`.
    proc.postMessage({ type: 'init' }, [port2]);

    // `.start()` must be called before adding the listener, otherwise any
    // frame that arrives before start() is silently queued until start and
    // can interleave with the listener install (plan gotchas line 322, 738).
    rpcPort.start();
    rpcPort.on('message', (event: Electron.MessageEvent) => {
      try {
        this.onRpcMessage(decodeBoundary(event.data, boundary.json));
      } catch {
        console.log('[ptyHost] malformed RPC frame, dropping');
      }
    });

    proc.on('message', (message) => {
      try {
        if (decodeFrame(decodeBoundary(message, boundary.json), hostReadySchema)) {
          this.onHostReady(proc);
        }
      } catch { /* Ignore non-JSON utility-process control messages. */ }
    });

    proc.on('exit', (code: number | null) => {
      console.warn(`[ptyHost] UtilityProcess exited (code=${code ?? 'null'})`);
      this.onHostDown(proc, new Error('PTY_HOST_EXITED_BEFORE_READY'));
    });
  }

  /** The host attached the RPC port: `starting` becomes `running`. */
  private onHostReady(proc: UtilityProcess): void {
    const starting = this.phase;
    if (starting.kind !== 'starting' || starting.proc !== proc) return;
    clearTimeout(starting.startupTimer);

    const { rpcPort, restarts, ready } = starting;
    const running: Extract<PtyHostPhase, { kind: 'running' }> = {
      kind: 'running',
      proc,
      rpcPort,
      // Every `HEARTBEAT_INTERVAL_MS` we post a ping and (if not already
      // armed) set a pong timer. Any pong clears the pong timer; no pong
      // within `HEARTBEAT_DEAD_MS` kills the host, whose exit restarts it.
      heartbeatTimer: setInterval(() => {
        rpcPort.postMessage({ type: 'heartbeat-ping' });
        running.pongTimer ??= setTimeout(() => {
          console.warn(`[ptyHost] no pong within ${HEARTBEAT_DEAD_MS}ms; killing host`);
          running.pongTimer = null;
          proc.kill();
        }, HEARTBEAT_DEAD_MS);
      }, HEARTBEAT_INTERVAL_MS),
      pongTimer: null,
      // Reset the restart counter only after the host stays healthy. Resetting
      // immediately on fork lets a fast crash loop restart forever.
      stableTimer: setTimeout(() => {
        if (running.restarts > 0) {
          console.log('[ptyHost] host stayed up; resetting restart counter');
        }
        running.restarts = 0;
        running.stableTimer = null;
      }, RESTART_STABLE_MS),
      restarts,
    };
    this.phase = running;

    console.log(
      `[ptyHost] started (flag=${process.env.PANE_USE_PTY_HOST ?? 'unset'}, pid=${proc.pid})`,
    );
    ready.resolve();

    // `ready` fires on every successful start (initial + restart) for
    // diagnostic listeners. `ready-after-restart` fires only when we're
    // recovering from a crash: the index.ts listener drives per-manager
    // `respawnAll()` from it, and firing it on the initial boot would re-enter
    // empty maps and waste work.
    this.emit('ready');
    if (restarts > 0) {
      this.emit('ready-after-restart');
    }
  }

  /**
   * The one path for a host that is gone: it exited (crash, kill, graceful
   * exit) or never signalled ready in time. Ignored unless `proc` is the
   * process the current phase holds, so a late `exit` from a host we already
   * replaced or stopped changes nothing.
   *
   * Order:
   * 1. Release the phase's timers and handles.
   * 2. Reject every pending RPC so `withLock` callers release.
   * 3. Drop dead handles but do NOT emit synthetic exits. Manager maps must
   *    remain intact so `ready-after-restart` can snapshot and respawn them.
   * 4. A host that fails its first start is not retried: `failed`, and
   *    `start()` rejects so index.ts falls back to legacy `pty.spawn`.
   * 5. Over the cap: `failed`. Otherwise `backoff` with exponential delay.
   * 6. Emit `'restart'` (log-only; no renderer banner per locked decision).
   */
  private onHostDown(proc: UtilityProcess, startupError: Error): void {
    const phase = this.phase;
    if ((phase.kind !== 'starting' && phase.kind !== 'running') || phase.proc !== proc) return;

    this.release(phase);
    this.dispatcher.rejectAll(new Error('PTY_HOST_RESTARTED'));
    this.liveHandles.clear();

    if (phase.kind === 'starting') {
      this.onStartFailed(phase.restarts, phase.ready, startupError);
    } else {
      this.retryOrGiveUp(phase.restarts, createDeferred());
    }
  }

  /**
   * A start attempt failed: the host went down before it was ready, or
   * forking it threw. The first start fails outright; a restart is retried.
   */
  private onStartFailed(restarts: number, ready: Deferred, error: Error): void {
    if (restarts === 0) {
      this.phase = { kind: 'failed', error };
      ready.reject(error);
      return;
    }
    console.error('[ptyHost] restart failed', error);
    this.retryOrGiveUp(restarts, ready);
  }

  private retryOrGiveUp(restarts: number, ready: Deferred): void {
    if (restarts >= MAX_RESTART_ATTEMPTS) {
      console.error(
        `[ptyHost] giving up after ${MAX_RESTART_ATTEMPTS} restart attempts; PTY operations will fail until app restart`,
      );
      const error = new PaneError(
        'PTY_HOST_GAVE_UP',
        `Pane's terminal host kept crashing and did not come back after ${MAX_RESTART_ATTEMPTS} restarts, so this terminal request was not sent.`,
        'Restart Pane.',
      );
      this.phase = { kind: 'failed', error };
      ready.reject(error);
      this.emit('restart');
      return;
    }

    const backoff = Math.min(2000, 200 * 2 ** restarts);
    const attempt = restarts + 1;
    console.log(`[ptyHost] scheduling restart #${attempt} in ${backoff}ms`);
    this.phase = {
      kind: 'backoff',
      restartTimer: setTimeout(() => this.fork(attempt, ready), backoff),
      restarts: attempt,
      ready,
    };
    this.emit('restart');
  }

  /**
   * Route an inbound frame on the RPC port.
   *
   * Four kinds:
   * - `heartbeat-pong` → clear pong timer
   * - `data` event → fan to `PtyHandle.emitData`
   * - `exit` event → fan to `PtyHandle.emitExit`, drop from `liveHandles`
   * - `PtyHostResponse` → dispatch via `RpcDispatcher`
   */
  private onRpcMessage(data: JsonValue): void {
    if (decodeFrame(data, heartbeatPongSchema)) {
      if (this.phase.kind === 'running' && this.phase.pongTimer) {
        clearTimeout(this.phase.pongTimer);
        this.phase.pongTimer = null;
      }
      return;
    }

    const dataEvent = decodeFrame(data, dataEventSchema);
    if (dataEvent) {
      const handle = this.liveHandles.get(dataEvent.ptyId);
      if (handle) {
        handle.emitData(dataEvent.data);
      }
      // Data frames are NOT auto-teed to renderers here. Main-side managers
      // (`terminalPanelManager.setupTerminalHandlers`) subscribe via the
      // `PtyHandle` and run `filterSyncBlockClears` / alt-screen detection
      // BEFORE forwarding filtered bytes to renderers. Raw broadcasting here
      // would re-introduce the clear-screen scroll yank in xterm.js.
      return;
    }

    const exitEvent = decodeFrame(data, exitEventSchema);
    if (exitEvent) {
      const handle = this.liveHandles.get(exitEvent.ptyId);
      if (handle) {
        handle.emitExit(exitEvent.exitCode, exitEvent.signal);
        this.liveHandles.delete(exitEvent.ptyId);
      }
      // Exit frames ARE mirrored to renderers so `electronAPI.ptyHost.onExit`
      // subscribers fire. No main-side filtering is required for exit frames;
      // the preload dispatches by ptyId. Stale listeners (e.g. for a ptyId
      // whose panel already unmounted) drop the frame on the floor.
      this.broadcastToRenderers(exitEvent);
      return;
    }

    if (isPtyHostResponse(data)) {
      this.dispatcher.handleResponse(data);
      return;
    }

    console.log('[ptyHost] unknown message frame, dropping', data);
  }

  /**
   * Send one RPC on the live port. While the host is starting or backing off
   * the call waits for that outage to end, then re-reads the phase; the port
   * is read and posted to in the same tick, so it is always the running
   * host's port. Rejects when the host is not started, failed or stopped.
   */
  private async callRpc(request: Omit<PtyHostRequest, 'id'>): Promise<PtyHostSuccessResult> {
    for (;;) {
      const phase = this.phase;
      switch (phase.kind) {
        case 'running':
          return this.dispatcher.send(phase.rpcPort, request);
        case 'starting':
        case 'backoff':
          await phase.ready.promise;
          break;
        case 'idle':
          throw new PaneError('PTY_HOST_NOT_READY', 'Pane\'s terminal host has not been started, so this terminal request was not sent.', 'Restart Pane.');
        case 'failed':
          throw phase.error;
        case 'stopped':
          throw stoppedError();
      }
    }
  }

  /**
   * Spawn a PTY. Registers a `PtyHandle` on success so subsequent `data` /
   * `exit` events can route by `ptyId`.
   */
  async spawn(opts: PtyHostSpawnOpts): Promise<PtyHostSpawnResult> {
    const result = await this.callRpc({ method: 'spawn', args: opts });
    const spawned = decodeBoundary(result, boundary.object({ ptyId: boundary.string, pid: boundary.number, bundledConpty: boundary.optional(boundary.boolean) }));
    const handle = new PtyHandle(spawned.ptyId, spawned.pid, this);
    this.liveHandles.set(spawned.ptyId, handle);
    return spawned;
  }

  async write(ptyId: string, data: string): Promise<void> {
    await this.callRpc({ method: 'write', args: { ptyId, data } });
  }

  async resize(ptyId: string, cols: number, rows: number): Promise<void> {
    await this.callRpc({ method: 'resize', args: { ptyId, cols, rows } });
  }

  async kill(ptyId: string, signal?: NodeJS.Signals): Promise<void> {
    await this.callRpc({ method: 'kill', args: { ptyId, signal } });
  }

  async pause(ptyId: string): Promise<void> {
    await this.callRpc({ method: 'pause', args: { ptyId } });
  }

  async resume(ptyId: string): Promise<void> {
    await this.callRpc({ method: 'resume', args: { ptyId } });
  }

  async ack(ptyId: string, bytes: number): Promise<void> {
    await this.callRpc({ method: 'ack', args: { ptyId, bytes } });
  }

  /**
   * Look up a live handle by id. Used by managers that stored the id as part
   * of their panel state and need the shim back.
   */
  getHandle(ptyId: string): PtyHandle | undefined {
    return this.liveHandles.get(ptyId);
  }

  /**
   * Stand up the per-BrowserWindow port pair and deliver the renderer end to
   * the window. Called from `index.ts` on `did-finish-load`. The port carries
   * ack/write frames from the renderer and exit frames to it; terminal bytes
   * reach `TerminalPanel.tsx` over `terminal:output`.
   *
   * Both ports are retained on `windowPorts` — port GC would otherwise close
   * the channel (plan gotcha line 323).
   */
  attachWindow(webContents: WebContents): void {
    // A reload tears down the preload that held the previous renderer port, so
    // every load needs a fresh channel. Close the stale pair before replacing it.
    const existing = this.windowPorts.get(webContents.id);
    if (existing) {
      existing.mainPort.close();
    } else {
      // Clean up on window destroy so the map doesn't retain dead entries.
      webContents.once('destroyed', () => {
        this.windowPorts.get(webContents.id)?.mainPort.close();
        this.windowPorts.delete(webContents.id);
      });
    }

    const { port1: mainPort, port2: rendererPort } = new MessageChannelMain();
    this.windowPorts.set(webContents.id, { mainPort, rendererPort });

    // Start the main-side end before listening. This end carries ack/write
    // frames from the renderer.
    mainPort.start();
    mainPort.on('message', (event: Electron.MessageEvent) => {
      try {
        this.onRendererMessage(webContents.id, decodeBoundary(event.data, boundary.json));
      } catch {
        /* Ignore malformed renderer frames at the port boundary. */
      }
    });

    // Hand the renderer end to the window. The preload listener for
    // 'ptyHost-port' takes `event.ports[0]` and stores it.
    webContents.postMessage('ptyHost-port', null, [rendererPort]);

    console.log(`[ptyHost] attached window webContentsId=${webContents.id}`);
  }

  /**
   * Inbound message from a renderer over its data port. Chunk D: handles
   * ack frames (`{type: 'ack', ptyId, bytes}`) so the renderer can ack
   * bytes back over the MessagePort instead of round-tripping through
   * `ipcRenderer.invoke('terminal:ack', ...)`. Ack is forwarded to the
   * supervisor's `ack()` RPC which the host currently treats as a no-op;
   * managers track flow-control state on the main side via
   * `acknowledgeBytes()` elsewhere.
   */
  private onRendererMessage(webContentsId: number, data: JsonValue): void {
    void webContentsId;
    const frame = decodeFrame(data, rendererFrameSchema);
    if (!frame) return;

    if (frame.type === 'ack') {
      // Managers still track flow control on the main side. Emit first so
      // TerminalPanelManager can decrement pending bytes and resume the PTY.
      this.emit('renderer-ack', frame.ptyId, frame.bytes);

      // Forward as a no-op RPC for forward compat. Silently swallow errors
      // because an ack failure after a supervisor restart is not actionable.
      this.ack(frame.ptyId, frame.bytes).catch(() => {
        /* ignore; stale ack after host restart */
      });
      return;
    }

    if (frame.type === 'write') {
      this.write(frame.ptyId, frame.data).catch(() => {
        /* ignore; stale write after host restart */
      });
      return;
    }
  }

  /**
   * Post `frame` to every attached renderer's port. Preload routes the
   * frame to subscribers registered via `electronAPI.ptyHost.onExit` by
   * `ptyId`; windows that never registered a subscriber for `frame.ptyId`
   * drop the frame on the floor.
   *
   * Kept narrow: only `exit` frames flow this way. Terminal bytes reach the
   * renderer over `terminal:output`; heartbeat and RPC-response frames stay
   * on the main-side RPC port.
   */
  private broadcastToRenderers(frame: Extract<PtyHostEvent, { type: 'exit' }>): void {
    for (const { mainPort } of this.windowPorts.values()) {
      try {
        mainPort.postMessage(frame);
      } catch (err) {
        // A destroyed window's port can throw; safe to drop the frame.
        console.warn('[ptyHost] failed to post renderer frame', err);
      }
    }
  }

  /**
   * Snapshot of live handle ids. Used by Chunk E's `respawnAll` wiring to
   * figure out which panels need re-spawning after a restart.
   */
  getLiveHandleIds(): string[] {
    return Array.from(this.liveHandles.keys());
  }
}
