import type { SessionTriggerRunner } from './sessionTriggers';

/** The longest the timer sleeps, so a computer that slept through a time catches up soon after it wakes. */
const MAX_SLEEP_MS = 60_000;

export interface SessionTimerHost {
  timers(): Array<{ id: string; name: string; snoozeUntil: number }>;
  wake(sessionId: string): Promise<void>;
  onChanged(listener: () => void): () => void;
  now?: () => number;
  log?: (message: string, error?: Error) => void;
}

/**
 * Snooze and triggers, on the host that runs the Session (docs/SESSIONS.md). One timer sleeps until the
 * soonest snooze or trigger comes due, capped at a minute, and is re-armed whenever a Session changes. A
 * snooze's wake-up message becomes a trigger, so it goes out the way every trigger does.
 */
export class SessionTimers {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private stopListening: (() => void) | null = null;
  private readonly now: () => number;

  constructor(private readonly host: SessionTimerHost, private readonly triggers?: SessionTriggerRunner) {
    this.now = host.now ?? Date.now;
  }

  start(): void {
    this.stopListening = this.host.onChanged(() => this.arm());
    void this.tick();
  }

  stop(): void {
    this.stopListening?.();
    this.stopListening = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One pass: wake what is due and send what is due. */
  tick(): Promise<void> {
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = this.pass().finally(() => {
      this.running = null;
      if (this.rerun) {
        this.rerun = false;
        void this.tick();
      } else {
        this.arm();
      }
    });
    return this.running;
  }

  private async pass(): Promise<void> {
    const now = this.now();
    for (const session of this.host.timers()) {
      if (session.snoozeUntil <= now) {
        await this.host.wake(session.id).catch((error: Error) => this.host.log?.(`[Snooze] Could not wake Session ${session.name}:`, error));
      }
    }
    await this.triggers?.pass().catch((error: Error) => this.host.log?.('[Triggers] A pass failed:', error));
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.stopListening) return;
    const now = this.now();
    let soonest = this.triggers?.soonest() ?? Infinity;
    for (const session of this.host.timers()) soonest = Math.min(soonest, session.snoozeUntil);
    if (soonest === Infinity) return;
    this.timer = setTimeout(() => { void this.tick(); }, Math.min(MAX_SLEEP_MS, Math.max(0, soonest - now)));
    this.timer.unref?.();
  }
}
