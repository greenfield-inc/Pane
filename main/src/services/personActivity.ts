import { ACTIVE_REPEAT_MS, type PersonPresence, type ToldComputer } from '../daemon/personPresence';

/** Phone alerts wait until this long after the last key or mouse input. */
const AWAY_AFTER_SECONDS = 30;
const POLL_MS = 5_000;

export interface PersonActivityDeps {
  /** Seconds since the last input in any app, Infinity while the screen is locked or the system won't say. */
  idleSeconds(): number;
  presence: Pick<PersonPresence, 'set'>;
  /** The person's connected computers, whichever side connected. */
  computers(): ToldComputer[];
}

/**
 * Follows whether someone is using this computer, for its own phone alerts and for the person's other
 * computers', which are told only "active" or "away", and only about this computer: passing on what others
 * said would let two computers keep each other active. Desktop only: a headless Pane has nobody at it.
 */
export class PersonActivity {
  private readonly told = new Map<string, { active: boolean; at: number }>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private asleep = false;
  private quitting = false;
  /** Some Linux desktops always answer 0, which would hold every alert forever: 0 counts only once another number was read. */
  private idleWorks = false;

  constructor(private readonly deps: PersonActivityDeps) {}

  /** Reads the idle time now, tells whoever hasn't heard, and reads it again within 5 seconds. */
  check(): void {
    // The connections closing as Pane quits ask for a check too.
    if (this.quitting) return;
    if (this.timer) clearTimeout(this.timer);
    const idle = this.asleep ? Infinity : this.deps.idleSeconds();
    if (idle > 0 && Number.isFinite(idle)) this.idleWorks = true;
    const leftMs = this.idleWorks ? Math.max(0, (AWAY_AFTER_SECONDS - idle) * 1_000) : 0;
    this.deps.presence.set('this-computer', leftMs);
    this.tell(leftMs > 0);
    // Read again as the 30 seconds end, so "away" isn't up to one poll late.
    this.timer = setTimeout(() => this.check(), leftMs > 0 ? Math.min(POLL_MS, leftMs) : POLL_MS);
    this.timer.unref?.();
  }

  /** The computer is going to sleep: nobody is here until `wake`. */
  sleep(): void {
    this.asleep = true;
    this.check();
    this.stop();
  }

  /** Pane is quitting. The other computers hear it; this one's held alerts stay saved for its next start, when they can be answered. */
  quit(): void {
    this.quitting = true;
    this.stop();
    this.tell(false);
  }

  wake(): void {
    this.asleep = false;
    this.check();
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private tell(active: boolean): void {
    const computers = this.deps.computers();
    for (const id of this.told.keys()) if (!computers.some(computer => computer.id === id)) this.told.delete(id);
    for (const computer of computers) {
      const last = this.told.get(computer.id);
      if (last?.active === active && (!active || performance.now() - last.at < ACTIVE_REPEAT_MS)) continue;
      this.told.set(computer.id, { active, at: performance.now() });
      // An older Pane doesn't know the command, and a lost one is repeated or runs out there.
      void computer.tell(active).catch(() => undefined);
    }
  }
}
