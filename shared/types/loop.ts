/**
 * Schedules for repeating Session triggers, which took over from Loops (scheduled tasks). A schedule
 * is a five-field cron in the host's local time zone that runs at most once an hour.
 */

/** What a cron means, for the repeat picker. */
export type LoopSchedulePreview =
  | { ok: true; scheduleText: string; nextRunAtMs: number; /** The next three runs, soonest first. */ nextRunsAtMs: number[] }
  | { ok: false; error: string };

/** The shortest allowed gap between two runs of one schedule. */
export const LOOP_MIN_INTERVAL_MS = 60 * 60 * 1000;
