/**
 * Triggers (docs/SESSIONS.md): a message the host sends to a Session's own agent once, at a time, or on a
 * schedule. The person or the agent sets them. They are stored on the Session record, so they move with
 * it, and run on the timer Snooze uses.
 */

import { agentConfig } from '../agents';
import type { SessionWebhook, SessionWebhookEvent } from './sessionWebhook';

/** The daemon feature of a Pane whose triggers can stop by themselves; an older one would drop the limit. */
export const TRIGGER_STOPS_FEATURE = 'trigger-stops';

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

/** What a person (or `sessions add-trigger`) saves: `at` for once, `cron` to repeat, or `webhook` for each call from outside. */
export interface SessionTriggerInput {
  /** Optional for once: the message's first words name it. */
  name?: string;
  prompt: string;
  /** Repeats: five-field cron, in the time zone of the computer that runs the Session. */
  cron?: string;
  /** Once: when, ISO 8601. */
  at?: string;
  /** What a signed call from outside must say. Its address and secret are never stored here (services/webhooks). */
  webhook?: SessionWebhook;
  compact: boolean;
  /** Added after `/compact`: how to compact. */
  compactMessage?: string;
  /**
   * Stops by itself after this many sent runs, or when the agent says `until` is so (shared/utils/triggerStops.ts);
   * a repeating trigger's only. Null removes one. Left out, a saved trigger keeps its own: a client from
   * before these doesn't know of them.
   */
  limit?: number | null;
  until?: string | null;
  enabled: boolean;
}

/** Who set a trigger, and when. An agent's says why, and shows in blue until the person sees it. */
export interface SessionTriggerSetBy {
  by: 'person' | 'agent';
  at: string;
  /** The agent's name, as the chat shows it: "Claude". "Someone on the command line" for a webhook proposed outside Pane. */
  agent?: string;
  why?: string;
  /** The agent also set when it stops, and nobody changed that since. */
  stops?: true;
  /** The person pointed at it or opened the Session since. */
  seen?: true;
}

/** A trigger message that went to the Session's agent, so its chat can say where it came from. The last few are kept. */
export interface SessionTriggerSent {
  text: string;
  at: string;
  /** A repeating trigger's name; none for one that ran once. */
  name?: string;
  setBy: SessionTriggerSetBy['by'];
  agent?: string;
  setAt: string;
}

export const TRIGGER_SENT_KEPT = 20;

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
  /** A webhook's run goes no sooner than this, so calls close together share it. ISO 8601. */
  after?: string;
  /** The calls this run is for, oldest first, and how many more came. */
  calls?: SessionWebhookEvent[];
  moreCalls?: number;
}

/** Why a trigger stopped by itself: its last allowed run was sent, or the agent (or a person, on the command line) said it's done. */
export interface SessionTriggerStopped {
  at: string;
  by: 'limit' | 'agent' | 'person';
  agent?: string;
  /** What the agent said: "the chart is on all 12 product pages". */
  said?: string;
}

export interface SessionTrigger extends Omit<SessionTriggerInput, 'compact' | 'name' | 'limit' | 'until'> {
  id: string;
  name: string;
  compact?: true;
  limit?: number;
  until?: string;
  /** Scheduled runs that were sent since it was set or started again. Skipped and failed runs and Run now don't count. */
  sentRuns?: number;
  /** It stopped by itself and is off (`enabled: false`) until it is started again, which counts from 0. */
  stopped?: SessionTriggerStopped;
  /** Older triggers, from before anyone but the person could set one, have none. */
  setBy?: SessionTriggerSetBy;
  /** Scheduled times up to this one are dealt with. ISO 8601. */
  countedTo: string;
  /** When a webhook's last run went out or failed. ISO 8601. */
  calledRunAt?: string;
  /** The calls of a webhook's run that failed: its next run is for them too. */
  unsent?: Pick<SessionTriggerWaiting, 'calls' | 'moreCalls'>;
  waiting?: SessionTriggerWaiting;
  /** Newest first. */
  runs: SessionTriggerRun[];
  /** The next scheduled run while it is on. Computed when read, never stored. */
  nextRunAt?: string;
  /** The schedule in words: "Daily at 3:00 AM". Computed when read, never stored. */
  scheduleText?: string;
}

/** The triggers still in use: a stopped one stays in the list but not on the bolt. */
export function activeTriggers<T extends Pick<SessionTrigger, 'stopped'>>(triggers: readonly T[] = []): T[] {
  return triggers.filter(trigger => !trigger.stopped);
}

/** True when the trigger's last finished run failed and no new one is on its way (a once trigger given a new time has one). */
export function triggerFailed(trigger: Pick<SessionTrigger, 'runs' | 'waiting' | 'at' | 'countedTo'>): boolean {
  if (trigger.waiting || trigger.runs[0]?.status !== 'failed') return false;
  return trigger.at === undefined || Date.parse(trigger.countedTo) >= Date.parse(trigger.at);
}

/** Every trigger is paused and nothing else will reach the Session: no run on its way, no Claude check-back. The bolt is slashed. */
export function triggersPaused({ triggers = [], checkBack }: { triggers?: ReadonlyArray<Pick<SessionTrigger, 'enabled' | 'waiting'>>; checkBack?: object }): boolean {
  return triggers.length > 0 && !checkBack && triggers.every(trigger => !trigger.enabled && !trigger.waiting);
}

/** Set by an agent and not yet seen: the bolt is solid blue. Opening the Session after it was set counts as seeing it. */
export function triggerUnseen(trigger: Pick<SessionTrigger, 'setBy'>, openedAt?: string): boolean {
  const setBy = trigger.setBy;
  if (setBy?.by !== 'agent' || setBy.seen) return false;
  return !openedAt || Date.parse(openedAt) < Date.parse(setBy.at);
}

/** A trigger's name when none is typed: the message's first line without its full stop, cut at a word near 40 characters; "Message" when that leaves nothing. */
export function triggerNameFrom(prompt: string): string {
  const line = prompt.trim().split('\n')[0].trim().replace(/\.$/, '').trim();
  if (!line) return 'Message';
  if (line.length <= 40) return line;
  const cut = line.slice(0, 40);
  const space = cut.lastIndexOf(' ');
  return `${(space > 20 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Triggers read schedules with the Loops reader; its one Loops sentence, in triggers' words. */
export function triggerScheduleError(error: string): string {
  return error.replace('Loops need', 'Triggers need');
}
