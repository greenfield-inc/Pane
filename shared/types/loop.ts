/**
 * Schedules for repeating Session triggers, which took over from Loops (scheduled tasks). A schedule
 * is a five-field cron in the host's local time zone that runs at most once an hour.
 */

/** What a cron means, for the trigger dialog. */
export type LoopSchedulePreview = {
  /** The IANA time zone schedules run in: the host's. An older host doesn't say. */
  zone?: string;
  /** Its triggers can stop by themselves. An older host doesn't say, and would drop the limit. */
  stops?: true;
} & (
  | { ok: true; scheduleText: string; nextRunAtMs: number; /** The next three runs, soonest first. */ nextRunsAtMs: number[] }
  | { ok: false; error: string }
);

/** What the one-time dialog says about loops that became Session triggers (docs/LOOPS.md). */
export interface MovedLoopsNotice {
  moved: Array<{
    loop: string;
    /** When it runs, in words. */
    schedule: string;
    paused: boolean;
    /** Absent when the Session has since been deleted. */
    session?: { id: string; name: string; /** Made for this loop. */ isNew: boolean; archived: boolean };
  }>;
  failed: Array<{ loop: string; reason: string }>;
}

/** The person was told another way (the Approvals card): the dialog closes. */
export const MOVED_LOOPS_SEEN_EVENT = 'moved-loops:seen';

/** The shortest allowed gap between two runs of one schedule. */
export const LOOP_MIN_INTERVAL_MS = 60 * 60 * 1000;
