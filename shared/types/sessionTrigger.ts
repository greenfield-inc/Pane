/**
 * Triggers (docs/SESSIONS.md): a prompt the host sends to a Session's own agent on a schedule. They are
 * stored on the Session record, so they move with it, and run on the timer Send later and Snooze use.
 */

import { agentConfig } from '../agents';

/** Runs kept per trigger, newest first. */
export const TRIGGER_KEPT_RUNS = 10;
export const TRIGGER_NAME_MAX_LENGTH = 80;

/** Agents whose `/compact` Pane can send before a run. */
export function agentCompacts(agent: string): boolean {
  return agentConfig(agent)?.compact !== undefined;
}

/** Agents whose `/compact` takes words that say how to compact. Codex's takes none. */
export function agentCompactsWithMessage(agent: string): boolean {
  return agentConfig(agent)?.compact === 'message';
}

/** What a person (or `sessions add-trigger`) saves. */
export interface SessionTriggerInput {
  name: string;
  prompt: string;
  /** Five-field cron, in the time zone of the computer that runs the Session. */
  cron: string;
  compact: boolean;
  /** Added after `/compact`: how to compact. */
  compactMessage?: string;
  enabled: boolean;
}

/**
 * `ok`: sent on time. `waited`: sent late, because the agent was busy or the computer was away.
 * `skipped`: never sent, because it came due too long ago or a newer run replaced it. `failed`: Pane
 * could not start or reach the agent.
 */
export type SessionTriggerRunStatus = 'ok' | 'waited' | 'skipped' | 'failed';

export interface SessionTriggerRun {
  /** The scheduled time, or when Run now was pressed. ISO 8601. */
  at: string;
  status: SessionTriggerRunStatus;
  /** What happened, in a few words: "Compacted, then sent". */
  detail: string;
}

/** A run that came due and has not gone out yet. At most one per trigger. */
export interface SessionTriggerWaiting {
  at: string;
  /** Run now: it goes even while the trigger is paused. */
  manual?: true;
  /** Why it was late before it could be sent. */
  late?: 'busy' | 'away';
  /** When `/compact` went to the agent; the prompt follows once that ends. */
  compactedAt?: string;
}

export interface SessionTrigger extends Omit<SessionTriggerInput, 'compact'> {
  id: string;
  compact?: true;
  /** Scheduled times up to this one are dealt with. ISO 8601. */
  countedTo: string;
  waiting?: SessionTriggerWaiting;
  /** Newest first. */
  runs: SessionTriggerRun[];
  /** The next scheduled run while it is on. Computed when read, never stored. */
  nextRunAt?: string;
  /** The schedule in words: "Daily at 3:00 AM". Computed when read, never stored. */
  scheduleText?: string;
}

/** True when the trigger's last finished run failed and no new one is on its way. */
export function triggerFailed(trigger: Pick<SessionTrigger, 'runs' | 'waiting'>): boolean {
  return !trigger.waiting && trigger.runs[0]?.status === 'failed';
}

/** The trigger a Session's row speaks for: one that failed, else the next to run, else the first (all paused). */
export function leadTrigger(triggers: readonly SessionTrigger[]): SessionTrigger | undefined {
  return triggers.find(triggerFailed)
    ?? [...triggers].filter(trigger => trigger.nextRunAt).sort((first, second) => Date.parse(first.nextRunAt ?? '') - Date.parse(second.nextRunAt ?? ''))[0]
    ?? triggers[0];
}

/** Triggers read schedules with the Loops reader; its one Loops sentence, in triggers' words. */
export function triggerScheduleError(error: string): string {
  return error.replace('Loops need', 'Triggers need');
}
