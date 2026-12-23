/** One five-minute slot: `b` an agent needed the person, `w` an agent was working, `d` an agent finished, `i` idle, `o` Pane was not running (or asleep). */
export type StatusHistorySlot = 'b' | 'w' | 'd' | 'i' | 'o';

export const STATUS_HISTORY_SLOT_MS = 5 * 60_000;
export const STATUS_HISTORY_SLOTS = 24;

/** A computer's last two hours, as `mobile:status-history` returns it. */
export interface StatusHistory {
  /** `STATUS_HISTORY_SLOT_MS`. */
  slotMs: number;
  /** Epoch ms where the last slot ends (the end of the slot `now` is in). */
  endsAt: number;
  /** `STATUS_HISTORY_SLOTS` letters, oldest first. */
  slots: string;
}
