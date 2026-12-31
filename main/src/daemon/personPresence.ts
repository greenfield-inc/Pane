import type { PaneCommandValue } from './commandRegistry';

/** A computer that said "active" counts for this long, so one that goes silent counts as away. Computers repeat it every `ACTIVE_REPEAT_MS`. */
export const REPORT_LASTS_MS = 25_000;
export const ACTIVE_REPEAT_MS = 10_000;
/** A phone in front counts for this long after it connects or shows it is in use, because a phone that lost its network looks connected for many minutes. */
export const PHONE_LASTS_MS = 60_000;
/** A connection that drops without saying "away" has this long to come back, so a reconnect sends nothing. */
const RECONNECT_GRACE_MS = 5_000;
/** After Pane starts or this computer wakes, the person's other devices get this long to connect before silence means away. */
export const LISTEN_FIRST_MS = 30_000;

/** When a device stops counting, on both clocks: only the wall clock moves while this computer sleeps, and only the other can't be set back. */
interface ActiveUntil { wall: number; steady: number }

/**
 * Whether the person is at one of their devices, as far as this computer hears: its own keyboard and
 * mouse, the computers connected to it either way, and the Pane app in front on a phone. Phone alerts
 * wait while they are (`MobilePushSender`).
 */
export class PersonPresence {
  private readonly activeUntil = new Map<string, ActiveUntil>();
  /** Each connected device's newest connection. */
  private readonly connections = new Map<string, symbol>();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wasActive = false;

  /** The device `key` is in use for the next `ms`; 0 says it is away. */
  set(key: string, ms: number): void {
    if (ms > 0) this.activeUntil.set(key, { wall: Date.now() + ms, steady: performance.now() + ms });
    else this.activeUntil.delete(key);
    this.follow();
  }

  /** Another computer said whether its person is there. */
  report(key: string, active: boolean): void {
    this.set(key, active ? REPORT_LASTS_MS : 0);
  }

  /** The device opened a connection, which replaces its older ones. Returns what to call when this one closes. */
  connect(key: string): () => void {
    const connection = Symbol(key);
    this.connections.set(key, connection);
    return () => {
      // An older connection, dead for minutes before the system gave up on it, says nothing about the device now.
      if (this.connections.get(key) !== connection) return;
      this.connections.delete(key);
      this.disconnected(key);
    };
  }

  isConnected(key: string): boolean {
    return this.connections.has(key);
  }

  /** The device's connection closed. */
  disconnected(key: string): void {
    const until = this.activeUntil.get(key);
    if (until && msLeft(until) > RECONNECT_GRACE_MS) this.set(key, RECONNECT_GRACE_MS);
  }

  /** Gives the person's other devices time to connect and say they are in use. */
  listenFirst(): void {
    this.set('listening', LISTEN_FIRST_MS);
  }

  isActive(): boolean {
    return this.longestLeft() > 0;
  }

  /** Calls `listener` each time the person goes from active to away. */
  onAway(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private longestLeft(): number {
    return Math.max(0, ...[...this.activeUntil.values()].map(msLeft));
  }

  private follow(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const left = this.longestLeft();
    const active = left > 0;
    const leaves = this.wasActive && !active;
    this.wasActive = active;
    if (active) {
      this.timer = setTimeout(() => this.follow(), Math.ceil(left));
      this.timer.unref?.();
    }
    if (leaves) for (const listener of [...this.listeners]) listener();
  }
}

function msLeft(until: ActiveUntil): number {
  return Math.min(until.wall - Date.now(), until.steady - performance.now());
}

export const personPresence = new PersonPresence();

/** One of the person's computers that is told whether they are at this one. */
export interface ToldComputer { id: string; tell(active: boolean): Promise<PaneCommandValue> }

const connected = new Set<ToldComputer>();
const arrivals = new Set<() => void>();

/** The person's computers with a stream open to this one, over its paired or its Tailscale transport. */
export const connectedComputers = {
  /** Returns what to call when its stream closes. */
  add(computer: ToldComputer): () => void {
    connected.add(computer);
    for (const listener of arrivals) listener();
    return () => { connected.delete(computer); };
  },
  list(): ToldComputer[] {
    return [...connected];
  },
  /** Calls `listener` each time one connects. Returns the unsubscribe. */
  onArrive(listener: () => void): () => void {
    arrivals.add(listener);
    return () => { arrivals.delete(listener); };
  },
};
