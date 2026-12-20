import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import {
  TRIGGER_KEPT_RUNS, TRIGGER_NAME_MAX_LENGTH, agentCompacts, agentCompactsWithMessage, triggerScheduleError,
  type SessionTrigger, type SessionTriggerInput, type SessionTriggerRun,
} from '../../../shared/types/sessionTrigger';
import { PaneError, reasonOf } from '../../../shared/paneError';
import { describeSchedule, scheduleFromCron } from '../../../shared/utils/loopSchedule';
import { nextLoopRun, previewLoopSchedule } from './loops/loopSchedule';

/** A run noticed this late was missed: the computer slept or Pane was closed. The timer itself is at most a minute late. */
const AWAY_MS = 2 * 60_000;
/** How soon a busy agent is tried again. */
const BUSY_RETRY_MS = 30_000;
/** The gap after anything went out, and how soon an agent that is starting or compacting is tried again. */
const SOON_RETRY_MS = 5_000;

export interface SessionWithTriggers {
  id: string;
  name: string;
  agent: string;
  triggers: SessionTrigger[];
}

/** `starting`: the agent was down and Pane started it, but it can't take the message yet. */
export type TriggerSend = { state: 'sent' | 'busy' | 'starting' } | { state: 'failed'; reason: string };

export interface TriggerHost {
  triggers(): SessionWithTriggers[];
  advance(sessionId: string, triggerId: string, change: (trigger: SessionTrigger) => SessionTrigger): Promise<void>;
  /** Sends to the Session's agent, starting it first when it is down. The same `sendId` is never sent twice to a chat. */
  send(sessionId: string, text: string, sendId: string): Promise<TriggerSend>;
  /** The run ended: a Session that was paused before it goes back to paused once its agent is idle. */
  runEnded(sessionId: string): void;
  /** Puts Sessions back to paused where it can. True while some still wait for their agent. */
  pauseAgain(): Promise<boolean>;
  machine: string;
  now?: () => number;
  log?: (message: string, error?: Error) => void;
}

/** The record a save makes. A new schedule, or turning it on, counts from now: nothing from before runs. */
export function savedTrigger(id: string, input: SessionTriggerInput, previous: SessionTrigger | undefined, session: Pick<OrchestrationSessionRecord, 'name' | 'agent' | 'triggers'>, now: number): SessionTrigger {
  const name = input.name.trim();
  const prompt = input.prompt.trim();
  const cron = input.cron.trim();
  if (!name || name.length > TRIGGER_NAME_MAX_LENGTH) throw new PaneError('ERR_TRIGGER_NAME', `A trigger needs a name of at most ${TRIGGER_NAME_MAX_LENGTH} characters. Nothing was saved.`, 'Give it a short name.');
  if (!prompt) throw new PaneError('ERR_TRIGGER_PROMPT', 'A trigger needs a prompt. Nothing was saved.', 'Write the message to send each run.');
  if (session.triggers?.some(other => other.id !== id && other.name.toLowerCase() === name.toLowerCase())) {
    throw new PaneError('ERR_TRIGGER_NAME_TAKEN', `Session ${session.name} already has a trigger named ${name}. Nothing was saved.`, 'Pick another name.');
  }
  const schedule = previewLoopSchedule(cron, now);
  if (!schedule.ok) throw new PaneError('ERR_TRIGGER_SCHEDULE', `${triggerScheduleError(schedule.error)} Nothing was saved.`, 'Use a five-field cron that runs at most once an hour, such as "0 9 * * 1-5".');
  if (input.compact && !agentCompacts(session.agent)) {
    throw new PaneError('ERR_TRIGGER_COMPACT', `Pane can't compact this Session's agent first; only Claude and Codex. Nothing was saved.`, 'Turn compaction off.');
  }
  // `/compact` is one line: a newline would send it early.
  const compactMessage = input.compact && agentCompactsWithMessage(session.agent) ? input.compactMessage?.replace(/\s+/g, ' ').trim() : undefined;
  const restarts = !previous || previous.cron !== cron || (input.enabled && !previous.enabled);
  const saved: SessionTrigger = {
    id, name, prompt, cron,
    ...(input.compact && { compact: true as const }),
    ...(compactMessage && { compactMessage }),
    enabled: input.enabled,
    countedTo: restarts ? new Date(now).toISOString() : previous.countedTo,
    ...(previous?.waiting && { waiting: previous.waiting }),
    runs: previous?.runs ?? [],
  };
  return input.enabled ? saved : pausedTrigger(saved);
}

/** Off, with a scheduled run that was still waiting recorded as skipped. Run now's goes on. */
export function pausedTrigger(trigger: SessionTrigger): SessionTrigger {
  const paused = { ...trigger, enabled: false };
  return trigger.waiting && !trigger.waiting.manual ? finished(paused, 'skipped', 'Paused before it was sent') : paused;
}

/** The trigger as a reader gets it: with its next run and its schedule in words. */
export function computedTrigger(trigger: SessionTrigger, now: number): SessionTrigger {
  const next = trigger.enabled ? nextLoopRun(trigger.cron, now) : null;
  return {
    ...trigger,
    nextRunAt: next === null ? undefined : new Date(next).toISOString(),
    scheduleText: describeSchedule(scheduleFromCron(trigger.cron)) ?? `Cron ${trigger.cron}`,
  };
}

/**
 * Takes in the scheduled times that passed since `countedTo`. The latest becomes the waiting run when it is
 * less than half an interval late; the others, and any run still waiting from before them, are recorded as
 * skipped. Null when nothing came due.
 */
export function takeDue(trigger: SessionTrigger, now: number, machine: string): SessionTrigger | null {
  if (!trigger.enabled) return null;
  const slots: number[] = [];
  for (let slot = nextLoopRun(trigger.cron, Date.parse(trigger.countedTo)); slot !== null && slot <= now; slot = nextLoopRun(trigger.cron, slot)) slots.push(slot);
  const latest = slots.at(-1);
  if (latest === undefined) return null;
  const following = nextLoopRun(trigger.cron, latest) ?? Infinity;
  const runs = now - latest < (following - latest) / 2;
  const away = `${machine} was asleep or Pane was closed until ${clock(now)}`;
  let next = finished({ ...trigger, countedTo: new Date(latest).toISOString() }, 'skipped', runs ? 'Its agent was still busy when the next run came due' : away);
  for (const slot of runs ? slots.slice(0, -1) : slots) next = withRun(next, { at: new Date(slot).toISOString(), status: 'skipped', detail: away });
  if (!runs) return next;
  return {
    ...next,
    waiting: {
      at: new Date(latest).toISOString(),
      ...(now - latest > AWAY_MS && { late: 'away' as const }),
      // A conversation already compacted for the run this one replaces isn't compacted twice.
      ...(trigger.waiting?.compactedAt && { compactedAt: trigger.waiting.compactedAt }),
    },
  };
}

function withRun(trigger: SessionTrigger, run: SessionTriggerRun): SessionTrigger {
  return { ...trigger, runs: [run, ...trigger.runs].slice(0, TRIGGER_KEPT_RUNS) };
}

/** Ends the waiting run with what became of it. */
function finished(trigger: SessionTrigger, status: SessionTriggerRun['status'], detail: string): SessionTrigger {
  const { waiting, ...rest } = trigger;
  return waiting ? withRun(rest, { at: waiting.at, status, detail }) : rest;
}

function sent(trigger: SessionTrigger, now: number, machine: string): SessionTrigger {
  const how = trigger.waiting?.compactedAt ? 'Compacted, then sent' : 'Sent';
  const late = trigger.waiting?.late;
  if (!late) return finished(trigger, 'ok', how);
  return finished(trigger, 'waited', `${how} at ${clock(now)}, when ${late === 'busy' ? 'its agent finished' : `${machine} was back`}`);
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** Runs triggers on SessionTimers' timer: one run at a time per Session, compacting first when asked to. */
export class SessionTriggerRunner {
  private readonly retryAfter = new Map<string, number>();
  /** Runs whose agent Pane already started once; down again means it can't run. */
  private readonly started = new Set<string>();
  private pauseAt: number | null = null;
  /** After a pass that failed, such as a save on a full disk: nothing is due before this. */
  private notBefore = 0;
  private readonly now: () => number;

  constructor(private readonly host: TriggerHost) {
    this.now = host.now ?? Date.now;
  }

  async pass(): Promise<void> {
    this.notBefore = this.now() + BUSY_RETRY_MS;
    await this.runDue();
    this.notBefore = 0;
  }

  private async runDue(): Promise<void> {
    const { machine } = this.host;
    for (const session of this.host.triggers()) {
      for (const trigger of session.triggers) {
        if (takeDue(trigger, this.now(), machine)) await this.host.advance(session.id, trigger.id, current => takeDue(current, this.now(), machine) ?? current);
      }
    }
    for (const session of this.host.triggers()) {
      if ((this.retryAfter.get(session.id) ?? 0) > this.now()) continue;
      // A run that compacted goes before any other, so nothing lands between the two.
      const [next] = session.triggers.filter(trigger => trigger.waiting)
        .sort((first, second) => Number(!first.waiting?.compactedAt) - Number(!second.waiting?.compactedAt) || Date.parse(first.waiting!.at) - Date.parse(second.waiting!.at));
      if (next) await this.run(session, next);
    }
    const pausing = await this.host.pauseAgain().catch(() => true);
    this.pauseAt = pausing ? this.now() + BUSY_RETRY_MS : null;
  }

  /** When something is next due, for the timer. */
  soonest(): number {
    let soonest = this.pauseAt ?? Infinity;
    for (const session of this.host.triggers()) {
      for (const trigger of session.triggers) {
        if (trigger.waiting) soonest = Math.min(soonest, this.retryAfter.get(session.id) ?? 0);
        if (trigger.enabled) soonest = Math.min(soonest, nextLoopRun(trigger.cron, Date.parse(trigger.countedTo)) ?? Infinity);
      }
    }
    return Math.max(soonest, this.notBefore);
  }

  private async run(session: SessionWithTriggers, trigger: SessionTrigger): Promise<void> {
    const waiting = trigger.waiting!;
    const run = `${trigger.id}:${waiting.at}`;
    const compacting = trigger.compact === true && agentCompacts(session.agent) && !waiting.compactedAt;
    const text = !compacting ? trigger.prompt
      : trigger.compactMessage && agentCompactsWithMessage(session.agent) ? `/compact ${trigger.compactMessage}` : '/compact';
    let result: TriggerSend;
    try {
      result = await this.host.send(session.id, text, `${compacting ? 'compact' : 'trigger'}:${run}`);
    } catch (error) {
      this.host.log?.(`[Triggers] ${trigger.name} could not reach Session ${session.name}:`, error instanceof Error ? error : undefined);
      result = { state: 'failed', reason: reasonOf(error) };
    }
    if (result.state === 'starting') {
      if (this.started.has(run)) result = { state: 'failed', reason: 'Pane started the agent, but it stopped again.' };
      else this.started.add(run);
    }
    // The run may have been replaced, paused or deleted while this one was going out.
    const advance = (change: (current: SessionTrigger) => SessionTrigger) => this.host.advance(session.id, trigger.id, current => current.waiting?.at === waiting.at ? change(current) : current);
    const soon = result.state !== 'busy' || waiting.compactedAt !== undefined || this.started.has(run);
    this.retryAfter.set(session.id, this.now() + (soon ? SOON_RETRY_MS : BUSY_RETRY_MS));
    if (result.state === 'starting') return;
    if (result.state === 'busy') {
      if (!waiting.late && !soon) await advance(current => ({ ...current, waiting: { ...waiting, late: 'busy' } }));
      return;
    }
    if (result.state === 'sent' && compacting) {
      await advance(current => ({ ...current, waiting: { ...waiting, compactedAt: new Date(this.now()).toISOString() } }));
      return;
    }
    this.started.delete(run);
    this.host.runEnded(session.id);
    const outcome = result;
    await advance(current => outcome.state === 'failed' ? finished(current, 'failed', outcome.reason) : sent(current, this.now(), this.host.machine));
  }
}
