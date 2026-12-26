import { createHash } from 'crypto';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import {
  TRIGGER_KEPT_RUNS, TRIGGER_NAME_MAX_LENGTH, agentCompacts, agentCompactsWithMessage, triggerNameFrom, triggerScheduleError,
  type SessionTrigger, type SessionTriggerInput, type SessionTriggerRun, type SessionTriggerSent, type SessionTriggerSetBy, type SessionTriggerStopped,
} from '../../../shared/types/sessionTrigger';
import { SESSION_WHEN_MAX_MS } from '../../../shared/utils/sessionWhen';
import { PaneError, reasonOf } from '../../../shared/paneError';
import { TRIGGER_DONE, TRIGGER_LIMIT_MAX, isTriggerLimit, triggerUntil, untilIsDate, type TriggerStops } from '../../../shared/utils/triggerStops';
import { describeCron } from '../../../shared/utils/loopSchedule';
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
  /** `change` returns null to delete the trigger (a once trigger that went out). `sent` notes a message that reached the agent. */
  advance(sessionId: string, triggerId: string, change: (trigger: SessionTrigger) => SessionTrigger | null, sent?: SessionTriggerSent): Promise<void>;
  /**
   * Sends to the Session's agent, starting it first when it is down. The same `sendId` is never sent twice to a chat.
   * `wanted` turns false once the run was paused, replaced, deleted or given another message; a terminal then gets nothing.
   */
  send(sessionId: string, text: string, sendId: string, wanted: () => boolean): Promise<TriggerSend>;
  /** The run ended: a Session that was paused before it goes back to paused once its agent is idle. */
  runEnded(sessionId: string): void;
  /** Puts Sessions back to paused where it can. True while some still wait for their agent. */
  pauseAgain(): Promise<boolean>;
  machine: string;
  now?: () => number;
  log?: (message: string, error?: Error) => void;
}

/**
 * The record a save makes. A new schedule or time, or turning it on, counts from now: nothing from before runs.
 * `setBy` is kept from the first save; a new trigger takes the one passed. Turning a stopped one on starts it
 * again, from no runs.
 */
export function savedTrigger(
  id: string, input: SessionTriggerInput, previous: SessionTrigger | undefined,
  session: Pick<OrchestrationSessionRecord, 'name' | 'agent' | 'triggers'>, now: number, setBy?: SessionTriggerSetBy,
): SessionTrigger {
  const prompt = input.prompt.trim();
  const cron = input.cron?.trim() || undefined;
  const at = input.at === undefined ? undefined : Date.parse(input.at);
  if (!prompt) throw new PaneError('ERR_TRIGGER_PROMPT', 'A trigger needs a message. Nothing was saved.', 'Write the message to send.');
  if ((cron === undefined) === (at === undefined)) {
    throw new PaneError('ERR_TRIGGER_SCHEDULE', 'A trigger needs either a time (once) or a schedule (repeats). Nothing was saved.', 'Pass --at "fri 2pm" for once, or --cron "0 9 * * 1-5" to repeat.');
  }
  const typed = input.name?.trim();
  if (cron !== undefined && !typed) throw new PaneError('ERR_TRIGGER_NAME', 'A repeating trigger needs a name. Nothing was saved.', 'Give it a short name.');
  const name = typed || triggerNameFrom(prompt);
  if (name.length > TRIGGER_NAME_MAX_LENGTH) throw new PaneError('ERR_TRIGGER_NAME', `A trigger's name is at most ${TRIGGER_NAME_MAX_LENGTH} characters. Nothing was saved.`, 'Give it a shorter name.');
  // Names typed for repeating triggers pick them out on the command line; once triggers may share theirs.
  if (cron !== undefined && session.triggers?.some(other => other.id !== id && other.cron !== undefined && other.name.toLowerCase() === name.toLowerCase())) {
    throw new PaneError('ERR_TRIGGER_NAME_TAKEN', `Session ${session.name} already has a trigger named ${name}. Nothing was saved.`, 'Pick another name.');
  }
  if (cron !== undefined) {
    const schedule = previewLoopSchedule(cron, now);
    if (!schedule.ok) throw new PaneError('ERR_TRIGGER_SCHEDULE', `${triggerScheduleError(schedule.error)} Nothing was saved.`, 'Use a five-field cron that runs at most once an hour, such as "0 9 * * 1-5".');
  }
  if (at !== undefined && (!Number.isFinite(at) || at - now > SESSION_WHEN_MAX_MS)) {
    throw new PaneError('ERR_TRIGGER_TIME', 'A one-time trigger needs a time within the next year. Nothing was saved.', 'Pass a time such as "fri 2pm" or "in 4 hours".');
  }
  if (input.compact && !agentCompacts(session.agent)) {
    throw new PaneError('ERR_TRIGGER_COMPACT', `Pane can't compact this Session's agent first; only Claude and Codex. Nothing was saved.`, 'Turn compaction off.');
  }
  // `/compact` is one line: a newline would send it early.
  const compactMessage = input.compact && agentCompactsWithMessage(session.agent) ? input.compactMessage?.replace(/\s+/g, ' ').trim() : undefined;
  const atText = at === undefined ? undefined : new Date(at).toISOString();
  const again = previous?.stopped !== undefined && input.enabled;
  const sentRuns = again ? undefined : previous?.sentRuns;
  const stopped = again ? undefined : previous?.stopped;
  const stops = savedStops(input, previous, stopped ? 0 : sentRuns ?? 0);
  const restarts = !previous || previous.cron !== cron || previous.at !== atText || (input.enabled && !previous.enabled);
  // A time already past goes out now: what was due counts from just before it.
  const countedTo = !restarts ? previous.countedTo : new Date(at !== undefined ? Math.min(now, at - 1) : now).toISOString();
  const by = previous?.setBy ?? setBy;
  const sameStops = !previous || (stops.limit === previous.limit && stops.until === previous.until);
  const saved: SessionTrigger = {
    id, name, prompt,
    ...(cron !== undefined && { cron }),
    ...(atText !== undefined && { at: atText }),
    ...(input.compact && { compact: true as const }),
    ...(compactMessage && { compactMessage }),
    ...stops,
    ...(cron !== undefined && sentRuns !== undefined && { sentRuns }),
    ...(cron !== undefined && stopped && { stopped }),
    enabled: input.enabled,
    countedTo,
    // A one-time trigger given a new time no longer goes at the old one; Send now's run still does.
    ...(previous?.waiting && (previous.at === atText || previous.waiting.manual) && { waiting: previous.waiting }),
    runs: previous?.runs ?? [],
    ...(by && { setBy: sameStops ? by : { ...by, stops: undefined } }),
  };
  return input.enabled ? saved : pausedTrigger(saved);
}

/** When the saved trigger stops: what was sent, else what it had. A date, or a limit it is already past, is refused. */
function savedStops(input: SessionTriggerInput, previous: SessionTrigger | undefined, sentRuns: number): TriggerStops {
  const repeats = input.cron !== undefined;
  // Given a time instead of its schedule, a trigger runs once and has nothing to stop.
  const limit = (input.limit === undefined && repeats ? previous?.limit : input.limit) ?? undefined;
  const typed = (input.until === undefined && repeats ? previous?.until : input.until) ?? undefined;
  const until = typed === undefined ? undefined : triggerUntil(typed);
  if (!repeats && (limit !== undefined || until !== undefined)) throw new PaneError('ERR_TRIGGER_STOPS', 'A one-time trigger runs once, so it takes no limit. Nothing was saved.', 'Leave the limit out, or give it a schedule that repeats.');
  if (until === '') throw new PaneError('ERR_TRIGGER_STOPS', 'Say until what. Nothing was saved.', `Pass words such as "${TRIGGER_DONE}" or "the file is here".`);
  if (until !== undefined && untilIsDate(until)) throw new PaneError('ERR_TRIGGER_STOPS', `Pane can't read a date to stop at, such as "${until}". Nothing was saved.`, `Pass a number of runs, or something to wait for, such as "${TRIGGER_DONE}".`);
  if (limit !== undefined && !isTriggerLimit(limit)) throw new PaneError('ERR_TRIGGER_STOPS', `A trigger's limit is 1 to ${TRIGGER_LIMIT_MAX} runs. Nothing was saved.`, 'Pass a whole number of runs, such as 4.');
  if (limit !== undefined && limit <= sentRuns) throw new PaneError('ERR_TRIGGER_STOPS', `This trigger already ran ${sentRuns} ${sentRuns === 1 ? 'time' : 'times'}, so it can't stop after ${limit}. Nothing was saved.`, `Give it a limit above ${sentRuns}, or pause it.`);
  return { ...(limit !== undefined && { limit }), ...(until !== undefined && { until }) };
}

/** Stopped by itself: off until it is started again. A scheduled run that was still waiting is skipped. */
export function stoppedTrigger(trigger: SessionTrigger, stopped: SessionTriggerStopped): SessionTrigger {
  const off = { ...trigger, enabled: false, stopped };
  return trigger.waiting && !trigger.waiting.manual ? finished(off, 'skipped', 'Stopped before it was sent') : off;
}

/** Off, with a scheduled run that was still waiting recorded as skipped. Run now's goes on. */
export function pausedTrigger(trigger: SessionTrigger): SessionTrigger {
  const paused = { ...trigger, enabled: false };
  return trigger.waiting && !trigger.waiting.manual ? finished(paused, 'skipped', 'Paused before it was sent') : paused;
}

/** The trigger as a reader gets it: with its next run and its schedule in words. */
export function computedTrigger(trigger: SessionTrigger, now: number): SessionTrigger {
  const next = nextRun(trigger, now);
  return {
    ...trigger,
    nextRunAt: next === null ? undefined : new Date(next).toISOString(),
    scheduleText: trigger.cron === undefined ? 'Once' : describeCron(trigger.cron),
  };
}

/** A once trigger's time while it has yet to come due, or a repeating one's next slot after `from`. */
function nextRun(trigger: SessionTrigger, from: number): number | null {
  if (!trigger.enabled) return null;
  if (trigger.at !== undefined) return Date.parse(trigger.countedTo) < Date.parse(trigger.at) ? Date.parse(trigger.at) : null;
  return nextLoopRun(trigger.cron ?? '', from);
}

/**
 * Takes in the scheduled times that passed since `countedTo`. The latest becomes the waiting run when it is
 * less than half an interval late; the others, and any run still waiting from before them, are recorded as
 * skipped. Null when nothing came due.
 */
export function takeDue(trigger: SessionTrigger, now: number, machine: string): SessionTrigger | null {
  if (!trigger.enabled) return null;
  if (trigger.at !== undefined) {
    // Once: it goes however late. Send now's run, already waiting, is that run.
    const at = Date.parse(trigger.at);
    if (trigger.waiting || at > now || Date.parse(trigger.countedTo) >= at) return null;
    return { ...trigger, countedTo: trigger.at, waiting: { at: trigger.at, ...(now - at > AWAY_MS && { late: 'away' as const }) } };
  }
  const cron = trigger.cron ?? '';
  const slots: number[] = [];
  for (let slot = nextLoopRun(cron, Date.parse(trigger.countedTo)); slot !== null && slot <= now; slot = nextLoopRun(cron, slot)) slots.push(slot);
  const latest = slots.at(-1);
  if (latest === undefined) return null;
  const following = nextLoopRun(cron, latest) ?? Infinity;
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

/** What the agent gets: the message, and for a trigger that can stop, which run this is and how to say it's done. */
function runText(sessionId: string, { id, name, prompt, limit, until, sentRuns = 0, waiting }: SessionTrigger): string {
  if (limit === undefined && until === undefined) return prompt;
  const run = waiting?.manual ? "an extra run, which doesn't count" : `run ${sentRuns + 1}${limit === undefined ? '' : ` of ${limit}`}`;
  const stops = until === undefined ? 'If there is nothing left to do, stop it' : `It stops when ${until}. Once that is so, stop it`;
  return `${prompt}\n\n(Pane trigger "${name}", ${run}. ${stops}: runpane sessions stop-trigger --session ${sessionId} --trigger ${id} --why "<what you found>")`;
}

/** Ends the waiting run as sent. A scheduled one counts, and the last one allowed stops the trigger with it, in one save. */
function sent(trigger: SessionTrigger, now: number, machine: string): SessionTrigger {
  const done = sentRun(trigger, now, machine);
  if (trigger.waiting?.manual) return done;
  const sentRuns = (trigger.sentRuns ?? 0) + 1;
  const counted = { ...done, sentRuns };
  return trigger.limit !== undefined && sentRuns >= trigger.limit ? stoppedTrigger(counted, { at: new Date(now).toISOString(), by: 'limit' }) : counted;
}

function sentRun(trigger: SessionTrigger, now: number, machine: string): SessionTrigger {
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
  /** How a send ended, by its id, until that is saved: when the save fails, only the save is tried again. */
  private readonly unsaved = new Map<string, TriggerSend>();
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
        soonest = Math.min(soonest, nextRun(trigger, Date.parse(trigger.countedTo)) ?? Infinity);
      }
    }
    return Math.max(soonest, this.notBefore);
  }

  private async run(session: SessionWithTriggers, trigger: SessionTrigger): Promise<void> {
    const waiting = trigger.waiting!;
    const run = `${trigger.id}:${waiting.at}`;
    const compacting = trigger.compact === true && agentCompacts(session.agent) && !waiting.compactedAt;
    const text = !compacting ? runText(session.id, trigger)
      : trigger.compactMessage && agentCompactsWithMessage(session.agent) ? `/compact ${trigger.compactMessage}` : '/compact';
    const wanted = () => {
      const current = this.host.triggers().find(({ id }) => id === session.id)?.triggers.find(({ id }) => id === trigger.id);
      return current?.waiting?.at === waiting.at && runText(session.id, current) === runText(session.id, trigger)
        && current.compact === trigger.compact && current.compactMessage === trigger.compactMessage;
    };
    // Its text is part of the ID: a message changed since goes out as its own, whatever became of the old one.
    const sendId = `${compacting ? 'compact' : 'trigger'}:${run}:${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
    let result = this.unsaved.get(sendId);
    if (!result) {
      try {
        result = await this.host.send(session.id, text, sendId, wanted);
      } catch (error) {
        this.host.log?.(`[Triggers] ${trigger.name} could not reach Session ${session.name}:`, error instanceof Error ? error : undefined);
        result = { state: 'failed', reason: reasonOf(error) };
      }
      if (result.state === 'sent' || result.state === 'failed') this.unsaved.set(sendId, result);
    }
    if (result.state === 'starting') {
      if (this.started.has(run)) result = { state: 'failed', reason: 'Pane started the agent, but it stopped again.' };
      else this.started.add(run);
    }
    // The run may have been replaced, paused or deleted while this one was going out.
    const advance = async (change: (current: SessionTrigger) => SessionTrigger | null, sent?: SessionTriggerSent) => {
      await this.host.advance(session.id, trigger.id, current => current.waiting?.at === waiting.at ? change(current) : current, sent);
      this.unsaved.delete(sendId);
    };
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
    if (outcome.state === 'failed') {
      await advance(current => finished(current, 'failed', outcome.reason));
      return;
    }
    // A once trigger that went out leaves the Session; its chat says where the message came from.
    const setBy = trigger.setBy ?? { by: 'person' as const, at: trigger.countedTo };
    const note: SessionTriggerSent = {
      text, at: new Date(this.now()).toISOString(), setBy: setBy.by, setAt: setBy.at,
      ...(setBy.agent && { agent: setBy.agent }), ...(trigger.cron !== undefined && { name: trigger.name }),
    };
    await advance(current => current.at !== undefined ? null : sent(current, this.now(), this.host.machine), note);
  }
}
