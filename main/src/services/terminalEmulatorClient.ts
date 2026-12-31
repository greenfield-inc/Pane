import {
  sameState,
  startTerminalEmulatorHost,
  type EmulatorHost,
  type EmulatorQuery,
  type EmulatorReply,
  type EmulatorRequest,
  type RestoreSnapshot,
  type ScreenState,
} from './terminalEmulatorHost';

interface EmulatorRecovery {
  /** The connection to use once this one's host died. */
  reconnect: () => TerminalEmulatorHostConnection;
  /** The terminal's kept output, read only when its host is replaced. */
  replay: () => string;
}

type Reply = ScreenState | RestoreSnapshot | string | null;

const EMPTY_STATE: ScreenState = { screenText: '', inputScreenText: '', ghostScreenText: '', isAlternateScreen: false, oscTitle: '', oscProgress: '', programStatus: null, scrollbackFull: false };
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

interface PendingRequest {
  resolve: (reply: Reply) => void;
  timer: NodeJS.Timeout;
}

/** Main-side end of an emulator host; one host serves many terminals. */
export class TerminalEmulatorHostConnection {
  private nextId = 1;
  private nextReq = 1;
  private closed = false;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly stateListeners = new Map<number, (state: ScreenState) => void>();
  private readonly queryListeners = new Map<number, () => void>();
  private readonly consoleQueryListeners = new Map<number, (answer: string) => void>();
  private readonly resumeListeners = new Map<number, (body: string) => void>();
  private readonly closeListeners = new Set<() => void>();

  constructor(
    private readonly host: EmulatorHost,
    private readonly requestTimeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS,
  ) {
    host.on('message', (message) => this.onMessage(message));
    host.once('error', (error) => {
      console.error('[TerminalEmulatorHost] emulator thread failed:', error);
      this.close();
    });
    host.once('exit', () => this.close());
    host.unref();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  createEmulator(cols: number, rows: number, recovery?: EmulatorRecovery): RemoteTerminalEmulator {
    return new RemoteTerminalEmulator(this, cols, rows, recovery);
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => { this.closeListeners.delete(listener); };
  }

  register(
    cols: number,
    rows: number,
    onState: (state: ScreenState) => void,
    onProgramStatusQuery: () => void,
    onProgramResume: (body: string) => void,
    onConsoleQuery: (answer: string) => void,
  ): number {
    const id = this.nextId++;
    this.stateListeners.set(id, onState);
    this.queryListeners.set(id, onProgramStatusQuery);
    this.consoleQueryListeners.set(id, onConsoleQuery);
    this.resumeListeners.set(id, onProgramResume);
    this.post({ op: 'create', id, cols, rows });
    return id;
  }

  post(message: Exclude<EmulatorRequest, { req: number }>): void {
    if (!this.closed) this.host.postMessage(message);
  }

  /** Screen state once every write sent so far has been parsed. */
  readState(id: number): Promise<ScreenState | null> {
    // SAFETY: the host answers 'state' with a ScreenState (or null).
    return this.request({ op: 'state', id }) as Promise<ScreenState | null>;
  }

  readRestore(id: number): Promise<RestoreSnapshot | null> {
    // SAFETY: the host answers 'restore' with a RestoreSnapshot (or null).
    return this.request({ op: 'restore', id }) as Promise<RestoreSnapshot | null>;
  }

  /** Rendered plain-text scrollback plus viewport, once every write sent so far has been parsed. */
  readScrollback(id: number, maxLines: number, joinWrapped?: boolean): Promise<string | null> {
    // SAFETY: the host answers 'scrollback' with a string (or null).
    return this.request({ op: 'scrollback', id, maxLines, joinWrapped }) as Promise<string | null>;
  }

  /** Drop the model; resolves to its final capture, scrollback included. */
  release(id: number): Promise<RestoreSnapshot | null> {
    this.stateListeners.delete(id);
    this.queryListeners.delete(id);
    this.consoleQueryListeners.delete(id);
    this.resumeListeners.delete(id);
    // SAFETY: the host answers 'dispose' with a RestoreSnapshot (or null).
    return this.request({ op: 'dispose', id }) as Promise<RestoreSnapshot | null>;
  }

  private request(query: EmulatorQuery): Promise<Reply> {
    if (this.closed) return Promise.resolve(null);
    const req = this.nextReq++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(req)) return;
        resolve(null);
      }, this.requestTimeoutMs);
      timer.unref?.();
      this.pending.set(req, { resolve, timer });
      this.host.postMessage({ ...query, req });
    });
  }

  private onMessage(message: EmulatorReply): void {
    if (message.op === 'screen') {
      this.stateListeners.get(message.id)?.(message.state);
      return;
    }
    if (message.op === 'programStatusQuery') {
      this.queryListeners.get(message.id)?.();
      return;
    }
    if (message.op === 'consoleQuery') {
      this.consoleQueryListeners.get(message.id)?.(message.answer);
      return;
    }
    if (message.op === 'programResume') {
      this.resumeListeners.get(message.id)?.(message.body);
      return;
    }
    const entry = this.pending.get(message.req);
    if (!entry) return;
    this.pending.delete(message.req);
    clearTimeout(entry.timer);
    if (message.op === 'scrollbackReply') this.stateListeners.get(message.id)?.(message.state);
    entry.resolve(message.op === 'scrollbackReply' ? message.text : message.state);
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    this.pending.clear();
    this.stateListeners.clear();
    this.queryListeners.clear();
    this.consoleQueryListeners.clear();
    this.resumeListeners.clear();
    const listeners = [...this.closeListeners];
    this.closeListeners.clear();
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        console.error('[TerminalEmulatorHost] a terminal could not move to a new thread:', error);
      }
    }
  }
}

let sharedThread: TerminalEmulatorHostConnection | null = null;

/** The app's one emulator thread, started on first use and again if it dies. */
export function sharedEmulatorThread(): TerminalEmulatorHostConnection {
  if (!sharedThread || sharedThread.isClosed) {
    sharedThread = new TerminalEmulatorHostConnection(startTerminalEmulatorHost());
  }
  return sharedThread;
}

/**
 * Main-process handle to a TerminalStateEmulator that lives on an emulator
 * host. Writes are fire-and-forget; `state` is the last screen the host
 * reported (at most ~50 ms old), and `refresh()` / `restoreSnapshot()` wait
 * for every write sent so far to be parsed. If the host dies, reads settle to
 * the cached state and restore snapshots to null; a handle with a recovery then
 * moves to a new host and replays the terminal's kept output there.
 */
export class RemoteTerminalEmulator {
  private id: number;
  /** Output replayed on a new host is being parsed: what it asks was answered when it first arrived. */
  private replaying = false;
  private stopWatchingHost: (() => void) | undefined;
  private cached: ScreenState | RestoreSnapshot = EMPTY_STATE;
  /** Moves before anything that can change the model is sent, and when the host is replaced. */
  private revision = 0;
  /** The revision at which the last full restore was asked for: it holds everything sent up to then. */
  private restoredRevision = -1;
  private final: Promise<RestoreSnapshot | null> | null = null;
  /** Answers a program's `OSC 7501 ; ? ST` feature-detection query. */
  onProgramStatusQuery: (() => void) | undefined;
  /**
   * Receives this terminal's answer to each device-attributes, device-status
   * and cursor-position request, in the order the terminal printed them.
   */
  onConsoleQuery: ((answer: string) => void) | undefined;
  /** Receives the body of each OSC 7577 resume report the terminal printed. */
  onProgramResumeReport: ((body: string) => void) | undefined;

  constructor(private host: TerminalEmulatorHostConnection, private cols: number, private rows: number, private readonly recovery?: EmulatorRecovery) {
    this.id = this.register();
  }

  private register(): number {
    this.stopWatchingHost = this.host.onClose(() => this.recover());
    return this.host.register(this.cols, this.rows, (state) => {
      if (!sameState(this.cached, state)) this.cached = state;
    }, () => {
      if (!this.replaying) this.onProgramStatusQuery?.();
    }, (body) => {
      if (!this.replaying) this.onProgramResumeReport?.(body);
    }, (answer) => {
      if (!this.replaying) this.onConsoleQuery?.(answer);
    });
  }

  private recover(): void {
    // A host that died before it finished a replay may have died of it, so it is not tried again.
    if (!this.recovery || this.final || this.replaying) return;
    this.revision += 1;
    this.host = this.recovery.reconnect();
    this.id = this.register();
    this.replaying = true;
    this.write(this.recovery.replay());
    void this.host.readState(this.id).then((state) => {
      if (state) this.replaying = false;
    });
  }

  get state(): ScreenState {
    return this.cached;
  }

  /**
   * False while there is no model to ask: disposed, its host died, or a new
   * host is still reading the replay. Nothing then reaches `onProgramStatusQuery`, `onConsoleQuery` or `onProgramResumeReport`.
   */
  get isLive(): boolean {
    return !this.final && !this.host.isClosed && !this.replaying;
  }

  write(data: string): void {
    if (!data || this.final) return;
    this.revision += 1;
    this.host.post({ op: 'write', id: this.id, data });
  }

  resize(cols: number, rows: number): void {
    if (this.final) return;
    this.cols = cols;
    this.rows = rows;
    this.revision += 1;
    this.host.post({ op: 'resize', id: this.id, cols, rows });
  }

  clearScrollback(): void {
    if (this.final) return;
    this.revision += 1;
    this.host.post({ op: 'clear', id: this.id });
  }

  /**
   * See TerminalStateEmulator.dropProgramStatus. Until the host pushes the
   * records left, reads show none rather than the one being dropped.
   */
  dropProgramStatus(which: 'running' | 'finished'): void {
    if (this.final) return;
    this.revision += 1;
    this.host.post({ op: 'dropProgramStatus', id: this.id, which });
    const state = this.cached.programStatus?.state;
    const finished = state === 'done' || state === 'error';
    if (state && finished === (which === 'finished')) this.cached = { ...this.cached, programStatus: null };
  }

  async refresh(): Promise<ScreenState> {
    const state = await (this.final ?? this.host.readState(this.id));
    // The status poll uses screen identity to date the last change. Reading the composer on
    // every delivery retry must not keep an unchanged screen active.
    if (state && !sameState(this.cached, state)) this.cached = state;
    return this.cached;
  }

  /**
   * Showing a Pane reads this twice per terminal, and rebuilding it is the worker's costliest read.
   * While nothing was sent since the last full restore was asked for, that one is returned.
   * `PANE_REUSE_EMULATOR_RESTORE=0` asks the worker every time.
   */
  async restoreSnapshot(): Promise<RestoreSnapshot | null> {
    // Not the revision when the reply arrives: output sent while it was on its way is not in it.
    const { revision } = this;
    if (this.restoredRevision === revision && this.isLive && 'serialized' in this.cached
      && process.env.PANE_REUSE_EMULATOR_RESTORE !== '0') return this.cached;
    const snapshot = await (this.final ?? this.host.readRestore(this.id));
    if (snapshot) {
      this.cached = snapshot;
      this.restoredRevision = revision;
    }
    return snapshot;
  }

  /** Null once disposed, so callers fall back to persisted scrollback. */
  readScrollback(maxLines: number, joinWrapped?: boolean): Promise<string | null> {
    return this.final ? Promise.resolve(null) : this.host.readScrollback(this.id, maxLines, joinWrapped);
  }

  /** Stop the model; later reads return its final capture, scrollback included. */
  dispose(): void {
    this.stopWatchingHost?.();
    this.final ??= this.host.release(this.id);
  }
}
