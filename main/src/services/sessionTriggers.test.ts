import { describe, expect, it, vi } from 'vitest';
import { PaneError } from '../../../shared/paneError';
import { triggerFailed, type SessionTrigger, type SessionTriggerInput, type SessionTriggerSent } from '../../../shared/types/sessionTrigger';
import { SessionTriggerRunner, computedTrigger, pausedTrigger, savedTrigger, stoppedTrigger, takeDue, type SessionWithTriggers, type TriggerSend } from './sessionTriggers';

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const MACHINE = 'Studio Mac';

function trigger(fields: Partial<SessionTrigger> = {}): SessionTrigger {
  return { id: 't1', name: 'Morning brief', prompt: 'Write the brief.', cron: '30 7 * * *', enabled: true, countedTo: iso(at(14, 8)), runs: [], ...fields };
}

function setupRunner(triggers: SessionTrigger[], answers: Array<TriggerSend | Promise<TriggerSend>>, agent = 'claude', start = at(15, 7, 30)) {
  let now = start;
  const session: SessionWithTriggers = { id: 's1', name: 'Docs', agent, triggers };
  const sent: string[] = [];
  const wanted: Array<() => boolean> = [];
  const ended: string[] = [];
  const notes: SessionTriggerSent[] = [];
  const sendIds: string[] = [];
  const disk = { full: false };
  const runner = new SessionTriggerRunner({
    machine: MACHINE,
    now: () => now,
    triggers: () => [session],
    advance: async (_sessionId, id, change, note) => {
      if (disk.full) throw new Error('ENOSPC');
      session.triggers = session.triggers.flatMap(item => item.id === id ? [change(item)].filter(changed => changed !== null) : [item]);
      if (note) notes.push(note);
    },
    send: async (_sessionId, text, sendId, stillWanted) => {
      sendIds.push(sendId);
      wanted.push(stillWanted);
      const answer = await (answers.shift() ?? { state: 'sent' });
      if (answer.state === 'sent') sent.push(text);
      return answer;
    },
    runEnded: sessionId => { ended.push(sessionId); },
    pauseAgain: async () => false,
  });
  return { runner, session, sent, sendIds, wanted, ended, notes, disk, pass: async (ms = 0) => { now += ms; await runner.pass(); } };
}

describe('takeDue', () => {
  it('does nothing before its time or while paused', () => {
    expect(takeDue(trigger(), at(15, 7, 29), MACHINE)).toBeNull();
    expect(takeDue(trigger({ enabled: false }), at(16, 8), MACHINE)).toBeNull();
  });

  it('queues the run at its time', () => {
    expect(takeDue(trigger(), at(15, 7, 30), MACHINE)).toMatchObject({ countedTo: iso(at(15, 7, 30)), waiting: { at: iso(at(15, 7, 30)) }, runs: [] });
    expect(takeDue(trigger(), at(15, 7, 30), MACHINE)?.waiting?.late).toBeUndefined();
  });

  it('after a sleep runs the latest time once and records the earlier ones as skipped', () => {
    const next = takeDue(trigger(), at(17, 11, 4), MACHINE);
    expect(next?.waiting).toEqual({ at: iso(at(17, 7, 30)), late: 'away' });
    expect(next?.runs).toEqual([16, 15].map(day => ({ at: iso(at(day, 7, 30)), status: 'skipped', detail: 'Studio Mac was asleep or Pane was closed until 11:04 AM' })));
  });

  it('skips a run that is half an interval late or more', () => {
    const next = takeDue(trigger(), at(15, 19, 30), MACHINE);
    expect(next?.waiting).toBeUndefined();
    expect(next?.runs).toMatchObject([{ at: iso(at(15, 7, 30)), status: 'skipped' }]);
    expect(next?.countedTo).toBe(iso(at(15, 7, 30)));
  });

  it('replaces a run that still waits, without compacting twice', () => {
    const next = takeDue(trigger({ waiting: { at: iso(at(14, 7, 30)), late: 'busy', compactedAt: iso(at(14, 7, 31)) } }), at(15, 7, 30), MACHINE);
    expect(next?.waiting).toEqual({ at: iso(at(15, 7, 30)), compactedAt: iso(at(14, 7, 31)) });
    expect(next?.runs).toEqual([{ at: iso(at(14, 7, 30)), status: 'skipped', detail: 'Its agent was still busy when the next run came due' }]);
  });

  it('drops a run that was still waiting before a long sleep, even when the newest time is too late to run', () => {
    const next = takeDue(trigger({ waiting: { at: iso(at(14, 7, 30)), late: 'busy' } }), at(17, 20), MACHINE);
    expect(next?.waiting).toBeUndefined();
    expect(next?.runs.map(run => [run.at, run.status])).toEqual([17, 16, 15, 14].map(day => [iso(at(day, 7, 30)), 'skipped']));
  });

  it('keeps ten runs', () => {
    const next = takeDue(trigger({ cron: '0 * * * *' }), at(16, 8), MACHINE);
    expect(next?.runs).toHaveLength(10);
  });
});

describe('a one-time trigger', () => {
  const once = (fields: Partial<SessionTrigger> = {}) => trigger({ id: 'o1', name: 'Post the summary', prompt: 'Post the summary.', cron: undefined, at: iso(at(15, 14)), countedTo: iso(at(15, 14) - 1), ...fields });

  it('comes due at its time, and goes however late', () => {
    expect(takeDue(once(), at(15, 13, 59), MACHINE)).toBeNull();
    expect(takeDue(once(), at(15, 14), MACHINE)).toMatchObject({ waiting: { at: iso(at(15, 14)) }, countedTo: iso(at(15, 14)) });
    expect(takeDue(once(), at(17, 9), MACHINE)?.waiting).toEqual({ at: iso(at(15, 14)), late: 'away' });
    expect(takeDue(once({ countedTo: iso(at(15, 14)) }), at(17, 9), MACHINE)).toBeNull();
    expect(computedTrigger(once(), at(15, 8))).toMatchObject({ nextRunAt: iso(at(15, 14)), scheduleText: 'Once' });
  });

  it('is named from its message, needs exactly one of a time or a schedule, and a time within a year', () => {
    const base: SessionTriggerInput = { prompt: 'Check whether the price list arrived, then import it into the catalog.', at: iso(at(15, 14)), compact: false, enabled: true };
    const session = { name: 'Docs', agent: 'claude' as const, triggers: [trigger()] };
    expect(savedTrigger('o2', base, undefined, session, at(15, 8))).toMatchObject({ name: 'Check whether the price list arrived,…', at: iso(at(15, 14)), countedTo: iso(at(15, 8)) });
    // Its name may repeat a repeating trigger's: only repeating triggers are called by name.
    expect(savedTrigger('o2', { ...base, name: 'Morning brief' }, undefined, session, at(15, 8)).name).toBe('Morning brief');
    const code = (fields: Partial<SessionTriggerInput>) => { try { savedTrigger('o2', { ...base, ...fields }, undefined, session, at(15, 8)); return 'saved'; } catch (error) { return error instanceof PaneError ? error.code : error; } };
    expect(code({ cron: '0 9 * * 1' })).toBe('ERR_TRIGGER_SCHEDULE');
    expect(code({ at: undefined })).toBe('ERR_TRIGGER_SCHEDULE');
    expect(code({ at: iso(at(15, 8) + 400 * 86_400_000) })).toBe('ERR_TRIGGER_TIME');
  });

  it('is named Message when its message leaves no name', () => {
    const session = { name: 'Docs', agent: 'claude' as const, triggers: [] };
    for (const prompt of ['.', '.\nThe rest.', ' . ']) expect(savedTrigger('o2', { prompt, at: iso(at(15, 14)), compact: false, enabled: true }, undefined, session, at(15, 8)).name).toBe('Message');
  });

  it('given a new time while waiting for a busy agent, no longer goes at the old one; Send now still does', () => {
    const session = { name: 'Docs', agent: 'claude' as const, triggers: [] };
    const input = { prompt: 'Post the summary.', at: iso(at(16, 9)), compact: false, enabled: true };
    const waiting = once({ waiting: { at: iso(at(15, 14)), late: 'busy' as const } });
    const moved = savedTrigger('o1', input, waiting, session, at(15, 14, 5));
    expect(moved.waiting).toBeUndefined();
    expect(takeDue(moved, at(15, 20), MACHINE)).toBeNull();
    expect(takeDue(moved, at(16, 9), MACHINE)?.waiting?.at).toBe(iso(at(16, 9)));
    expect(savedTrigger('o1', input, once({ waiting: { at: iso(at(15, 14, 4)), manual: true } }), session, at(15, 14, 5)).waiting).toBeDefined();
    // The same time, as when only the message changes, keeps the run that waits.
    expect(savedTrigger('o1', { ...input, at: waiting.at }, waiting, session, at(15, 14, 5)).waiting).toEqual(waiting.waiting);
  });

  it('keeps who set it through an edit', () => {
    const session = { name: 'Docs', agent: 'claude' as const, triggers: [] };
    const setBy = { by: 'agent' as const, at: iso(at(15, 8)), agent: 'Claude', why: 'The file comes by 1 PM.' };
    const previous = savedTrigger('o2', { prompt: 'Go.', at: iso(at(15, 14)), compact: false, enabled: true }, undefined, session, at(15, 8), setBy);
    const edited = savedTrigger('o2', { prompt: 'Go now.', at: iso(at(15, 15)), compact: false, enabled: true }, previous, session, at(15, 9), { by: 'person', at: iso(at(15, 9)) });
    expect(edited.setBy).toEqual(setBy);
    // Named from its new message.
    expect(edited.name).toBe('Go now');
  });

  it('leaves the Session once sent, noting where the chat message came from', async () => {
    const { session, sent, notes, pass } = setupRunner([once({ setBy: { by: 'agent', at: iso(at(15, 8)), agent: 'Claude' } })], [], 'claude', at(15, 14));
    await pass();
    expect(sent).toEqual(['Post the summary.']);
    expect(session.triggers).toEqual([]);
    expect(notes).toEqual([{ text: 'Post the summary.', at: iso(at(15, 14)), setBy: 'agent', setAt: iso(at(15, 8)), agent: 'Claude' }]);
  });

  it('stays, failed, when it does not reach the agent', async () => {
    const { session, sent, pass } = setupRunner([once()], [{ state: 'failed', reason: 'Claude needs you to sign in again.' }], 'claude', at(15, 14));
    await pass();
    expect(sent).toEqual([]);
    expect(session.triggers).toHaveLength(1);
    expect(triggerFailed(session.triggers[0])).toBe(true);
    // Send again: a run waits, and once sent the trigger goes.
    session.triggers = [{ ...session.triggers[0], waiting: { at: iso(at(15, 14, 5)), manual: true } }];
    await pass(5_000);
    expect(session.triggers).toEqual([]);
  });
});

describe('savedTrigger', () => {
  const input: SessionTriggerInput = { name: ' Brief ', prompt: 'Go.', cron: '0 9 * * 1-5', compact: true, compactMessage: 'Keep the\ndecisions.', enabled: true };
  const session = { name: 'Docs', agent: 'claude' as const, triggers: [trigger()] };
  const code = (save: () => void) => { try { save(); return 'saved'; } catch (error) { return error instanceof PaneError ? error.code : error; } };

  it('keeps the compaction message on one line, and only for an agent that reads it', () => {
    expect(savedTrigger('t2', input, undefined, session, at(15, 8))).toMatchObject({ name: 'Brief', compact: true, compactMessage: 'Keep the decisions.', countedTo: iso(at(15, 8)) });
    expect(savedTrigger('t2', input, undefined, { ...session, agent: 'codex' }, at(15, 8)).compactMessage).toBeUndefined();
  });

  it('refuses what it cannot run', () => {
    const save = (fields: Partial<SessionTriggerInput>, agent: 'claude' | 'cursor' = 'claude') => code(() => savedTrigger('t2', { ...input, ...fields }, undefined, { ...session, agent }, at(15, 8)));
    expect(save({ cron: '*/5 * * * *' })).toBe('ERR_TRIGGER_SCHEDULE');
    expect(save({ prompt: ' ' })).toBe('ERR_TRIGGER_PROMPT');
    expect(save({ name: 'morning BRIEF' })).toBe('ERR_TRIGGER_NAME_TAKEN');
    expect(save({}, 'cursor')).toBe('ERR_TRIGGER_COMPACT');
  });

  it('counts from now when its schedule changes or it is turned on, and keeps its history', () => {
    const previous = trigger({ id: 't2', runs: [{ at: iso(at(14, 7, 30)), status: 'ok', detail: 'Sent' }] });
    const same = { ...input, cron: previous.cron };
    expect(savedTrigger('t2', same, previous, session, at(15, 8))).toMatchObject({ countedTo: previous.countedTo, runs: previous.runs });
    expect(savedTrigger('t2', input, previous, session, at(15, 8)).countedTo).toBe(iso(at(15, 8)));
    expect(savedTrigger('t2', same, { ...previous, enabled: false }, session, at(15, 8)).countedTo).toBe(iso(at(15, 8)));
  });

  it('pausing drops a scheduled run that waits, but not Run now', () => {
    expect(pausedTrigger(trigger({ waiting: { at: iso(at(15, 7, 30)) } }))).toMatchObject({ enabled: false, runs: [{ status: 'skipped' }] });
    expect(pausedTrigger(trigger({ waiting: { at: iso(at(15, 7, 30)), manual: true } })).waiting).toBeDefined();
    expect(computedTrigger(trigger({ enabled: false }), at(15, 7)).nextRunAt).toBeUndefined();
  });
});

describe('a trigger that stops by itself', () => {
  const HOUR = 60 * 60_000;
  const hourly = (fields: Partial<SessionTrigger> = {}) => trigger({ cron: '0 * * * *', countedTo: iso(at(15, 7)), limit: 2, ...fields });
  const input: SessionTriggerInput = { name: 'Morning brief', prompt: 'Write the brief.', cron: '0 * * * *', compact: false, enabled: true };
  const session = { name: 'Docs', agent: 'claude' as const, triggers: [] };

  it('tells each run which one it is and how to say it is done, and stops with the last one', async () => {
    const { runner, session: ran, sent, notes, pass } = setupRunner([hourly({ until: 'the file is here' })], [], 'claude', at(15, 8));
    await pass();
    expect(sent[0]).toBe('Write the brief.\n\n(Pane trigger "Morning brief", run 1 of 2. It stops when the file is here. Once that is so, stop it: runpane sessions stop-trigger --session s1 --trigger t1 --why "<what you found>")');
    // The chat finds its trigger by the text that was sent.
    expect(notes[0].text).toBe(sent[0]);
    expect(ran.triggers[0]).toMatchObject({ enabled: true, sentRuns: 1 });
    await pass(HOUR);
    expect(sent[1]).toContain('run 2 of 2.');
    expect(ran.triggers[0]).toMatchObject({ enabled: false, sentRuns: 2, stopped: { at: iso(at(15, 9)), by: 'limit' } });
    // Never again: not on time, not after a long sleep, and nothing keeps the timer up for it.
    await pass(HOUR);
    await pass(90 * 24 * HOUR);
    expect(sent).toHaveLength(2);
    expect(runner.soonest()).toBe(Infinity);
  });

  it('counts only runs that were sent: not failed, skipped or Run now', async () => {
    const { session: ran, sent, pass } = setupRunner([hourly()], [{ state: 'failed', reason: 'Sign in again.' }], 'claude', at(15, 8));
    await pass();
    expect(ran.triggers[0].sentRuns).toBeUndefined();
    // Asleep over three runs: the last still goes, the two before it are skipped.
    await pass(3 * HOUR);
    expect(ran.triggers[0].runs.map(run => run.status)).toEqual(['ok', 'skipped', 'skipped', 'failed']);
    expect(ran.triggers[0].sentRuns).toBe(1);
    ran.triggers = [{ ...ran.triggers[0], waiting: { at: iso(at(15, 11, 5)), manual: true } }];
    await pass(5 * 60_000);
    expect(sent.at(-1)).toContain("an extra run, which doesn't count");
    expect(ran.triggers[0]).toMatchObject({ enabled: true, sentRuns: 1 });
  });

  it('sends one saved before limits as it always did, and never stops it', async () => {
    const { session: ran, sent, pass } = setupRunner([hourly({ limit: undefined })], [], 'claude', at(15, 8));
    for (let hour = 0; hour < 5; hour += 1) await pass(hour === 0 ? 0 : HOUR);
    expect(sent).toEqual(Array(5).fill('Write the brief.'));
    expect(ran.triggers[0].enabled).toBe(true);
  });

  it('skips a scheduled run that waits when it is stopped, and starts again from no runs', () => {
    const stopped = stoppedTrigger(hourly({ sentRuns: 1, waiting: { at: iso(at(15, 8)), late: 'busy' } }), { at: iso(at(15, 8, 5)), by: 'agent', agent: 'Claude' });
    expect(stopped).toMatchObject({ enabled: false, runs: [{ status: 'skipped', detail: 'Stopped before it was sent' }] });
    expect(takeDue(stopped, at(16, 8), MACHINE)).toBeNull();
    // Changing it leaves it stopped, even to a limit below its runs.
    expect(savedTrigger('t1', { ...input, limit: 1, enabled: false }, stopped, session, at(15, 9))).toMatchObject({ stopped: stopped.stopped, sentRuns: 1, limit: 1 });
    const again = savedTrigger('t1', input, stopped, session, at(15, 9));
    expect(again).toMatchObject({ enabled: true, limit: 2, countedTo: iso(at(15, 9)) });
    expect(again.stopped).toBeUndefined();
    expect(again.sentRuns).toBeUndefined();
    // Pausing and resuming isn't starting again.
    expect(savedTrigger('t1', input, hourly({ sentRuns: 1, enabled: false }), session, at(15, 9)).sentRuns).toBe(1);
  });

  it('keeps its limit when a client that knows of none saves it, and drops it when told to', () => {
    const previous = hourly({ limit: 4, until: 'the file is here', sentRuns: 2, setBy: { by: 'agent', at: iso(at(15, 7)), stops: true } });
    expect(savedTrigger('t1', input, previous, session, at(15, 9))).toMatchObject({ limit: 4, until: 'the file is here', sentRuns: 2, setBy: { stops: true } });
    const changed = savedTrigger('t1', { ...input, limit: null }, previous, session, at(15, 9));
    expect(changed).toMatchObject({ until: 'the file is here' });
    expect(changed.limit).toBeUndefined();
    expect(changed.setBy?.stops).toBeUndefined();
    // Given a time, it runs once and has nothing to stop.
    expect(savedTrigger('t1', { ...input, cron: undefined, at: iso(at(16, 9)) }, previous, session, at(15, 9)).limit).toBeUndefined();
  });

  it.each<[string, Partial<SessionTriggerInput>]>([
    ['a date', { until: 'Friday' }], ['no words', { until: ' ' }], ['no runs', { limit: 0 }], ['half a run', { limit: 1.5 }], ['runs already sent', { limit: 2 }], ['a one-time trigger', { cron: undefined, at: iso(at(16, 9)), limit: 3 }],
  ])('refuses %s as its limit', (_name, fields) => {
    expect(() => savedTrigger('t1', { ...input, ...fields }, hourly({ limit: 4, sentRuns: 2 }), session, at(15, 9))).toThrow(expect.objectContaining({ code: 'ERR_TRIGGER_STOPS' }));
  });
});

describe('SessionTriggerRunner', () => {
  const setup = (triggers: SessionTrigger[], answers: Array<TriggerSend | Promise<TriggerSend>>, agent = 'claude') => setupRunner(triggers, answers, agent);

  it('waits for a busy agent, then sends once', async () => {
    const { runner, session, sent, pass } = setup([trigger()], [{ state: 'busy' }, { state: 'busy' }]);
    await pass();
    expect(session.triggers[0].waiting?.late).toBe('busy');
    expect(runner.soonest()).toBe(at(15, 7, 30) + 30_000);
    await pass(10_000);
    await pass(20_000);
    expect(sent).toEqual([]);
    await pass(22 * 60_000);
    await pass(30_000);
    expect(sent).toEqual(['Write the brief.']);
    expect(session.triggers[0].runs).toEqual([{ at: iso(at(15, 7, 30)), status: 'waited', detail: 'Sent at 7:52 AM, when its agent finished' }]);
    expect(session.triggers[0].waiting).toBeUndefined();
  });

  it.each([
    ['claude', 'Keep the decisions.', '/compact Keep the decisions.'],
    ['claude', undefined, '/compact'],
    ['codex', 'Keep the decisions.', '/compact'],
  ])('compacts %s first (message %s), and sends the prompt once that ends', async (agent, compactMessage, expected) => {
    const { session, sent, ended, pass } = setup([trigger({ compact: true, compactMessage }), trigger({ id: 't2', name: 'Other', prompt: 'Other.' })], [{ state: 'sent' }, { state: 'busy' }], agent);
    await pass();
    expect(sent).toEqual([expected]);
    await pass(5_000);
    expect(sent).toEqual([expected]);
    expect(ended).toEqual([]);
    await pass(5_000);
    expect(sent).toEqual([expected, 'Write the brief.']);
    expect(session.triggers[0].runs).toMatchObject([{ status: 'ok', detail: 'Compacted, then sent' }]);
    await pass(5_000);
    expect(sent).toEqual([expected, 'Write the brief.', 'Other.']);
  });

  it('is not sent when the person pauses it while Pane tries a busy agent', async () => {
    let answer!: (result: TriggerSend) => void;
    const { session, sent, wanted, pass } = setup([trigger()], [new Promise<TriggerSend>(resolve => { answer = resolve; })]);
    const trying = pass();
    await expect.poll(() => wanted[0]?.()).toBe(true);
    session.triggers = session.triggers.map(pausedTrigger);
    // A terminal checks this right before it types.
    expect(wanted[0]()).toBe(false);
    answer({ state: 'busy' });
    await trying;
    await pass(30_000);
    expect(sent).toEqual([]);
    expect(session.triggers[0].waiting).toBeUndefined();
  });

  it('does not compact an agent that has no /compact', async () => {
    const { sent, pass } = setup([trigger({ compact: true })], [], 'cursor');
    await pass();
    expect(sent).toEqual(['Write the brief.']);
  });

  it.each<TriggerSend>([{ state: 'sent' }, { state: 'failed', reason: 'Not seen to arrive.' }])('waits when a run\'s result ($state) cannot be saved, then saves it without sending again', async result => {
    let now = at(15, 7, 30);
    let full = true;
    const session: SessionWithTriggers = { id: 's1', name: 'Docs', agent: 'claude', triggers: [trigger({ waiting: { at: iso(now) }, countedTo: iso(now) })] };
    const send = vi.fn(async () => result);
    const runner = new SessionTriggerRunner({
      machine: MACHINE, now: () => now,
      triggers: () => [session],
      advance: async (_sessionId, _id, change) => {
        if (full) throw new Error('ENOSPC');
        session.triggers = session.triggers.map(item => change(item) ?? item);
      },
      send,
      runEnded: () => undefined,
      pauseAgain: async () => false,
    });
    await expect(runner.pass()).rejects.toThrow('ENOSPC');
    expect(runner.soonest()).toBe(now + 30_000);
    full = false;
    now += 30_000;
    await runner.pass();
    expect(send).toHaveBeenCalledTimes(1);
    expect(session.triggers[0]).toMatchObject({ runs: [{ status: result.state === 'sent' ? 'ok' : 'failed' }] });
    expect(session.triggers[0].waiting).toBeUndefined();
  });

  it('sends a message that was changed before the old one\'s result could be saved', async () => {
    const due = iso(at(15, 7, 30));
    const { session, sent, sendIds, notes, disk, pass } = setup([trigger({ cron: undefined, at: due, countedTo: due, waiting: { at: due } })], []);
    disk.full = true;
    await expect(pass()).rejects.toThrow('ENOSPC');
    disk.full = false;
    session.triggers = session.triggers.map(item => ({ ...item, prompt: 'Write the other brief.' }));
    await pass(30_000);
    expect(sent).toEqual(['Write the brief.', 'Write the other brief.']);
    // A chat refuses another message under an ID it already took.
    expect(new Set(sendIds).size).toBe(2);
    expect(notes).toMatchObject([{ text: 'Write the other brief.' }]);
    expect(session.triggers).toEqual([]);
  });

  it('is not typed with its old message once the person has changed it', async () => {
    const { session, wanted, pass } = setup([trigger()], [{ state: 'busy' }]);
    await pass();
    expect(wanted[0]()).toBe(true);
    session.triggers = session.triggers.map(item => ({ ...item, prompt: 'Write the other brief.' }));
    expect(wanted[0]()).toBe(false);
  });

  it('records a failure with its reason, and fails an agent that stops again after Pane started it', async () => {
    const refused = setup([trigger()], [{ state: 'failed', reason: 'Claude needs you to sign in again.' }]);
    await refused.pass();
    expect(refused.session.triggers[0].runs).toEqual([{ at: iso(at(15, 7, 30)), status: 'failed', detail: 'Claude needs you to sign in again.' }]);
    const stopping = setup([trigger()], [{ state: 'starting' }, { state: 'starting' }]);
    await stopping.pass();
    expect(stopping.session.triggers[0].waiting).toBeDefined();
    await stopping.pass(5_000);
    expect(stopping.session.triggers[0].runs).toMatchObject([{ status: 'failed' }]);
  });
});
