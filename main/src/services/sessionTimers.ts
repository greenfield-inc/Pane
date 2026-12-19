import type { SessionLaterMessage } from '../../../shared/types/orchestrationSession';
import type { SessionTriggerRunner } from './sessionTriggers';

/** The longest the timer sleeps, so a computer that slept through a time catches up soon after it wakes. */
const MAX_SLEEP_MS = 60_000;
/** How soon a message the agent couldn't take yet is tried again. */
const RETRY_MS = 30_000;

export type LaterDelivery = 'delivered' | 'busy' | 'gone';

export interface SessionTimerHost {
  timers(): Array<{ id: string; name: string; snoozeUntil?: number; later: SessionLaterMessage[] }>;
  wake(sessionId: string): Promise<void>;
  settleLater(sessionId: string, id: string, outcome: 'sent' | 'due'): Promise<void>;
  /** Types the message into the Session's agent, starting it first when it is down. */
  deliver(sessionId: string, message: string): Promise<LaterDelivery>;
  onChanged(listener: () => void): () => void;
  now?: () => number;
  log?: (message: string, error?: Error) => void;
}

/**
 * Snooze, Send a message later and triggers, on the host that runs the Session (docs/SESSIONS.md). One timer
 * sleeps until the soonest snooze, message or trigger comes due, capped at a minute, and is re-armed whenever a
 * Session changes. A message the agent can't take yet (busy, or down and not starting) is kept, marked
 * due, and tried again every 30 seconds; a Session that went away drops it.
 */
export class SessionTimers {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private stopListening: (() => void) | null = null;
  private readonly retryAfter = new Map<string, number>();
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
      if (session.snoozeUntil !== undefined && session.snoozeUntil <= now) {
        await this.host.wake(session.id).catch((error: Error) => this.host.log?.(`[Snooze] Could not wake Session ${session.name}:`, error));
      }
    }
    // Read again: a wake adds its message to send now.
    for (const session of this.host.timers()) {
      for (const item of session.later) {
        if (Date.parse(item.at) > now || (this.retryAfter.get(item.id) ?? 0) > now) continue;
        let outcome: LaterDelivery;
        try {
          outcome = await this.host.deliver(session.id, item.message);
        } catch (error) {
          this.host.log?.(`[Send later] Could not send a message to Session ${session.name} yet:`, error instanceof Error ? error : new Error(String(error)));
          outcome = 'busy';
        }
        if (outcome === 'busy') {
          this.retryAfter.set(item.id, now + RETRY_MS);
          await this.host.settleLater(session.id, item.id, 'due');
          continue;
        }
        this.retryAfter.delete(item.id);
        if (outcome === 'gone') this.host.log?.(`[Send later] Session ${session.name} has no agent tab to send to; its message was dropped.`);
        await this.host.settleLater(session.id, item.id, 'sent');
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
    for (const session of this.host.timers()) {
      if (session.snoozeUntil !== undefined) soonest = Math.min(soonest, session.snoozeUntil);
      for (const item of session.later) soonest = Math.min(soonest, Math.max(Date.parse(item.at), this.retryAfter.get(item.id) ?? 0));
    }
    if (soonest === Infinity) return;
    this.timer = setTimeout(() => { void this.tick(); }, Math.min(MAX_SLEEP_MS, Math.max(0, soonest - now)));
    this.timer.unref?.();
  }
}
