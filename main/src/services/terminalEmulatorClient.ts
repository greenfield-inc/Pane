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

  createEmulator(cols: number, rows: number): RemoteTerminalEmulator {
    return new RemoteTerminalEmulator(this, cols, rows);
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
 * the cached state and restore snapshots to null.
 */
export class RemoteTerminalEmulator {
  private readonly id: number;
  private cached: ScreenState = EMPTY_STATE;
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

  constructor(private readonly host: TerminalEmulatorHostConnection, cols: number, rows: number) {
    this.id = host.register(cols, rows, (state) => {
      this.cached = state;
    }, () => this.onProgramStatusQuery?.(), (body) => this.onProgramResumeReport?.(body), (answer) => this.onConsoleQuery?.(answer));
  }

  get state(): ScreenState {
    return this.cached;
  }

  /**
   * False once the model is gone: disposed, or its host died. Nothing then
   * reaches `onProgramStatusQuery`, `onConsoleQuery` or `onProgramResumeReport`.
   */
  get isLive(): boolean {
    return !this.final && !this.host.isClosed;
  }

  write(data: string): void {
    if (data && !this.final) this.host.post({ op: 'write', id: this.id, data });
  }

  resize(cols: number, rows: number): void {
    if (!this.final) this.host.post({ op: 'resize', id: this.id, cols, rows });
  }

  clearScrollback(): void {
    if (!this.final) this.host.post({ op: 'clear', id: this.id });
  }

  /**
   * See TerminalStateEmulator.dropProgramStatus. Until the host pushes the
   * records left, reads show none rather than the one being dropped.
   */
  dropProgramStatus(which: 'running' | 'finished'): void {
    if (this.final) return;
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

  async restoreSnapshot(): Promise<RestoreSnapshot | null> {
    const snapshot = await (this.final ?? this.host.readRestore(this.id));
    if (snapshot) this.cached = snapshot;
    return snapshot;
  }

  /** Null once disposed, so callers fall back to persisted scrollback. */
  readScrollback(maxLines: number, joinWrapped?: boolean): Promise<string | null> {
    return this.final ? Promise.resolve(null) : this.host.readScrollback(this.id, maxLines, joinWrapped);
  }

  /** Stop the model; later reads return its final capture, scrollback included. */
  dispose(): void {
    this.final ??= this.host.release(this.id);
  }
}
