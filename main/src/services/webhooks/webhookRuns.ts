import type { SessionTrigger, SessionTriggerWaiting } from '../../../../shared/types/sessionTrigger';
import { WEBHOOK_EVENTS_KEPT, WEBHOOK_RUN_GAP_MS, WEBHOOK_SETTLE_MS, type SessionWebhookEvent } from '../../../../shared/types/sessionWebhook';

type Calls = Pick<SessionTriggerWaiting, 'calls' | 'moreCalls'>;

const total = (calls: Calls | undefined) => (calls?.calls?.length ?? 0) + (calls?.moreCalls ?? 0);

/** Two sets of calls as one: the newest are kept, the rest counted. */
function joined(first: Calls | undefined, second: Calls | undefined): Calls {
  const calls = [...(first?.calls ?? []), ...(second?.calls ?? [])];
  const over = Math.max(0, calls.length - WEBHOOK_EVENTS_KEPT);
  const moreCalls = (first?.moreCalls ?? 0) + (second?.moreCalls ?? 0) + over;
  return { ...(calls.length > 0 && { calls: calls.slice(over) }), ...(moreCalls > 0 && { moreCalls }) };
}

/** A run for `calls`: a moment after the first, so others can join it, and never sooner than the gap after the last run. */
function runFor(calls: Calls, calledRunAt: string | undefined, now: number, at = now): SessionTriggerWaiting {
  // A last run in the future was noted while the clock was wrong.
  const gapEnds = calledRunAt === undefined ? 0 : Math.min(Date.parse(calledRunAt), now) + WEBHOOK_RUN_GAP_MS;
  return { at: new Date(at).toISOString(), after: new Date(Math.max(now + WEBHOOK_SETTLE_MS, gapEnds)).toISOString(), ...calls };
}

/** Adds a call to the run that waits, or starts one with it and with the calls of a run that failed. */
export function withWebhookCall(trigger: SessionTrigger, call: SessionWebhookEvent, now: number): SessionTrigger {
  const { unsent, waiting, ...rest } = trigger;
  const calls = joined(joined(unsent, waiting), { calls: [call] });
  if (!waiting) return { ...rest, waiting: runFor(calls, trigger.calledRunAt, now) };
  // Run now's run becomes this call's: pausing the trigger then stops it, as it stops every run a call started.
  const { manual: _manual, ...run } = waiting;
  return { ...rest, waiting: { ...run, ...calls } };
}

/** Run now, or Run again after a failure: at once, with whatever calls wait for a run. */
export function webhookRunNow(trigger: SessionTrigger, now: number): SessionTrigger {
  const { unsent, waiting, ...rest } = trigger;
  if (!waiting) return { ...rest, waiting: { at: new Date(now).toISOString(), manual: true, ...unsent } };
  const { after: _after, ...run } = waiting;
  return { ...rest, waiting: run };
}

/**
 * `ended` is the trigger once the run it sent, `sent`, was recorded; `current` is what waited by then. Calls that
 * came while it went out get a run of their own. A run that failed leaves its calls for the next one.
 */
export function afterWebhookRun(ended: SessionTrigger, sent: SessionTriggerWaiting, current: SessionTriggerWaiting | undefined, failed: boolean, now: number): SessionTrigger {
  const calledRunAt = new Date(now).toISOString();
  const { waiting: _waiting, unsent: _unsent, ...rest } = ended;
  if (!ended.enabled) return { ...rest, calledRunAt };
  const came = total(current) - total(sent);
  if (came > 0) {
    const shown = (current?.calls ?? []).slice(-came);
    const late: Calls = { calls: shown, ...(came > shown.length && { moreCalls: came - shown.length }) };
    // Later than the run before it: a run is known by its time, and the same one is never sent twice.
    const at = Math.max(now, Date.parse(sent.at) + 1);
    return { ...rest, calledRunAt, waiting: runFor(failed ? joined(sent, late) : late, calledRunAt, now, at) };
  }
  return { ...rest, calledRunAt, ...(failed && total(sent) > 0 && { unsent: joined(sent, undefined) }) };
}
