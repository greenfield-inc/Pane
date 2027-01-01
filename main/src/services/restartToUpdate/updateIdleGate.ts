import { EventEmitter } from 'events';
import type { RestartToUpdateState, UpdateBusyState } from '../../../../shared/types/updater';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How often the gate re-checks its clocks while an update, a Later or Tonight is pending. */
const TICK_MS = 15_000;

export interface UpdateIdleTiming {
  /** Nothing ran for this long before the idle toast shows. */
  quietHoldMs: number;
  /** How long Later hides the idle toast. */
  snoozeMs: number;
  /** Tonight restarts only after nothing ran for this long... */
  tonightQuietMs: number;
  /** ...and nobody touched the keyboard or mouse for this long... */
  tonightInputIdleMs: number;
  /** ...between these local hours, end exclusive. */
  tonightStartHour: number;
  tonightEndHour: number;
}

export const DEFAULT_UPDATE_IDLE_TIMING: UpdateIdleTiming = {
  quietHoldMs: 5 * MINUTE,
  snoozeMs: 4 * HOUR,
  tonightQuietMs: HOUR,
  tonightInputIdleMs: 30 * MINUTE,
  tonightStartHour: 2,
  tonightEndHour: 5,
};

export interface UpdateIdleGateOptions {
  now: () => number;
  /** What is running right now; null when nothing is. */
  readBusy: () => UpdateBusyState | null;
  /** Whether a dev server or another command still runs, which a restart would end for good. Reads processes. */
  programsRunning: () => Promise<boolean>;
  /** Seconds since the last keyboard or mouse input on the computer. */
  systemIdleSeconds: () => number;
  restartTonight: () => void;
  timing?: UpdateIdleTiming;
}

/**
 * Decides when Pane may offer, or for Tonight perform, a restart to update.
 * The quiet clock starts at the last moment anything was busy; Later and
 * Tonight live only for the current run.
 */
export class UpdateIdleGate extends EventEmitter {
  private readonly options: UpdateIdleGateOptions;
  private readonly timing: UpdateIdleTiming;
  private readyVersion: string | null = null;
  private availableVersion: string | null = null;
  private busy: UpdateBusyState | null = null;
  private lastBusyAt: number;
  private snoozedUntil: number | null = null;
  private tonight = false;
  private background = false;
  private tonightFired = false;
  private checkingPrograms = false;
  private enabled = true;
  private published = '';
  private clock: NodeJS.Timeout | null = null;

  constructor(options: UpdateIdleGateOptions) {
    super();
    this.options = options;
    this.timing = options.timing ?? DEFAULT_UPDATE_IDLE_TIMING;
    this.lastBusyAt = options.now();
  }

  setReady(version: string): void {
    this.readyVersion = version;
    this.tick();
  }

  setAvailable(version: string): void {
    this.availableVersion = version;
    this.tick();
  }

  /** Something was busy just now, even if it has already finished. */
  markBusy(): void {
    this.lastBusyAt = this.options.now();
    this.tick();
  }

  /** "Check for updates automatically": off hides any update and cancels Tonight. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.tonight = false;
    this.tick();
  }

  snooze(): void {
    this.snoozedUntil = this.options.now() + this.timing.snoozeMs;
    this.tick();
  }

  setTonight(enabled: boolean): void {
    this.tonight = enabled;
    this.tonightFired = false;
    this.tick();
  }

  /** Pane runs without its window, where nobody sees the toast: a ready update restarts overnight, as Tonight does, unless Later is on. */
  setBackground(background: boolean): void {
    if (background === this.background) return;
    this.background = background;
    this.tonightFired = false;
    this.tick();
  }

  tick(): void {
    const now = this.options.now();
    // Leaving a busy state counts as busy: a steady agent turn reports only its start.
    const wasBusy = this.busy !== null;
    this.busy = this.options.readBusy();
    if (this.busy || wasBusy) this.lastBusyAt = now;
    if (this.snoozedUntil !== null && now >= this.snoozedUntil) this.snoozedUntil = null;
    if (this.isTonightDue(now)) void this.restartUnlessProgramsRun();
    this.publish();
    this.syncClock();
  }

  getState(): RestartToUpdateState {
    const now = this.options.now();
    const readyVersion = this.enabled ? this.readyVersion : null;
    return {
      readyVersion,
      availableVersion: this.enabled ? this.availableVersion : null,
      busy: this.busy,
      idleToastDue: readyVersion !== null
        && !this.busy
        && now - this.lastBusyAt >= this.timing.quietHoldMs
        && this.snoozedUntil === null
        && !this.tonight,
      snoozedUntil: this.snoozedUntil,
      tonight: this.tonight,
    };
  }

  private isTonightDue(now: number): boolean {
    const wanted = this.tonight || (this.background && this.snoozedUntil === null);
    if (!this.enabled || !wanted || this.tonightFired || !this.readyVersion || this.busy) return false;
    const hour = new Date(now).getHours();
    return hour >= this.timing.tonightStartHour
      && hour < this.timing.tonightEndHour
      && now - this.lastBusyAt >= this.timing.tonightQuietMs
      && this.options.systemIdleSeconds() * 1000 >= this.timing.tonightInputIdleMs;
  }

  /** The last look before the restart. A program found then starts the quiet hour again, so processes are read once an hour. */
  private async restartUnlessProgramsRun(): Promise<void> {
    if (this.checkingPrograms) return;
    this.checkingPrograms = true;
    let running = true;
    try {
      running = await this.options.programsRunning();
    } catch (error) {
      console.error('[RestartToUpdate] Could not tell what runs, so Pane does not restart now:', error);
    }
    this.checkingPrograms = false;
    const now = this.options.now();
    if (running) this.lastBusyAt = now;
    else if (this.isTonightDue(now)) {
      this.tonightFired = true;
      this.options.restartTonight();
    }
  }

  /** Ticks on a timer only while a clock can run out; with nothing pending, events drive the gate. */
  private syncClock(): void {
    // availableVersion is left out: nothing timed reads it, so it shows without a clock.
    const pending = this.readyVersion !== null || this.snoozedUntil !== null || this.tonight;
    if (pending && !this.clock) {
      this.clock = setInterval(() => this.tick(), TICK_MS);
      this.clock.unref();
    } else if (!pending && this.clock) {
      clearInterval(this.clock);
      this.clock = null;
    }
  }

  private publish(): void {
    const state = this.getState();
    const serialized = JSON.stringify(state);
    if (serialized === this.published) return;
    this.published = serialized;
    this.emit('state', state);
  }
}
