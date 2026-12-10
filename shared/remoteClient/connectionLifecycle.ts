/** A scheduled callback that can be cancelled. */
export interface RemoteTimer {
  cancel(): void;
}

export type RemoteSchedule = (callback: () => void, ms: number) => RemoteTimer;

export function scheduleWithGlobals(callback: () => void, ms: number): RemoteTimer {
  const handle = setTimeout(callback, ms);
  return { cancel: () => clearTimeout(handle) };
}

/**
 * Where a connection to a host stands:
 * - `disconnected`: nobody asked for it yet, or `disconnect()` ended it. Only `connect()` leaves.
 * - `active`: connecting, connected or reconnecting; the client's status says which.
 * - `suspended`: this device sleeps. No stream, heartbeat or reconnect until `resume()`.
 * - `stopped`: reconnecting gave up, or the host refused the credential. Only `connect()` leaves.
 */
export type ConnectionPhase = 'disconnected' | 'active' | 'suspended' | 'stopped';

/**
 * `reconnect` opens the next stream attempt, `heartbeat` ends a stream the host went silent on,
 * and `deadline` gives up on an outage.
 */
type ConnectionTimer = 'reconnect' | 'heartbeat' | 'deadline';

/**
 * The phase of one connection and the timers that keep it alive, shared by the desktop client
 * (`RemotePaneClient`) and the phone and web client (`RemoteDaemonClient`). A timer is armed only
 * while the connection is active, and every change of phase cancels the timers the new phase must
 * not run, so no timer outlives the phase that armed it.
 */
export class ConnectionLifecycle {
  private current: ConnectionPhase;
  private readonly timers = new Map<ConnectionTimer, RemoteTimer>();

  constructor(private readonly schedule: RemoteSchedule = scheduleWithGlobals, initial: ConnectionPhase = 'disconnected') {
    this.current = initial;
  }

  get phase(): ConnectionPhase {
    return this.current;
  }

  get active(): boolean {
    return this.current === 'active';
  }

  /** A connect or a retry: from any phase, sleep and a stop included, the connection is active again. */
  connect(): void {
    this.enter('active');
  }

  /** From any phase. A later `resume()` then changes nothing. */
  disconnect(): void {
    this.enter('disconnected');
  }

  /** False, and nothing changes, unless the connection was active. The outage deadline keeps running; its owner decides. */
  suspend(): boolean {
    if (this.current !== 'active') return false;
    this.current = 'suspended';
    this.clear('reconnect');
    this.clear('heartbeat');
    return true;
  }

  /** False, and nothing changes, unless the connection was suspended. */
  resume(): boolean {
    if (this.current !== 'suspended') return false;
    this.current = 'active';
    return true;
  }

  /** False, and nothing changes, for a connection that was disconnected: it has no recovery to stop. */
  stop(): boolean {
    if (this.current === 'disconnected') return false;
    this.enter('stopped');
    return true;
  }

  /** Arms `timer`, replacing one already armed. False, and nothing is armed, unless the connection is active. */
  arm(timer: ConnectionTimer, callback: () => void, ms: number): boolean {
    if (this.current !== 'active') return false;
    this.clear(timer);
    this.timers.set(timer, this.schedule(() => {
      this.timers.delete(timer);
      callback();
    }, ms));
    return true;
  }

  isArmed(timer: ConnectionTimer): boolean {
    return this.timers.has(timer);
  }

  clear(timer: ConnectionTimer): void {
    this.timers.get(timer)?.cancel();
    this.timers.delete(timer);
  }

  private enter(phase: ConnectionPhase): void {
    this.current = phase;
    for (const timer of [...this.timers.keys()]) this.clear(timer);
  }
}
