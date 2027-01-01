import tls from 'tls';
import type { Duplex } from 'stream';
import { boundary, decodeOptionalBoundary, type BoundarySchema } from '../../../../shared/validation/boundaryDecoder';
import { signRelayChallenge, type ComputerKey } from './computerKey';
import type { ExternalAccountKey } from './computerCertificate';

export type RelayAgentState =
  | { status: 'connecting'; attempt: number; lastError: string | null }
  | { status: 'online'; region: string; domain: string }
  | { status: 'stopped' };

export interface RelayAgentOptions {
  /** `<region>.relay.<D>` (or a self-hosted relay's host). */
  relayHost: string;
  relayPort?: number;
  /** The address to dial when it differs from `relayHost` (tests, a relay reached by IP). */
  connectHost?: string;
  key: ComputerKey;
  displayName(): string;
  localAddresses(): string[];
  /** Extra CA certificates to trust (a development relay's own CA). */
  ca?: string | Buffer;
  /** A client's raw TLS stream, starting with its ClientHello. */
  onClient(stream: Duplex, peer: string): void;
  onState?(state: RelayAgentState): void;
  log?(line: string): void;
  /** Override the HTTP 101 upgrade and post-101 welcome timeouts (defaults to 15 s). */
  handshakeTimeoutMs?: number;
}

/** A string field, or undefined when it is absent or not a string. */
const text: BoundarySchema<string | undefined> = { decode: (current) => decodeOptionalBoundary(current.value, boundary.string) };

/** A frame from the relay (relay/PROTOCOL.md), with the fields the computer reads. */
const relayFrameSchema = boundary.object({
  t: boundary.string,
  req: text,
  nonce: text,
  id: text,
  region: text,
  domain: text,
  conn: text,
  peer: text,
  code: text,
  message: text,
  status: { decode: (current) => decodeOptionalBoundary(current.value, boundary.number) } satisfies BoundarySchema<number | undefined>,
  body: text,
  keyId: text,
  hmacKey: text,
  email: text,
});
type RelayFrame = ReturnType<typeof relayFrameSchema.decode>;

/** A request the relay refused, with its code (`throttled`, `unconfigured`, ...). */
export class RelayRequestError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'RelayRequestError';
  }
}

/** An alert as the computer builds it for the provider (relay/PROTOCOL.md, Alerts). */
export type RelayAlertPayload =
  | { platform: 'ios'; token: string; pushType: 'alert' | 'background'; collapseId?: string; payload: object }
  | { platform: 'android'; message: object };
/** `grant`: what the phone handed back from the relay's grant push for this computer and token. */
export type RelayAlert = RelayAlertPayload & { grant: string };

/** Asks the relay to push the phone a grant for this computer; `hostProfileId` tells the phone which computer it is for. */
export interface RelayGrantRequest { platform: 'ios' | 'android'; token: string; hostProfileId: string }

/** A request to the relay; its answer is an `ok` or `error` frame with the same `req`. */
type RelayRequest = { t: 'txt'; values: string[] } | { t: 'eab'; staging: boolean } | ({ t: 'alert' } & RelayAlert) | ({ t: 'grant' } & RelayGrantRequest);

/** A frame the computer sends to the relay (relay/PROTOCOL.md). */
type ComputerFrame =
  | { t: 'sleep' | 'ping' | 'pong' }
  | { t: 'local'; local: string[] }
  | { t: 'hello'; v: 1; spki: string; sig: string; local: string[]; name: string }
  | (RelayRequest & { req: string });

/** The relay answers each ping at once, so a link with no answer for SILENCE_TIMEOUT_MS is dead: noticed within about 10 s. */
const PING_INTERVAL_MS = 5_000;
const SILENCE_TIMEOUT_MS = 8_000;
const HANDSHAKE_TIMEOUT_MS = 15_000;
const MAX_FRAME_BYTES = 64 * 1024;
/**
 * Reconnect delays, each jittered down to half so computers spread out after a relay restart. The
 * first redial is almost immediate; the 10 s cap has every computer back well inside the 30 s
 * phones get to reconnect.
 */
const RETRY_MS = [250, 1_000, 2_000, 4_000, 8_000, 10_000];
/** After the relay refuses this computer (full, over its limits, blocked), wait this long before asking again. */
const REFUSED_RETRY_MS = 5 * 60_000;
const REFUSAL_CODES = new Set(['full', 'over-limit', 'blocked']);

/**
 * The computer's one outgoing control connection to its relay (relay/PROTOCOL.md): proves the
 * computer's key, then opens a data connection for each client the relay announces. Reconnects
 * with backoff up to 10 seconds and never gives up while running.
 */
export class RelayAgent {
  private control: tls.TLSSocket | null = null;
  private stopped = true;
  private generation = 0;
  private attempt = 0;
  /** Set when the relay refused this computer, so the next retry waits REFUSED_RETRY_MS. */
  private refused = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private handshakeTimer: NodeJS.Timeout | null = null;
  private lastHeard = 0;
  private lastTick = 0;
  private nextRequest = 1;
  private readonly requests = new Map<string, { resolve(frame: RelayFrame): void; reject(error: Error): void }>();
  private state: RelayAgentState = { status: 'stopped' };

  constructor(private readonly options: RelayAgentOptions) {}

  getState(): RelayAgentState {
    return this.state;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.teardown(new Error('Relay agent stopped'));
    this.setState({ status: 'stopped' });
  }

  /** Reconnects at once, as after waking from sleep or a network change. */
  reconnectNow(): void {
    if (this.stopped) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.teardown(new Error('Reconnecting'));
    this.connect();
  }

  /** Tells the relay the computer is going to sleep, so phones show "Asleep". */
  sleep(): void {
    this.send({ t: 'sleep' });
  }

  updateLocalAddresses(): void {
    this.send({ t: 'local', local: this.options.localAddresses() });
  }

  /** Sets the `_acme-challenge` TXT values for this computer's name. */
  async setAcmeTxt(values: string[]): Promise<void> {
    await this.request({ t: 'txt', values });
  }

  /**
   * A one-time Google Trust Services EAB key, minted by the relay for this computer (relay/PROTOCOL.md,
   * EAB keys): for its staging CA when `staging`, with the relay's contact email for the account.
   * The key is a secret: it is never logged.
   */
  async externalAccountKey(staging: boolean): Promise<ExternalAccountKey> {
    const answer = await this.request({ t: 'eab', staging });
    if (!answer.keyId || !answer.hmacKey) throw new Error('The relay answered without a Google Trust Services key.');
    return { keyId: answer.keyId, hmacKey: answer.hmacKey, email: answer.email };
  }

  /** Delivers a push alert with the Pane app's keys held by the relay (relay/PROTOCOL.md, Alerts). */
  async sendAlert(alert: RelayAlert): Promise<{ status: number; body: string }> {
    const answer = await this.request({ t: 'alert', ...alert });
    return { status: answer.status ?? 0, body: answer.body ?? '' };
  }

  /** Has the relay push the phone a grant for this computer, which the phone hands back with `mobile:push-grant`. */
  async requestGrant(request: RelayGrantRequest): Promise<{ status: number; body: string }> {
    const answer = await this.request({ t: 'grant', ...request });
    return { status: answer.status ?? 0, body: answer.body ?? '' };
  }

  isOnline(): boolean {
    return this.state.status === 'online';
  }

  /** Sends a request frame and waits for its `ok`. */
  request(frame: RelayRequest): Promise<RelayFrame> {
    if (this.state.status !== 'online') return Promise.reject(new Error('The relay is not connected yet.'));
    const req = String(this.nextRequest++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(req);
        reject(new RelayRequestError('timeout', 'The relay did not answer within 20 seconds.'));
      }, 20_000);
      this.requests.set(req, {
        resolve: (answer) => { clearTimeout(timer); resolve(answer); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.send({ ...frame, req });
    });
  }

  private setState(state: RelayAgentState): void {
    this.state = state;
    this.options.onState?.(state);
  }

  private connect(): void {
    const generation = this.generation;
    this.attempt += 1;
    this.setState({ status: 'connecting', attempt: this.attempt, lastError: this.state.status === 'connecting' ? this.state.lastError : null });
    let socket: tls.TLSSocket;
    upgrade(this.options, '/v1/agent')
      .then(({ stream }) => {
        socket = stream;
        if (this.stopped || generation !== this.generation) {
          socket.destroy();
          return;
        }
        this.control = socket;
        this.lastHeard = Date.now();
        this.startHandshakeTimer(socket);
        this.readFrames(socket);
        socket.on('close', () => this.onControlClosed(socket, 'The relay closed the connection.'));
        socket.on('error', (error) => this.onControlClosed(socket, error.message));
        socket.resume();
      })
      .catch((error: Error) => {
        if (generation === this.generation) this.scheduleRetry(error.message);
      });
  }

  private readFrames(socket: tls.TLSSocket): void {
    let buffered = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.lastHeard = Date.now();
      buffered += chunk;
      if (buffered.length > MAX_FRAME_BYTES && !buffered.includes('\n')) {
        socket.destroy(new Error('The relay sent a frame over 64 KiB.'));
        return;
      }
      let newline: number;
      while ((newline = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (!line) continue;
        let frame: RelayFrame | undefined;
        try {
          frame = decodeOptionalBoundary(JSON.parse(line), relayFrameSchema);
        } catch {
          continue;
        }
        if (this.control !== socket) return;
        if (frame) this.onFrame(frame);
      }
    });
  }

  private onFrame(frame: RelayFrame): void {
    switch (frame.t) {
      case 'challenge': {
        const nonce = frame.nonce ?? '';
        this.send({
          t: 'hello',
          v: 1,
          spki: this.options.key.spki.toString('base64url'),
          sig: signRelayChallenge(this.options.key, nonce).toString('base64url'),
          local: this.options.localAddresses(),
          name: this.options.displayName().slice(0, 60),
        });
        return;
      }
      case 'welcome':
        this.clearHandshakeTimer();
        this.attempt = 0;
        this.setState({ status: 'online', region: frame.region ?? '', domain: frame.domain ?? '' });
        this.options.log?.(`[relay] connected to ${this.options.relayHost} as ${String(frame.id)}`);
        this.startPings();
        return;
      case 'open':
        if (frame.conn !== undefined) this.openData(frame.conn, frame.peer ?? '');
        return;
      case 'ok':
        this.settle(frame, null);
        return;
      case 'error':
        if (frame.req !== undefined) this.settle(frame, new RelayRequestError(String(frame.code ?? 'error'), String(frame.message ?? frame.code ?? 'Relay error')));
        else {
          this.refused = REFUSAL_CODES.has(String(frame.code));
          this.control?.destroy(new Error(`The relay refused this computer: ${String(frame.message ?? frame.code)}`));
        }
        return;
      case 'ping':
        this.send({ t: 'pong' });
        return;
      case 'close':
        this.options.log?.(`[relay] the relay closed the connection: ${String(frame.code)} ${String(frame.message ?? '')}`);
        this.refused = REFUSAL_CODES.has(String(frame.code));
        this.control?.destroy(new Error(`The relay closed the connection (${String(frame.code)}).`));
        return;
      default:
    }
  }

  private settle(frame: RelayFrame, error: Error | null): void {
    const pending = this.requests.get(String(frame.req));
    if (!pending) return;
    this.requests.delete(String(frame.req));
    if (error) pending.reject(error);
    else pending.resolve(frame);
  }

  private openData(conn: string, peer: string): void {
    const generation = this.generation;
    upgrade(this.options, `/v1/data/${encodeURIComponent(conn)}`)
      .then(({ stream }) => {
        if (this.stopped || generation !== this.generation) {
          stream.destroy();
          return;
        }
        // Whoever takes the stream adds its own handling; a reset before then is not a crash.
        stream.on('error', (error) => this.options.log?.(`[relay] a client connection failed: ${error.message}`));
        this.options.onClient(stream, peer);
      })
      .catch((error: Error) => this.options.log?.(`[relay] could not open a data connection: ${error.message}`));
  }

  private startPings(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.lastTick = Date.now();
    this.pingTimer = setInterval(() => {
      const now = Date.now();
      // A late tick means this process was stalled (sleep, a debugger): the relay's answer may be
      // waiting unread, so the link gets one more ping before it is judged.
      if (now - this.lastTick > 2 * PING_INTERVAL_MS) this.lastHeard = now;
      this.lastTick = now;
      if (now - this.lastHeard > SILENCE_TIMEOUT_MS) {
        this.control?.destroy(new Error('The relay stopped answering.'));
        return;
      }
      this.send({ t: 'ping' });
    }, PING_INTERVAL_MS);
    this.pingTimer.unref();
  }

  private send(frame: ComputerFrame): void {
    if (this.control && !this.control.destroyed) this.control.write(`${JSON.stringify(frame)}\n`);
  }

  private onControlClosed(socket: tls.TLSSocket, reason: string): void {
    if (this.control !== socket) return;
    this.teardown(new Error(reason));
    this.scheduleRetry(reason);
  }

  private startHandshakeTimer(socket: tls.TLSSocket): void {
    this.clearHandshakeTimer();
    const timeoutMs = this.options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS;
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (this.control === socket) {
        socket.destroy(new Error(`${this.options.relayHost} did not complete the relay handshake within ${Math.round(timeoutMs / 1000)} seconds.`));
      }
    }, timeoutMs);
    this.handshakeTimer.unref();
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  private teardown(error: Error): void {
    this.generation++;
    this.clearHandshakeTimer();
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    for (const pending of this.requests.values()) pending.reject(error);
    this.requests.clear();
    const control = this.control;
    this.control = null;
    control?.destroy();
  }

  private scheduleRetry(reason: string): void {
    if (this.stopped || this.retryTimer) return;
    // `attempt` is 0 when a link that was online dropped: that redial gets the shortest delay.
    const delay = this.refused ? REFUSED_RETRY_MS : RETRY_MS[Math.min(Math.max(this.attempt, 1), RETRY_MS.length) - 1];
    this.refused = false;
    this.setState({ status: 'connecting', attempt: this.attempt, lastError: reason });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay * (0.5 + Math.random() * 0.5));
    this.retryTimer.unref();
  }
}

/** Opens TLS to the relay and performs the `pane-relay/1` upgrade on `path`. */
function upgrade(options: RelayAgentOptions, path: string): Promise<{ stream: tls.TLSSocket }> {
  return new Promise((resolve, reject) => {
    const timeoutMs = options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS;
    const socket = tls.connect({
      host: options.connectHost ?? options.relayHost,
      port: options.relayPort ?? 443,
      servername: options.relayHost,
      ca: options.ca ? [...tls.rootCertificates, options.ca.toString()] : undefined,
      ALPNProtocols: ['http/1.1'],
    });
    let settled = false;
    let head = Buffer.alloc(0);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('end', onClosedEarly);
      socket.off('close', onClosedEarly);
    };
    const rejectOnce = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      // Keep a no-op listener so late teardown errors from the destroyed TLS socket never become uncaught.
      socket.on('error', () => {});
      if (!socket.destroyed) socket.destroy();
      reject(error);
    };
    const resolveOnce = (stream: tls.TLSSocket) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ stream });
    };
    const timer = setTimeout(() => {
      rejectOnce(new Error(`${options.relayHost} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`));
    }, timeoutMs);
    timer.unref?.();
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end === -1) {
        if (head.length > 16 * 1024) {
          rejectOnce(new Error('The relay sent an oversized answer.'));
        }
        return;
      }
      const statusLine = head.subarray(0, head.indexOf('\r\n')).toString('latin1');
      if (!statusLine.startsWith('HTTP/1.1 101 ')) {
        rejectOnce(new Error(`The relay refused ${path.startsWith('/v1/data') ? 'a data connection' : 'this computer'}: ${statusLine}`));
        return;
      }
      // Paused, so nothing is emitted before the caller attaches its reader.
      socket.pause();
      const rest = head.subarray(end + 4);
      if (rest.length) socket.unshift(rest);
      resolveOnce(socket);
    };
    const onError = (error: Error) => {
      rejectOnce(error);
    };
    const onClosedEarly = () => {
      rejectOnce(new Error(`${options.relayHost} closed the connection before completing upgrade.`));
    };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('end', onClosedEarly);
    socket.once('close', onClosedEarly);
    socket.once('secureConnect', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: ${options.relayHost}\r\nUpgrade: pane-relay/1\r\nConnection: Upgrade\r\n\r\n`);
    });
  });
}
