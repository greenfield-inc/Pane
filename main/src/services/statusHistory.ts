import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import type { AgentState } from '../../../shared/types/agentStatus';
import { STATUS_HISTORY_SLOT_MS, STATUS_HISTORY_SLOTS, type StatusHistory, type StatusHistorySlot } from '../../../shared/types/statusHistory';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';

/** A silence between two calls longer than this means the computer slept or Pane hung. */
const ASLEEP_AFTER_MS = 3 * 60_000;
const FILE_VERSION = 1;

const fileSchema = boundary.object({
  version: boundary.literal(FILE_VERSION),
  slots: boundary.array(boundary.object({ slot: boundary.number, state: boundary.enumeration('b', 'w', 'd', 'i', 'o') })),
});

/** When two records of one slot meet (a restart inside it), the slot keeps the one that says more. */
const RANK = { o: 0, i: 1, d: 2, w: 3, b: 4 } satisfies Record<StatusHistorySlot, number>;

function stronger(saved: StatusHistorySlot | undefined, live: StatusHistorySlot): StatusHistorySlot {
  return saved !== undefined && RANK[saved] > RANK[live] ? saved : live;
}

export interface StatusHistoryOptions {
  now: () => number;
  /** Where finished slots are kept; without one the record lasts as long as this process. */
  file?: string;
}

/**
 * This computer's status over its last two hours, one letter per five-minute slot, for the
 * phone's Status board widget. It has no timer: its owner calls `tick` about once a minute.
 */
export class StatusHistoryRecorder {
  private readonly now: () => number;
  private readonly file: string | undefined;
  /** Each agent tab that counts, by panel id. */
  private readonly panels = new Map<string, Exclude<AgentState, 'unknown'>>();
  private waiting = 0;
  /** Finished slots by slot index (epoch ms / slot length). A slot missing here reads `o`. */
  private readonly finished = new Map<number, StatusHistorySlot>();
  /** The slot the last call was in, and when that call was. */
  private slot: number;
  private lastCall: number;
  /** In the current slot: something was blocked at some moment; an agent went from working to idle. */
  private sawBlocked = false;
  private sawFinish = false;

  constructor(options: StatusHistoryOptions) {
    this.now = options.now;
    this.file = options.file;
    this.lastCall = this.now();
    this.slot = Math.floor(this.lastCall / STATUS_HISTORY_SLOT_MS);
    this.load();
  }

  /** An agent tab's state changed. `unknown` stops counting the tab. */
  observe(panelId: string, state: AgentState): void {
    this.advance();
    if (state === 'unknown') {
      this.panels.delete(panelId);
      return;
    }
    if (state === 'idle' && this.panels.get(panelId) === 'working') this.sawFinish = true;
    this.panels.set(panelId, state);
    if (state === 'blocked') this.sawBlocked = true;
  }

  /** The tab was closed. */
  forget(panelId: string): void {
    this.advance();
    this.panels.delete(panelId);
  }

  /** The tabs that count now. */
  tracked(): string[] {
    return [...this.panels.keys()];
  }

  /** How many Notify questions wait on the person right now. */
  setWaiting(count: number): void {
    this.advance();
    this.waiting = count;
    if (count > 0) this.sawBlocked = true;
  }

  /** Pane is awake. */
  tick(): void {
    this.advance();
  }

  read(): StatusHistory {
    this.advance();
    let slots = '';
    for (let slot = this.slot - STATUS_HISTORY_SLOTS + 1; slot < this.slot; slot += 1) slots += this.finished.get(slot) ?? 'o';
    slots += this.currentLetter();
    return { slotMs: STATUS_HISTORY_SLOT_MS, endsAt: (this.slot + 1) * STATUS_HISTORY_SLOT_MS, slots };
  }

  /** Saves the slot Pane is quitting in, so it does not read as not running. */
  flush(): void {
    this.advance();
    this.finished.set(this.slot, this.currentLetter());
    this.save();
  }

  private blockedNow(): boolean {
    if (this.waiting > 0) return true;
    for (const state of this.panels.values()) if (state === 'blocked') return true;
    return false;
  }

  /** The current slot's letter as things stand. */
  private letter(): StatusHistorySlot {
    if (this.sawBlocked || this.blockedNow()) return 'b';
    for (const state of this.panels.values()) if (state === 'working') return 'w';
    return this.sawFinish ? 'd' : 'i';
  }

  private currentLetter(): StatusHistorySlot {
    return stronger(this.finished.get(this.slot), this.letter());
  }

  /** Closes every slot the clock has left since the last call. */
  private advance(): void {
    const now = this.now();
    const slot = Math.floor(now / STATUS_HISTORY_SLOT_MS);
    const asleep = now - this.lastCall > ASLEEP_AFTER_MS;
    this.lastCall = now;
    if (slot === this.slot) return;
    if (slot > this.slot) {
      // The slot the last call was in ends as it stood then.
      this.finished.set(this.slot, this.currentLetter());
      this.sawBlocked = this.blockedNow();
      this.sawFinish = false;
      // Whole slots with no call: not running after a long silence, else the standing state.
      if (!asleep) for (let quiet = this.slot + 1; quiet < slot; quiet += 1) this.finished.set(quiet, this.letter());
      this.slot = slot;
      this.save();
      return;
    }
    // The clock was set back: record from the slot it is in now.
    this.slot = slot;
    this.sawBlocked = this.blockedNow();
    this.sawFinish = false;
  }

  private prune(): void {
    for (const slot of this.finished.keys()) {
      if (slot <= this.slot - STATUS_HISTORY_SLOTS || slot > this.slot) this.finished.delete(slot);
    }
  }

  /** A missing, corrupt or other-version file starts the record empty. */
  private load(): void {
    if (!this.file) return;
    let stored: ReturnType<typeof fileSchema.decode> | undefined;
    try {
      stored = decodeOptionalBoundary(JSON.parse(fs.readFileSync(this.file, 'utf8')), fileSchema);
    } catch {
      return;
    }
    for (const entry of stored?.slots ?? []) this.finished.set(entry.slot, entry.state);
    this.prune();
  }

  /** Replaces the file atomically. A failed write loses only what a restart would show. */
  private save(): void {
    this.prune();
    if (!this.file) return;
    const slots = [...this.finished].sort(([a], [b]) => a - b).map(([slot, state]) => ({ slot, state }));
    const temporary = path.join(path.dirname(this.file), `status-history-${randomUUID()}.tmp`);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(temporary, JSON.stringify({ version: FILE_VERSION, slots }), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, this.file);
    } catch (error) {
      console.warn('[Status history] Could not save the last two hours; they stay in memory:', error);
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // Its folder could not be made, so there is no temporary file to remove.
      }
    }
  }
}
