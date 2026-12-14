import { decodeUpdateIntent, type RemoteUpdateIntent } from './updateIntent';
import { REMOTE_DEDUPLICATED_CHANNELS, REMOTE_READ_CHANNELS, REMOTE_RESTORE_CHANNELS, REMOTE_SEND_ONCE_CHANNELS, REMOTE_STREAMLESS_CHANNELS, REMOTE_WRITES_BUSY_CODE } from './readChannels';
import { RecoveryCycle, STALE_STREAM_TIMEOUT_MS, backoffDelayMs, relayRecoveryCycle } from './recoveryCycle';
import { ConnectionLifecycle, scheduleWithGlobals, type RemoteSchedule } from './connectionLifecycle';
import type { ParsedSseEvent } from '../sseParser';
import {
  decodeRemoteDaemonEventEnvelope,
  decodeRemoteHeartbeatPayload,
  type RemoteDaemonEventEnvelope,
  type RemoteDaemonHeartbeatPayload,
  type RemotePaneConnectionProfile,
  type RemotePaneConnectionStatus,
} from '../types/remoteDaemon';
import { boundary, decodeBoundary, type JsonValue } from '../validation/boundaryDecoder';
import { RemoteInputQueue } from '../remoteInputQueue';
import { PaneError, paneErrorText } from '../paneError';

// Structural fetch types, so browser fetch, Node fetch and `expo/fetch` all fit.
interface RemoteFetchInit {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  cache?: 'no-store';
}

interface RemoteByteStreamReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  releaseLock(): void;
}

export interface RemoteFetchResponse {
  ok: boolean;
  status: number;
  body: { getReader(): RemoteByteStreamReader; cancel?(): Promise<void> } | null;
  json(): Promise<JsonValue>;
}

export type RemoteFetch = (url: string, init?: RemoteFetchInit) => Promise<RemoteFetchResponse>;

export interface RemoteRequestContext {
  baseUrl: string;
  token: string;
  runtimeId: string;
  clientLabel: string;
  /** This device's own name, such as the phone's; the host names answers from it. */
  deviceLabel?: string;
  /** Set on writes to a host that de-duplicates them; the transport sends it in the invoke body. */
  requestId?: string;
}

export interface RemoteEventStreamContext extends RemoteRequestContext {
  signal: AbortSignal;
  /** Call once the host accepted the stream. */
  onOpen(): void;
  onEvent(event: ParsedSseEvent): void;
}

/**
 * How requests carry credentials and how the event stream is read. The
 * stream promise settles when the stream ends or fails; it rejects with
 * `RemoteAuthError` when the host rejects the token.
 */
export interface RemoteDaemonTransport {
  invokeRequest(context: RemoteRequestContext, channel: string, args: unknown[]): {
    headers: Record<string, string>;
    body: string;
  };
  openEventStream(context: RemoteEventStreamContext): Promise<void>;
}

export type RemoteDaemonClientEvent =
  | { type: 'ready'; timestamp: string; computer?: { separate: boolean } }
  | { type: 'heartbeat'; payload: RemoteDaemonHeartbeatPayload }
  | { type: 'daemon-event'; payload: RemoteDaemonEventEnvelope };

export interface RemoteDaemonConnectionState {
  updateIntent?: RemoteUpdateIntent | null;
  status: RemotePaneConnectionStatus;
  lastError: string | null;
  lastSeenAt: string | null;
  /** How the last return from the background went, once it reconnected. */
  lastWake?: RemoteWakeTiming;
}

/** Tells a slow network apart from a slow host after a return from the background. */
export interface RemoteWakeTiming {
  wokeAt: string;
  /** Until the host first answered a probe or accepted the event stream. */
  firstAnswerMs: number | null;
  connectedMs: number;
  /** Health probes and event stream opens since the wake. */
  attempts: number;
  lastError: string | null;
}

export interface RemoteDaemonClientOptions {
  profile: RemotePaneConnectionProfile;
  transport: RemoteDaemonTransport;
  /** Stable per-install ID; see `getOrCreateRuntimeId`. */
  runtimeId: () => string | Promise<string>;
  clientLabel: string;
  /** This device's own name, such as the phone's; the host names answers from it. */
  deviceLabel?: string;
  fetch?: RemoteFetch;
  /**
   * Reconnect when the stream delivers nothing (the host sends a heartbeat
   * every 5 s) for this long. Defaults to `STALE_STREAM_TIMEOUT_MS`.
   */
  staleStreamTimeoutMs?: number;
  /**
   * Schedules the client's own timers (retry delays, reconnects, the stale-stream and recovery
   * deadlines). Defaults to the global `setTimeout`. A host that replaces the globals with timers
   * that stall while idle, as the Even Hub SDK does, passes timers that keep firing.
   */
  schedule?: RemoteSchedule;
}

/** The host rejected the connection code. Retrying cannot help. */
export class RemoteAuthError extends Error {
  override name = 'RemoteAuthError';

  /** The host's error code, such as `ERR_WORKSPACE_PASSWORD_REQUIRED`, when it sent one. */
  constructor(message: string, readonly code: string | null = null) {
    super(message);
  }
}

/** The host answered with an error that retrying cannot fix. */
export class RemoteRequestError extends Error {
  override name = 'RemoteRequestError';

  constructor(message: string, readonly status: number, readonly code: string | null) {
    super(message);
  }
}

/** A mutation failed in transit, so the host may or may not have applied it. */
export class RemoteUnconfirmedResultError extends Error {
  override name = 'RemoteUnconfirmedResultError';
}

const invokeResponseSchema = boundary.union(
  boundary.object({
    ok: boundary.literal(true),
    result: boundary.optional(boundary.json),
  }),
  boundary.object({
    ok: boundary.literal(false),
    error: boundary.optional(boundary.object({
      message: boundary.optional(boundary.string),
      code: boundary.optional(boundary.string),
      next: boundary.optional(boundary.string),
    })),
  }),
);

const HEALTH_CHECK_ATTEMPTS = 5;
const HEALTH_CHECK_ATTEMPT_TIMEOUT_MS = 8_000;
const PERMANENT_HEALTH_STATUSES = new Set([400, 404, 405, 410]);
/** Default per-attempt deadline for streamless bookkeeping channels so unreachable hosts never hang sign-out or background tasks. */
const STREAMLESS_ATTEMPT_TIMEOUT_MS = 15_000;
/** A request safe to repeat keeps retrying as long as an outage may last. */
const REQUEST_RETRY_BUDGET_MS = 300_000;
/** A restore that has not finished by then is treated as a broken connection. */
const RESTORE_TIMEOUT_MS = 30_000;
/** The heartbeat decides liveness; this many failed requests in a row with no answer between also reconnect. */
const MAX_FAILED_REQUESTS_IN_A_ROW = 3;
const RECONNECT_GAVE_UP_MESSAGE = 'Could not reconnect within five minutes. Your workspace is kept. Choose Retry now.';
/** A resent write's attempt with no answer by then is sent again; a repeat of a slow write waits for the first on the host. */
const RESENT_WRITE_ATTEMPT_TIMEOUT_MS = 30_000;
/**
 * A read's first attempt with no answer by then is sent again, so a socket that died in the
 * background fails fast. Each later attempt waits twice as long, up to a minute, so a read the
 * host takes long to answer (a large diff on a slow network) still gets through.
 */
const READ_ATTEMPT_TIMEOUT_MS = 15_000;
const READ_ATTEMPT_TIMEOUT_MAX_MS = 60_000;
/** Reads the host bills per call: no attempt deadline, so a slow one isn't sent again while the host still works on it. */
const BILLED_READS = new Set(['voice:finalize-streaming']);
/**
 * A tunnel such as Tailscale's takes a moment to come back after sleep, and a request sent before
 * it does may never answer. For the first seconds after a wake a fresh probe goes out every 250 ms,
 * so one leaves soon after the path returns; after that, probes follow the reconnect backoff.
 */
const WAKE_PROBE_INTERVAL_MS = 250;
const WAKE_PROBE_WINDOW_MS = 4_000;
const WAKE_PROBE_TIMEOUT_MS = 2_000;
/** Phones allow only a few connections per host; the stream and restore reads need the rest. */
const WAKE_PROBES_IN_FLIGHT = 2;

/** Platform-neutral client for a Pane daemon's HTTP + SSE API. */
export class RemoteDaemonClient {
  readonly profile: RemotePaneConnectionProfile;
  private readonly transport: RemoteDaemonTransport;
  private readonly fetch: RemoteFetch;
  private readonly clientLabel: string;
  private readonly deviceLabel: string | undefined;
  private readonly resolveRuntimeId: () => string | Promise<string>;
  private readonly staleStreamTimeoutMs: number | undefined;
  private runtimeId: string | null = null;
  private abortController: AbortController | null = null;
  private readonly lifecycle: ConnectionLifecycle;
  private readonly recovery: RecoveryCycle;
  private wakeProbes: AbortController | null = null;
  private wake: { wokeAt: number; firstAnswerAt: number | null; attempts: number; lastError: string | null } | null = null;
  private failedRequestsInARow = 0;
  /** From the host's last ready event: it runs a write once per request id, so writes may be resent. */
  private hostDeduplicates = false;
  private readonly requestIdPrefix = Math.random().toString(36).slice(2, 10);
  private nextRequestNumber = 0;
  /** Aborted when the connection drops, so resent writes stop waiting on a dead request. */
  private resendAttempts = new AbortController();
  private readonly schedule: RemoteSchedule;
  private streamController: AbortController | null = null;
  /** Whether the host has answered the current stream request. */
  private streamOpened = false;
  private restoreListeners = new Map<(signal: AbortSignal) => Promise<void>, string>();
  private eventListeners = new Set<(event: RemoteDaemonClientEvent) => void>();
  private statusListeners = new Set<(state: RemoteDaemonConnectionState) => void>();
  private readonly inputQueue = new RemoteInputQueue(
    (channel, args, signal) => this.invokeRequest(channel, args, signal),
    // Unanswered input counts as one failed request; only a run of them reconnects.
    () => this.noteFailedRequest('terminal input timed out'),
    () => this.hostDeduplicates,
  );
  private state: RemoteDaemonConnectionState = {
    status: 'local',
    lastError: null,
    lastSeenAt: null,
  };
  private lastNotifiedSeenAtMs = 0;

  constructor(options: RemoteDaemonClientOptions) {
    this.profile = options.profile;
    this.transport = options.transport;
    this.fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.clientLabel = options.clientLabel;
    this.deviceLabel = options.deviceLabel;
    this.resolveRuntimeId = options.runtimeId;
    this.staleStreamTimeoutMs = options.staleStreamTimeoutMs;
    this.schedule = options.schedule ?? scheduleWithGlobals;
    this.lifecycle = new ConnectionLifecycle(this.schedule);
    this.recovery = options.profile.relay ? relayRecoveryCycle() : new RecoveryCycle();
  }

  getState(): RemoteDaemonConnectionState {
    return { ...this.state };
  }

  onEvent(listener: (event: RemoteDaemonClientEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /**
   * Runs on every connect and reconnect once the event stream is open. The connection turns
   * `connected` when every listener's promise settles: a listener that must finish its reads first
   * awaits them, and one that only starts them (the phone's lists) returns at once.
   * Listeners start newest first: a screen registers after the app's own lists, so the screen in
   * view sends its reads before them and is not queued behind them for a connection.
   * `label` names the step in the timing logs.
   */
  onRestore(listener: (signal: AbortSignal) => Promise<void>, label = 'restore'): () => void {
    this.restoreListeners.set(listener, label);
    return () => this.restoreListeners.delete(listener);
  }

  onStatus(listener: (state: RemoteDaemonConnectionState) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.getState());
    return () => this.statusListeners.delete(listener);
  }

  /** Waits for the health check, then opens the event stream in the background. */
  async connect(): Promise<void> {
    this.lifecycle.connect();
    this.inputQueue.cancel(new Error('Remote Pane reconnecting; pending terminal input was discarded'));
    this.abortController?.abort();
    this.abortController = new AbortController();
    this.recovery.reset();
    this.setState({ status: 'connecting', lastError: null });
    this.armDeadline();

    const { signal } = this.abortController;
    try {
      await this.checkHealth(signal);
    } catch (error) {
      // Leave 'connecting' so callers can see the failure and try again.
      if (!signal.aborted) {
        if (error instanceof RemoteAuthError) this.stopRecovery(error.message);
        else this.scheduleReconnect(error instanceof Error ? error.message : String(error));
      }
      throw error;
    }
    // Backgrounded mid-handshake: `resume` opens the stream on return.
    if (!signal.aborted && this.lifecycle.active) void this.openEventStream(signal);
  }

  disconnect(): void {
    this.lifecycle.disconnect();
    this.stopWakeProbes();
    this.inputQueue.cancel(new Error('Remote Pane disconnected; pending terminal input was discarded'));
    this.abortController?.abort();
    this.abortController = null;
    this.streamController?.abort();
    this.recovery.reset();
    this.setState({ status: 'local', lastError: null });
  }

  suspend(): void {
    if (!this.lifecycle.suspend()) return;
    this.stopWakeProbes();
    this.lifecycle.clear('deadline');
    this.streamController?.abort();
    this.interruptWrites(new Error('The client went to sleep.'));
    this.setState({ status: 'reconnecting' });
  }

  /** Time asleep is not an outage: each return gets a fresh five minutes. */
  resume(): void {
    if (!this.lifecycle.resume()) return;
    this.recovery.reset();
    this.lifecycle.clear('deadline');
    this.wake = { wokeAt: Date.now(), firstAnswerAt: null, attempts: 0, lastError: null };
    this.retryNow();
    this.probeAfterWake();
  }

  /**
   * Probes the host until the event stream opens. The first answer proves the path works: a stream
   * attempt still waiting gets one more probe round trip to open, then is replaced as stuck.
   */
  private probeAfterWake(): void {
    const connection = this.abortController;
    if (!connection || connection.signal.aborted || this.state.status !== 'reconnecting') return;
    this.stopWakeProbes();
    const probes = new AbortController();
    this.wakeProbes = probes;
    const started = Date.now();
    // Past the quick window, continue from the backoff's 2 s step.
    let backoffAttempt = 2;
    let inFlight = 0;
    const live = () => !probes.signal.aborted && !connection.signal.aborted && connection === this.abortController;
    const probe = () => {
      if (!live() || this.state.status !== 'reconnecting') { probes.abort(); return; }
      this.schedule(probe, Date.now() - started < WAKE_PROBE_WINDOW_MS ? WAKE_PROBE_INTERVAL_MS : backoffDelayMs(backoffAttempt++));
      if (inFlight >= WAKE_PROBES_IN_FLIGHT) return;
      inFlight += 1;
      this.noteWakeAttempt();
      const attempt = abortSignalAny([probes.signal], this.schedule, WAKE_PROBE_TIMEOUT_MS);
      const sentAt = Date.now();
      this.fetch(this.endpoint('health'), { signal: attempt.signal, cache: 'no-store' }).then(response => {
        cancelResponseBody(response);
        if (!live() || !response.ok) return;
        probes.abort();
        this.noteWakeAnswer();
        this.lifecycle.clear('reconnect');
        const waiting = this.streamController;
        if (!waiting || waiting.signal.aborted) { void this.openEventStream(connection.signal); return; }
        this.schedule(() => {
          const stuck = waiting === this.streamController && !waiting.signal.aborted && !this.streamOpened;
          if (stuck && connection === this.abortController && !connection.signal.aborted) void this.openEventStream(connection.signal);
        }, Date.now() - sentAt);
      }, (error: Error) => {
        // Fetch implementations word a cancel differently; the timeout is what happened.
        if (this.wake && !probes.signal.aborted) {
          this.wake.lastError = attempt.signal?.aborted ? `No answer within ${WAKE_PROBE_TIMEOUT_MS / 1000} s` : error.message;
        }
      }).finally(() => { inFlight -= 1; attempt.done(); });
    };
    probe();
  }

  private stopWakeProbes(): void {
    this.wakeProbes?.abort();
    this.wakeProbes = null;
  }

  private noteWakeAttempt(): void {
    if (this.wake) this.wake.attempts += 1;
  }

  private noteWakeAnswer(): void {
    if (this.wake) this.wake.firstAnswerAt ??= Date.now();
  }

  /** Logs and returns how the wake in progress went, once it reconnected. */
  private finishWake(): Pick<RemoteDaemonConnectionState, 'lastWake'> {
    const { wake } = this;
    if (!wake) return {};
    this.wake = null;
    const now = Date.now();
    const lastWake: RemoteWakeTiming = {
      wokeAt: new Date(wake.wokeAt).toISOString(),
      firstAnswerMs: wake.firstAnswerAt === null ? null : wake.firstAnswerAt - wake.wokeAt,
      connectedMs: now - wake.wokeAt,
      attempts: wake.attempts,
      lastError: wake.lastError,
    };
    console.info(`[remote] wake at ${lastWake.wokeAt}: first answer ${lastWake.firstAnswerMs ?? '-'} ms, connected ${lastWake.connectedMs} ms, ${lastWake.attempts} attempts${lastWake.lastError ? `, last error: ${lastWake.lastError}` : ''}`);
    return { lastWake };
  }

  retryNow(): void {
    if (this.lifecycle.phase === 'suspended') return;
    if (this.state.status === 'error' || this.state.status === 'local') { void this.connect().catch(() => {}); return; }
    // Already on its way; keep its deadline armed so it cannot hang forever.
    if (this.state.status === 'restoring' || this.state.status === 'connecting') { this.armDeadline(); return; }
    this.lifecycle.clear('reconnect');
    this.streamController?.abort();
    this.armDeadline();
    if (this.abortController && !this.abortController.signal.aborted) void this.openEventStream(this.abortController.signal);
  }

  /**
   * Resolves once the workspace is connected, or rejects after `timeoutMs`. A screen that lets
   * the person act while the connection comes back waits here, then sends the action once.
   */
  async whenConnected(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    try {
      await this.waitUntilConnected(deadline);
    } catch (error) {
      const why = Date.now() >= deadline
        ? `${this.profile.label} did not reconnect within ${Math.round(timeoutMs / 1000)} s`
        : `${this.profile.label} is not connected (${error instanceof Error ? error.message : String(error)})`;
      throw new PaneError('ERR_REMOTE_NOT_CONNECTED', `${why}, so nothing was sent.`, 'Send it again once it reconnects.');
    }
  }

  async invoke<T = unknown>(channel: string, args: unknown[] = [], options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<T> {
    if (options?.timeoutMs !== undefined || options?.signal !== undefined) {
      return this.invokeRequest<T>(channel, args, options.signal, options.timeoutMs);
    }
    // SAFETY: The named IPC/API channel contract establishes this response payload type.
    return this.inputQueue.invoke(channel, args) as Promise<T>;
  }

  /**
   * Sends one action now or not at all, as REMOTE_SEND_ONCE_CHANNELS are sent: refused while the
   * host is away, never resent, and given up on after `timeoutMs`. For what a person presses or says
   * at what they see, which must not reach what shows there later.
   */
  async invokeOnce<T = unknown>(channel: string, args: unknown[], { timeoutMs }: { timeoutMs: number }): Promise<T> {
    return this.invokeRequest<T>(channel, args, undefined, timeoutMs, true);
  }

  /**
   * Sends one reviewed read, connected or not, and fails once `timeoutMs` passes without an answer.
   * It never retries: a caller that polls several hosts retries on its next poll, so one slow or
   * offline host never holds up the others.
   */
  async read<T = unknown>(channel: string, args: unknown[], { timeoutMs }: { timeoutMs: number }): Promise<T> {
    if (!REMOTE_READ_CHANNELS.has(channel)) {
      throw new PaneError('ERR_REMOTE_NOT_A_READ', `"${channel}" changes the host, so it can't be sent as a timed read. Nothing was sent.`, 'Send it through invoke on a connected client.');
    }
    return this.invokeRequest<T>(channel, args, undefined, timeoutMs);
  }

  private async invokeRequest<T = unknown>(channel: string, args: unknown[], inputSignal?: AbortSignal, attemptTimeoutMs?: number, once = REMOTE_SEND_ONCE_CHANNELS.has(channel)): Promise<T> {
    const deduplicated = REMOTE_DEDUPLICATED_CHANNELS.has(channel);
    const mutation = !REMOTE_READ_CHANNELS.has(channel) && !REMOTE_RESTORE_CHANNELS.has(channel) && !REMOTE_STREAMLESS_CHANNELS.has(channel) && !deduplicated;
    // A host that runs each id once makes every write safe to resend, so a write waits out a drop.
    // One issued while restoring is still refused: restore steps rely on that.
    // What is sent once never waits out a drop (invokeOnce, REMOTE_SEND_ONCE_CHANNELS).
    const requestId = ((mutation && !once) || deduplicated) && this.hostDeduplicates && this.state.status !== 'restoring'
      ? `${this.requestIdPrefix}:${(this.nextRequestNumber++).toString(36)}`
      : undefined;
    if (this.state.status !== 'connected' && (mutation || deduplicated) && !requestId) {
      throw new PaneError('ERR_REMOTE_OFFLINE', 'The action was not sent while the workspace is disconnected or restoring.', 'Wait for restoration before submitting it.');
    }
    let lastError: Error | null = null;
    let dispatched = false;
    let lostInTransit = false;
    let connection = this.abortController;
    const stream = this.streamController;
    const signal = inputSignal ?? connection?.signal;
    const retryableRead = REMOTE_READ_CHANNELS.has(channel);
    const streamless = REMOTE_STREAMLESS_CHANNELS.has(channel);
    const deadlinedRead = retryableRead && !BILLED_READS.has(channel);
    // Reads and de-duplicated writes retry with backoff; heartbeats, not their failures, decide liveness.
    // A timed read is sent once: its caller polls again.
    const retries = attemptTimeoutMs === undefined && (retryableRead || deduplicated || requestId !== undefined);
    const effectiveAttemptTimeoutMs = attemptTimeoutMs ?? (streamless ? STREAMLESS_ATTEMPT_TIMEOUT_MS : undefined);
    let timedOut = false;
    /** The deadline the last read attempt ran out of, or 0. */
    let readDeadlineMs = 0;
    const started = Date.now();
    for (let attempt = 0; ; attempt += 1) {
      let attemptSignal: LinkedSignal = { signal, done: () => {} };
      try {
        if (requestId !== undefined) {
          await this.waitUntilConnected(started + REQUEST_RETRY_BUDGET_MS, signal);
          if (!this.hostDeduplicates) {
            // The host came back without de-duplication: resending is no longer safe.
            if (!dispatched) throw new PaneError('ERR_REMOTE_OFFLINE', 'The action was not sent: the host that came back cannot take a resent action safely.', 'Send it again now that the workspace is connected.');
            break;
          }
          attemptSignal = abortSignalAny([signal, this.resendAttempts.signal], this.schedule, RESENT_WRITE_ATTEMPT_TIMEOUT_MS);
        } else if (effectiveAttemptTimeoutMs !== undefined) {
          attemptSignal = abortSignalAny([signal], this.schedule, effectiveAttemptTimeoutMs);
        } else if (deadlinedRead) {
          attemptSignal = abortSignalAny([signal], this.schedule, Math.min(READ_ATTEMPT_TIMEOUT_MS * 2 ** attempt, READ_ATTEMPT_TIMEOUT_MAX_MS));
        }
        const context = await this.requestContext();
        // A read sent before the first connection (a screen mounting) goes out on that connection.
        connection ??= this.abortController;
        if (requestId !== undefined) context.requestId = requestId;
        const { headers, body } = this.transport.invokeRequest(context, channel, args);
        const request: RemoteFetchInit = { method: 'POST', headers, body };
        if (attemptSignal.signal) {
          request.signal = attemptSignal.signal;
        }

        if (mutation && !requestId && (this.state.status !== 'connected' || stream !== this.streamController || stream?.signal.aborted || connection !== this.abortController)) {
          throw new PaneError('ERR_REMOTE_OFFLINE', 'The action was not sent because the connection changed before dispatch.', 'Wait for restoration before submitting it.');
        }
        if (signal?.aborted || connection !== this.abortController || connection?.signal.aborted) throw createAbortError();
        dispatched = true;
        const response = await this.fetch(this.endpoint('invoke'), request);

        const payload = decodeInvokeResponse(await response.json().catch((cause: Error) => {
          if (isAuthFailureResponse(response.status)) {
            throw new RemoteAuthError(getRemoteAuthFailureMessage());
          }
          throw cause;
        }));
        // The host answered, so the connection works.
        this.failedRequestsInARow = 0;
        if (signal?.aborted || connection !== this.abortController || connection?.signal.aborted) throw createAbortError();
        const failure = payload?.ok === false ? payload.error : undefined;
        if (isAuthFailureResponse(response.status)) {
          throw new RemoteAuthError(getRemoteAuthFailureMessage(failure?.message, failure?.code), failure?.code ?? null);
        }
        if (response.ok && payload?.ok) {
          // SAFETY: The named IPC/API channel contract establishes this response payload type.
          return payload.result as T;
        }

        const message = payload?.ok
          ? `Remote request failed with ${response.status}`
          : paneErrorText({ message: failure?.message ?? 'Remote request failed', next: failure?.next });
        // A de-duplicating host's own error envelope is the write's answer; a repeat would replay it. So is one to invokeOnce, which never repeats.
        if (!isRetryableResponse(response.status) || ((requestId !== undefined || (once && attemptTimeoutMs !== undefined)) && payload?.ok === false && failure?.code !== REMOTE_WRITES_BUSY_CODE)) {
          throw new RemoteRequestError(message, response.status, failure?.code ?? null);
        }
        lastError = new Error(message);
      } catch (error) {
        if (error instanceof RecoveryEndedError) {
          if (!dispatched) throw new PaneError('ERR_REMOTE_OFFLINE', `The action was not sent. ${error.message}`, 'Send it again once the workspace reconnects.');
          break;
        }
        if (!dispatched && error instanceof PaneError && error.code === 'ERR_REMOTE_OFFLINE') throw error;
        if (error instanceof RemoteAuthError) this.stopRecovery(error.message);
        if (error instanceof RemoteAuthError || error instanceof RemoteRequestError) throw error;
        if (signal?.aborted || connection !== this.abortController || connection?.signal.aborted) {
          if (!retryableRead && dispatched) { lastError = error instanceof Error ? error : new Error('Connection changed'); break; }
          throw error;
        }
        lastError = error instanceof Error ? error : new Error('Remote request failed');
        lostInTransit = true;
        timedOut = effectiveAttemptTimeoutMs !== undefined && attemptSignal.signal?.aborted === true;
        readDeadlineMs = deadlinedRead && attemptSignal.signal?.aborted === true
          ? Math.min(READ_ATTEMPT_TIMEOUT_MS * 2 ** attempt, READ_ATTEMPT_TIMEOUT_MAX_MS)
          : 0;
      } finally {
        attemptSignal.done();
      }

      const wait = backoffDelayMs(attempt);
      if (!retries || Date.now() - started + wait > REQUEST_RETRY_BUDGET_MS) break;
      await delay(this.schedule, wait, signal);
    }

    // One failed request fails only itself while heartbeats arrive.
    if (lostInTransit && !retries && attemptTimeoutMs === undefined && !signal?.aborted && connection === this.abortController && !connection?.signal.aborted) {
      this.noteFailedRequest(lastError?.message ?? 'no response');
    }
    if (timedOut || readDeadlineMs > 0) {
      const timeoutSeconds = Math.round((effectiveAttemptTimeoutMs ?? readDeadlineMs) / 1000);
      if (retryableRead) {
        throw new PaneError(
          'ERR_REMOTE_READ_TIMEOUT',
          `${this.profile.label} did not answer within ${timeoutSeconds} s. Nothing changed there.`,
          'Check that Pane is open on it and that this device can reach it; the next refresh tries again.',
        );
      }
      throw new RemoteUnconfirmedResultError(
        `Delivery unknown: ${this.profile.label} did not answer within ${timeoutSeconds} s. ` +
        'The request may have reached the host, but its result could not be confirmed. ' +
        'Check the current state before trying again.',
      );
    }
    if (requestId !== undefined) {
      // Well short of the five minutes (the last wait is up to 30 s): the person changed computers, or the connection closed.
      const stopped = Date.now() - started < REQUEST_RETRY_BUDGET_MS - 30_000;
      throw new RemoteUnconfirmedResultError(
        (stopped
          ? `Delivery unknown: the connection to ${this.profile.label} ended before it confirmed this action. `
          : 'Delivery unknown: Pane resent this action for up to five minutes, but the host never confirmed it. ') +
        'Check the current state before trying again.' +
        (lastError && lastError.name !== 'AbortError' ? ` (${lastError.message})` : ''),
      );
    }
    if (!retryableRead) {
      throw new RemoteUnconfirmedResultError(
        // The prefix lets text-only error boundaries tell unknown delivery apart (frontend remoteFailure.ts).
        'Delivery unknown: the remote action may have completed, but its result could not be confirmed. ' +
        'Check the current state before trying again.' +
        (lastError ? ` (${lastError.message})` : ''),
      );
    }
    throw lastError ?? new Error('Remote request failed');
  }

  private async requestContext(): Promise<RemoteRequestContext> {
    const context: RemoteRequestContext = {
      baseUrl: this.profile.baseUrl,
      token: this.profile.token,
      runtimeId: this.runtimeId ??= await this.resolveRuntimeId(),
      clientLabel: this.clientLabel,
    };
    if (this.deviceLabel) context.deviceLabel = this.deviceLabel;
    return context;
  }

  private async checkHealth(signal: AbortSignal): Promise<void> {
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= HEALTH_CHECK_ATTEMPTS; attempt += 1) {
      const attemptSignal = abortSignalAny([signal], this.schedule, HEALTH_CHECK_ATTEMPT_TIMEOUT_MS);
      try {
        const response = await this.fetch(this.endpoint('health'), { signal: attemptSignal.signal, cache: 'no-store' });
        cancelResponseBody(response);
        if (isAuthFailureResponse(response.status)) throw new RemoteAuthError(getRemoteAuthFailureMessage());
        if (response.ok) {
          return;
        }
        if (PERMANENT_HEALTH_STATUSES.has(response.status)) {
          throw new RemoteRequestError(`Remote health check failed with ${response.status}`, response.status, null);
        }
        lastError = new Error(`Remote health check failed with ${response.status}`);
      } catch (error) {
        if (signal.aborted || error instanceof RemoteAuthError || error instanceof RemoteRequestError) {
          throw error;
        }
        lastError = error instanceof Error ? error : new Error('Remote health check failed');
      } finally {
        attemptSignal.done();
      }

      if (attempt < HEALTH_CHECK_ATTEMPTS) {
        await delay(this.schedule, backoffDelayMs(attempt - 1), signal);
      }
    }

    throw lastError ?? new Error('Remote health check failed');
  }

  private async openEventStream(signal: AbortSignal): Promise<void> {
    // A stale stream is cut through its own controller, so pending invokes
    // on the connection signal survive the reconnect.
    if (signal.aborted) return;
    this.streamController?.abort();
    this.failedRequestsInARow = 0;
    const stream = new AbortController();
    this.streamController = stream;
    this.streamOpened = false;
    this.noteWakeAttempt();
    let ready = false;
    const abortStream = () => stream.abort();
    signal.addEventListener('abort', abortStream, { once: true });
    const armStaleTimer = () => {
      // A stream replaced while it waited (for the runtime id, say) leaves the timer to the newer one.
      if (stream.signal.aborted) return;
      this.lifecycle.arm('heartbeat', () => {
        if (stream.signal.aborted) return;
        stream.abort();
        this.scheduleReconnect('Remote event stream stopped responding');
      }, this.staleStreamTimeoutMs ?? STALE_STREAM_TIMEOUT_MS);
    };

    try {
      const context = await this.requestContext();
      // Armed before the request too, so a fetch that hangs before headers is cut.
      armStaleTimer();
      await this.transport.openEventStream({
        ...context,
        signal: stream.signal,
        onOpen: () => {
          if (stream.signal.aborted) return;
          this.streamOpened = true;
          armStaleTimer();
          this.stopWakeProbes();
          this.noteWakeAnswer();
          // HTTP acceptance is not restoration; wait for the ready event.
        },
        onEvent: (event) => {
          if (stream.signal.aborted) return;
          armStaleTimer();
          if (event.event === 'ready') {
            if (ready) return;
            ready = true;
            this.setState({ status: 'restoring', lastError: null });
            this.handleSseEvent(event);
            void this.restore(stream.signal).then(() => {
              if (stream.signal.aborted || signal.aborted) return;
              this.recovery.reset();
              this.lifecycle.clear('deadline');
              this.setState({ status: 'connected', lastError: null, ...this.finishWake() });
              if (this.state.updateIntent) this.setState({ updateIntent: null });
            }, error => {
              if (!stream.signal.aborted && !signal.aborted) this.scheduleReconnect(error instanceof Error ? error.message : 'Workspace restoration failed');
            });
          } else this.handleSseEvent(event);
        },
      });

      if (!stream.signal.aborted) {
        throw new Error('Remote event stream ended');
      }
    } catch (error) {
      if (stream.signal.aborted) {
        return;
      }

      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof RemoteAuthError) {
        this.stopRecovery(message);
        return;
      }

      this.scheduleReconnect(message);
    } finally {
      // A newer stream has armed its own by now.
      if (this.streamController === stream) this.lifecycle.clear('heartbeat');
      signal.removeEventListener('abort', abortStream);
      stream.abort();
    }
  }

  /** Runs every restore listener, newest first, timing each, and fails if they outlast `RESTORE_TIMEOUT_MS`. */
  private async restore(signal: AbortSignal): Promise<void> {
    const started = Date.now();
    const pending = new Set<string>();
    const steps = [...this.restoreListeners].reverse().map(async ([listener, label]) => {
      pending.add(label);
      await listener(signal);
      pending.delete(label);
      console.info(`[remote] restore step ${label} took ${Date.now() - started} ms`);
    });
    let expire!: (error: Error) => void;
    const timeout = new Promise<never>((_, reject) => { expire = reject; });
    const timer = this.schedule(() => expire(new Error(
      `Workspace restoration did not finish within ${RESTORE_TIMEOUT_MS / 1000} s (waiting on ${[...pending].join(', ')})`,
    )), RESTORE_TIMEOUT_MS);
    try {
      await Promise.race([Promise.all(steps), timeout]);
    } finally {
      timer.cancel();
    }
  }

  private handleSseEvent(event: ParsedSseEvent): void {
    if (event.event === 'heartbeat') {
      const payload = decodeRemoteHeartbeatPayload(JSON.parse(event.data));
      this.setState({ lastSeenAt: payload.timestamp });
      this.emitEvent({ type: 'heartbeat', payload });
      return;
    }

    if (event.event === 'daemon-event') {
      const payload = decodeRemoteDaemonEventEnvelope(JSON.parse(event.data));
      const updateIntent = payload.channel === 'remote:update-intent' ? decodeUpdateIntent(payload.args[0]) : undefined;
      this.setState({ lastSeenAt: payload.timestamp });
      if (updateIntent) this.setState({ updateIntent });
      this.emitEvent({ type: 'daemon-event', payload });
      return;
    }

    if (event.event === 'ready') {
      this.hostDeduplicates = readyDeduplicatesRequestIds(event.data);
      const now = new Date().toISOString();
      this.setState({ lastSeenAt: now });
      const computer = readyComputerReport(event.data);
      this.emitEvent(computer ? { type: 'ready', timestamp: now, computer } : { type: 'ready', timestamp: now });
    }
  }

  private armDeadline(): void {
    if (this.lifecycle.isArmed('deadline') || !Number.isFinite(this.recovery.remainingMs)) return;
    this.lifecycle.arm('deadline', () => this.stopRecovery(RECONNECT_GAVE_UP_MESSAGE), this.recovery.remainingMs);
  }

  private stopRecovery(message: string): void {
    this.lifecycle.stop();
    // State first, so writes waiting for the connection learn why it ended before their signal aborts.
    this.setState({ status: 'error', lastError: message });
    this.interruptWrites(new Error(message));
    this.abortController?.abort();
    this.streamController?.abort();
  }

  /** Writes a de-duplicating host answers once are resent after the drop; without it, queued input fails. */
  private interruptWrites(error: Error): void {
    this.resendAttempts.abort();
    this.resendAttempts = new AbortController();
    if (!this.hostDeduplicates) this.inputQueue.cancel(error);
  }

  /**
   * Resolves once connected and before `deadline`; rejects with `RecoveryEndedError` when reconnecting
   * gave up, the client disconnected, or the deadline passed. The deadline is checked again at the
   * moment the connection returns, since time asleep passes it without any timer firing.
   */
  private waitUntilConnected(deadline: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let stop = () => {};
      const settle = (state: RemoteDaemonConnectionState): boolean => {
        if (Date.now() >= deadline) reject(new RecoveryEndedError('The connection did not come back within five minutes.'));
        else if (state.status === 'connected') resolve();
        else if (state.status === 'error' || state.status === 'local') reject(new RecoveryEndedError(state.lastError ?? 'The workspace disconnected.'));
        else return false;
        stop();
        return true;
      };
      if (settle(this.state)) return;
      if (signal?.aborted) { reject(createAbortError()); return; }
      const onAbort = () => { stop(); reject(createAbortError()); };
      const listener = (state: RemoteDaemonConnectionState) => { settle(state); };
      const timer = this.schedule(() => settle(this.state), deadline - Date.now());
      this.statusListeners.add(listener);
      signal?.addEventListener('abort', onAbort, { once: true });
      stop = () => {
        timer.cancel();
        this.statusListeners.delete(listener);
        signal?.removeEventListener('abort', onAbort);
      };
    });
  }

  private noteFailedRequest(reason: string): void {
    this.failedRequestsInARow += 1;
    if (this.failedRequestsInARow < MAX_FAILED_REQUESTS_IN_A_ROW) return;
    this.scheduleReconnect(`${MAX_FAILED_REQUESTS_IN_A_ROW} requests in a row failed: ${reason}`);
  }

  private scheduleReconnect(message: string): void {
    if (!this.lifecycle.active || this.lifecycle.isArmed('reconnect') || !this.abortController || this.abortController.signal.aborted) return;
    if (this.wake) this.wake.lastError = message;
    this.streamController?.abort();
    this.interruptWrites(new RemoteUnconfirmedResultError('Delivery unknown: input may have reached the host. Check it before trying again.'));
    this.armDeadline();
    const delayMs = this.recovery.nextDelay();
    if (delayMs === null) {
      this.stopRecovery(RECONNECT_GAVE_UP_MESSAGE);
      return;
    }
    this.setState({ status: 'reconnecting', lastError: message });
    this.lifecycle.arm('reconnect', () => {
      if (!this.abortController || this.abortController.signal.aborted) return;
      if (!this.recovery.remainingMs) { this.stopRecovery(RECONNECT_GAVE_UP_MESSAGE); return; }
      void this.openEventStream(this.abortController.signal);
    }, delayMs);
  }

  private endpoint(path: 'health' | 'invoke'): string {
    return `${this.profile.baseUrl}/${path}`;
  }

  private emitEvent(event: RemoteDaemonClientEvent): void {
    for (const listener of this.eventListeners) {
      listener(event);
    }
  }

  private setState(update: Partial<RemoteDaemonConnectionState>): void {
    const previous = this.state;
    const next: RemoteDaemonConnectionState = { ...previous, ...update };
    this.state = next;
    if (next.status !== previous.status) {
      console.info(`[remote] ${new Date().toISOString()} ${previous.status} -> ${next.status}${next.lastError ? ` (${next.lastError})` : ''}`);
    }
    const nonSeenChanged = next.status !== previous.status
      || next.lastError !== previous.lastError
      || next.updateIntent !== previous.updateIntent
      || next.lastWake !== previous.lastWake;
    if (!nonSeenChanged) {
      if (next.lastSeenAt === previous.lastSeenAt) return;
      if (previous.lastSeenAt !== null && next.lastSeenAt !== null) {
        const nextMs = Date.parse(next.lastSeenAt);
        if (!Number.isNaN(nextMs) && Math.abs(nextMs - this.lastNotifiedSeenAtMs) < 5_000) {
          return;
        }
        if (!Number.isNaN(nextMs)) this.lastNotifiedSeenAtMs = nextMs;
      } else if (next.lastSeenAt !== null) {
        const nextMs = Date.parse(next.lastSeenAt);
        if (!Number.isNaN(nextMs)) this.lastNotifiedSeenAtMs = nextMs;
      }
    } else if (next.lastSeenAt !== null) {
      const nextMs = Date.parse(next.lastSeenAt);
      if (!Number.isNaN(nextMs)) this.lastNotifiedSeenAtMs = nextMs;
    }
    for (const listener of this.statusListeners) {
      listener(this.getState());
    }
  }
}

export function isAuthFailureResponse(status: number): boolean {
  return status === 401 || status === 403;
}

export function getRemoteAuthFailureMessage(serverMessage?: string, code?: string | null): string {
  // A codeless host explains itself (wrong login, password needed); no code is involved.
  // So does a host refusing one command to someone other than its owner.
  if ((code?.startsWith('ERR_WORKSPACE_') || code?.endsWith('_OWNER_REQUIRED')) && serverMessage) return serverMessage;
  const detail = serverMessage && serverMessage !== 'Remote request failed'
    ? ` (${serverMessage})`
    : '';
  return `This connection code is not accepted by the remote host${detail}. Create a new code in Pane Settings > Remote Access > Set Up Host, then reconnect.`;
}

/** Returns null for a body that is not an invoke envelope, such as a proxy's error page JSON. */
function decodeInvokeResponse(body: JsonValue) {
  try {
    return decodeBoundary(body, invokeResponseSchema);
  } catch {
    return null;
  }
}

/** Reconnecting gave up, or the client disconnected, while a write waited to be sent. */
class RecoveryEndedError extends Error {
  override name = 'RecoveryEndedError';
}

function readyDeduplicatesRequestIds(data: string): boolean {
  try {
    return decodeBoundary(JSON.parse(data), boundary.object({ deduplicatesRequestIds: boundary.optional(boundary.boolean) })).deduplicatesRequestIds === true;
  } catch {
    return false;
  }
}

/** What the ready event's `computer` report says about "Keep this computer separate"; nothing when a host sends no report. */
function readyComputerReport(data: string): { separate: boolean } | undefined {
  try {
    const decoded = decodeBoundary(JSON.parse(data), boundary.object({ computer: boundary.optional(boundary.object({ separate: boundary.optional(boundary.boolean) })) }));
    return decoded.computer ? { separate: decoded.computer.separate === true } : undefined;
  } catch {
    return undefined;
  }
}

/** A request's abort signal and the cleanup that releases what it listens to. */
interface LinkedSignal {
  signal: AbortSignal | undefined;
  done(): void;
}

/** One signal that aborts when any of `signals` does or `timeoutMs` passes; call `done` to release it. */
function abortSignalAny(signals: Array<AbortSignal | undefined>, schedule: RemoteSchedule, timeoutMs: number): LinkedSignal {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const live = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  for (const signal of live) {
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  }
  const timer = schedule(abort, timeoutMs);
  return {
    signal: controller.signal,
    done: () => {
      timer.cancel();
      for (const signal of live) signal.removeEventListener('abort', abort);
    },
  };
}

function cancelResponseBody(response: RemoteFetchResponse): void {
  void response.body?.cancel?.().catch(() => undefined);
}

function isRetryableResponse(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function createAbortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function delay(schedule: RemoteSchedule, ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise((resolve, reject) => {
    const timeout = schedule(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      timeout.cancel();
      reject(createAbortError());
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
