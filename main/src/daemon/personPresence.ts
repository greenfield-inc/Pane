/** A device that said "active" counts for this long, so one that goes silent counts as away. Computers repeat it every `ACTIVE_REPEAT_MS`. */
export const REPORT_LASTS_MS = 25_000;
export const ACTIVE_REPEAT_MS = 10_000;
/** A connection that drops without saying "away" has this long to come back, so a reconnect sends nothing. */
const RECONNECT_GRACE_MS = 5_000;
/** After Pane starts or this computer wakes, the person's other devices get this long to connect before silence means away. */
export const LISTEN_FIRST_MS = 30_000;

/**
 * Whether the person is at one of their devices, as far as this computer hears: its own keyboard and
 * mouse, the computers connected to it, and the Pane app in front on a phone. Phone alerts wait while
 * they are (`MobilePushSender`). Each device is active until a time on the wall clock, which moves on
 * while this computer sleeps, so nothing heard before a sleep still counts after it.
 */
export class PersonPresence {
  private readonly activeUntil = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wasActive = false;

  /** The device `key` is in use until `until`; a time already past says it is away. */
  set(key: string, until: number): void {
    if (until > Date.now()) this.activeUntil.set(key, until);
    else this.activeUntil.delete(key);
    this.follow();
  }

  /** Another computer said whether its person is there. */
  report(key: string, active: boolean): void {
    this.set(key, active ? Date.now() + REPORT_LASTS_MS : 0);
  }

  /** The device's connection closed. */
  disconnected(key: string): void {
    const until = this.activeUntil.get(key);
    if (until !== undefined) this.set(key, Math.min(until, Date.now() + RECONNECT_GRACE_MS));
  }

  /** Gives the person's other devices time to connect and say they are in use. */
  listenFirst(): void {
    this.set('listening', Date.now() + LISTEN_FIRST_MS);
  }

  isActive(): boolean {
    const now = Date.now();
    return [...this.activeUntil.values()].some(until => until > now);
  }

  /** Calls `listener` each time the person goes from active to away. */
  onAway(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private follow(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const active = this.isActive();
    const left = this.wasActive && !active;
    this.wasActive = active;
    if (active) {
      const last = Math.max(...this.activeUntil.values());
      // A phone in front has no end time; its connection closing says when.
      if (last !== Infinity) {
        this.timer = setTimeout(() => this.follow(), last - Date.now());
        this.timer.unref?.();
      }
    }
    if (left) for (const listener of [...this.listeners]) listener();
  }
}

export const personPresence = new PersonPresence();
