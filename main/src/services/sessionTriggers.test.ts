import { describe, expect, it } from 'vitest';
import { PaneError } from '../../../shared/paneError';
import { triggerFailed, type SessionTrigger, type SessionTriggerInput, type SessionTriggerSent } from '../../../shared/types/sessionTrigger';
import { webhookRunNow, withWebhookCall } from './webhooks/webhookRuns';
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
  const ended: string[] = [];
  const notes: SessionTriggerSent[] = [];
  const runner = new SessionTriggerRunner({
    machine: MACHINE,
    now: () => now,
    triggers: () => [session],
    advance: async (_sessionId, id, change, note) => {
      session.triggers = session.triggers.flatMap(item => item.id === id ? [change(item)].filter(changed => changed !== null) : [item]);
      if (note) notes.push(note);
    },
    send: async (_sessionId, text) => {
      const answer = await (answers.shift() ?? { state: 'sent' });
      if (answer.state === 'sent') sent.push(text);
      return answer;
    },
    runEnded: sessionId => { ended.push(sessionId); },
    pauseAgain: async () => false,
  });
  return { runner, session, sent, ended, notes, pass: async (ms = 0) => { now += ms; await runner.pass(); } };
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

describe('a webhook trigger', () => {
  const webhook = { from: 'github' as const, repository: 'octo-org/example-app', result: 'failure' as const };
  const hook = (fields: Partial<SessionTrigger> = {}) => trigger({ id: 'w1', name: 'CI broke on main', prompt: 'Find the cause.', cron: undefined, webhook, ...fields });
  const call = (id: string) => ({ at: iso(at(15, 7, 30)), values: [{ name: 'run id', value: id }] });
  const MINUTE = 60_000;

  it('never comes due by the clock', () => {
    expect(takeDue(hook(), at(30, 8), MACHINE)).toBeNull();
    expect(computedTrigger(hook(), at(15, 8))).toMatchObject({ nextRunAt: undefined, scheduleText: 'When a workflow fails on the default branch of octo-org/example-app' });
  });

  it('waits a minute for more calls, sends one message for them all, and runs again ten minutes later at the soonest', async () => {
    const { session, sent, notes, runner, pass } = setupRunner([hook()], []);
    const arrive = (id: string, ms: number) => { session.triggers = [withWebhookCall(session.triggers[0], call(id), at(15, 7, 30) + ms)]; };
    arrive('1', 0);
    await pass(30_000);
    expect(sent).toEqual([]);
    expect(runner.soonest()).toBe(at(15, 7, 31));
    for (const id of ['2', '3', '4', '5', '6', '7']) arrive(id, 30_000);
    await pass(30_000);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^Find the cause\.\n\n\(Pane trigger "CI broke on main", started by 7 webhook calls, the last 5 shown\./);
    expect(sent[0]).not.toContain('"2"');
    expect(sent[0]).toContain('call 7, received');
    expect(notes).toMatchObject([{ name: 'CI broke on main', text: sent[0] }]);
    expect(session.triggers[0]).toMatchObject({ calledRunAt: iso(at(15, 7, 31)), runs: [{ status: 'ok' }] });
    expect(session.triggers[0].waiting).toBeUndefined();

    arrive('8', 2 * MINUTE);
    await pass(5 * MINUTE);
    expect(sent).toHaveLength(1);
    await pass(5 * MINUTE);
    expect(sent).toHaveLength(2);
  });

  it('gives a call that comes while its run goes out a run of its own, and keeps the calls of a run that failed for the next', async () => {
    let answer: (send: TriggerSend) => void = () => undefined;
    const going = new Promise<TriggerSend>(resolve => { answer = resolve; });
    const { session, sent, pass } = setupRunner([hook({ waiting: { at: iso(at(15, 7, 29)), calls: [call('1')] } })], [going]);
    const first = pass();
    await Promise.resolve();
    session.triggers = [withWebhookCall(session.triggers[0], call('2'), at(15, 7, 30))];
    answer({ state: 'sent' });
    await first;
    expect(sent[0]).toContain('"1"');
    expect(sent[0]).not.toContain('"2"');
    expect(session.triggers[0].waiting).toEqual({ at: iso(at(15, 7, 30)), after: iso(at(15, 7, 40)), calls: [call('2')] });

    const second = setupRunner([hook({ waiting: { at: iso(at(15, 7, 29)), calls: [call('3')], moreCalls: 2 } })], [{ state: 'failed', reason: 'It is signed out.' }]);
    await second.pass();
    expect(second.session.triggers[0]).toMatchObject({ unsent: { calls: [call('3')], moreCalls: 2 }, runs: [{ status: 'failed', detail: 'It is signed out.' }] });
    expect(second.session.triggers[0].waiting).toBeUndefined();
    const again = webhookRunNow(second.session.triggers[0], at(15, 7, 32));
    expect(again).toMatchObject({ waiting: { manual: true, calls: [call('3')], moreCalls: 2 } });
    expect(again.unsent).toBeUndefined();
    // Paused, what was kept goes.
    expect(pausedTrigger(second.session.triggers[0]).unsent).toBeUndefined();
  });

  it('keeps a call that comes while its agent is found busy or is told to compact', async () => {
    const cases: Array<[Partial<SessionTrigger>, TriggerSend]> = [[{}, { state: 'busy' }], [{ compact: true }, { state: 'sent' }]];
    for (const [fields, answer] of cases) {
      let settle: (send: TriggerSend) => void = () => undefined;
      const { session, sent, pass } = setupRunner([hook({ ...fields, waiting: { at: iso(at(15, 7, 29)), calls: [call('1')] } })], [new Promise<TriggerSend>(resolve => { settle = resolve; })]);
      const first = pass();
      await Promise.resolve();
      session.triggers = [withWebhookCall(session.triggers[0], call('2'), at(15, 7, 30))];
      settle(answer);
      await first;
      expect(session.triggers[0].waiting).toMatchObject({ calls: [call('1'), call('2')], ...(answer.state === 'busy' ? { late: 'busy' } : { compactedAt: iso(at(15, 7, 30)) }) });
      await pass(31_000);
      expect(sent.at(-1)).toContain('"2"');
      expect(session.triggers[0].waiting).toBeUndefined();
    }
  });

  it('paused or deleted while the pass was sending to another Session, sends nothing', async () => {
    const waiting = { at: iso(at(15, 7, 29)), calls: [call('1')] };
    const sessions: SessionWithTriggers[] = ['s1', 's2', 's3'].map(id => ({ id, name: id, agent: 'claude', triggers: [hook({ id: `hook-${id}`, waiting })] }));
    const sent: string[] = [];
    const runner = new SessionTriggerRunner({
      machine: MACHINE, now: () => at(15, 7, 30), triggers: () => sessions.map(session => ({ ...session })), advance: async () => undefined, runEnded: () => undefined, pauseAgain: async () => false,
      send: async sessionId => {
        sent.push(sessionId);
        sessions[1].triggers = [];
        sessions[2].triggers = sessions[2].triggers.map(pausedTrigger);
        return { state: 'sent' };
      },
    });
    await runner.pass();
    expect(sent).toEqual(['s1']);
  });

  it('paused or changed while its run went out, has the run on record as sent, and keeps the gap after it', async () => {
    const session = { name: 'Docs', agent: 'claude' as const, triggers: [] };
    const other = { ...webhook, repository: 'octo-org/another' };
    const changes: Array<(current: SessionTrigger) => SessionTrigger> = [
      pausedTrigger,
      current => savedTrigger('w1', { name: current.name, prompt: current.prompt, webhook: other, compact: false, enabled: true }, current, session, at(15, 7, 30)),
    ];
    for (const change of changes) {
      let settle: (send: TriggerSend) => void = () => undefined;
      const fixture = setupRunner([hook({ waiting: { at: iso(at(15, 7, 29)), calls: [call('1')] } })], [new Promise<TriggerSend>(resolve => { settle = resolve; })]);
      const pass = fixture.pass();
      await Promise.resolve();
      fixture.session.triggers = fixture.session.triggers.map(change);
      expect(fixture.session.triggers[0]).toMatchObject({ runs: [{ status: 'skipped' }] });
      expect(fixture.session.triggers[0].waiting).toBeUndefined();
      // A call for what it waits for now: its run keeps the gap too.
      if (fixture.session.triggers[0].enabled) fixture.session.triggers = fixture.session.triggers.map(item => withWebhookCall(item, call('2'), at(15, 7, 30)));
      settle({ state: 'sent' });
      await pass;
      if (fixture.session.triggers[0].enabled) expect(fixture.session.triggers[0].waiting).toEqual({ at: iso(at(15, 7, 30)), after: iso(at(15, 7, 40)), calls: [call('2')] });
      expect(fixture.session.triggers[0]).toMatchObject({ calledRunAt: iso(at(15, 7, 30)), sentRuns: 1, runs: [{ at: iso(at(15, 7, 29)), status: 'ok' }] });
      expect(fixture.session.triggers[0].runs).toHaveLength(1);
    }
  });

  it('is not held up by a clock that was wrong', async () => {
    const month = 30 * 24 * 60 * MINUTE;
    expect(withWebhookCall(hook({ calledRunAt: iso(at(15, 7, 30) + month) }), call('1'), at(15, 7, 30)).waiting?.after).toBe(iso(at(15, 7, 40)));
    const { sent, pass } = setupRunner([hook({ waiting: { at: iso(at(15, 7, 29)), after: iso(at(15, 7, 30) + month), calls: [call('1')] } })], []);
    await pass();
    expect(sent).toHaveLength(1);
  });

  it('stopped and started again, leaves the calls of its last failed run behind', () => {
    const stopped = stoppedTrigger(hook({ unsent: { calls: [call('old')] } }), { at: iso(at(15, 8)), by: 'agent' });
    expect(stopped.unsent).toBeUndefined();
  });

  it('paused, skips the run its calls were waiting for', () => {
    const paused = pausedTrigger(withWebhookCall(hook(), call('1'), at(15, 7, 30)));
    expect(paused).toMatchObject({ enabled: false, runs: [{ status: 'skipped', detail: 'Paused before it was sent' }] });
    expect(paused.waiting).toBeUndefined();
    // Also when Run now was pressed first: a call that joined it makes it a run a pause stops.
    expect(pausedTrigger(withWebhookCall(webhookRunNow(hook(), at(15, 7, 29)), call('1'), at(15, 7, 30))).waiting).toBeUndefined();
  });

  it('can stop by itself, and says how before anything from outside', async () => {
    const { session, sent, pass } = setupRunner([hook({ limit: 1, waiting: { at: iso(at(15, 7, 29)), calls: [call('1')] } })], []);
    await pass();
    expect(sent[0].indexOf('stop-trigger')).toBeLessThan(sent[0].indexOf('[outside data'));
    expect(session.triggers[0]).toMatchObject({ enabled: false, stopped: { by: 'limit' }, sentRuns: 1 });
  });

  it('is saved with a repository it can read and nothing else that starts it', () => {
    const session = { name: 'Docs', agent: 'claude' as const, triggers: [trigger()] };
    const base: SessionTriggerInput = { name: 'CI broke on main', prompt: 'Find the cause.', webhook, compact: false, enabled: true };
    const code = (fields: Partial<SessionTriggerInput>) => { try { savedTrigger('w2', { ...base, ...fields }, undefined, session, at(15, 8)); return 'saved'; } catch (error) { return error instanceof PaneError ? error.code : error; } };
    expect(savedTrigger('w2', { ...base, webhook: { ...webhook, repository: ' https://github.com/octo-org/example-app.git ', branch: ' ' } }, undefined, session, at(15, 8)).webhook).toEqual(webhook);
    expect(code({ cron: '0 9 * * 1' })).toBe('ERR_TRIGGER_SCHEDULE');
    expect(code({ name: '' })).toBe('ERR_TRIGGER_NAME');
    expect(code({ name: 'morning brief' })).toBe('ERR_TRIGGER_NAME_TAKEN');
    for (const repository of ['', 'example-app', 'octo-org/..', 'octo org/app', 'octo-org/app;rm', '-x/app']) expect(code({ webhook: { ...webhook, repository } })).toBe('ERR_TRIGGER_WEBHOOK');
    for (const branch of ['a b', '-x', '../main', 'a..b', 'main;ls', '$(id)']) expect(code({ webhook: { ...webhook, branch } })).toBe('ERR_TRIGGER_WEBHOOK');
    for (const fields of [['data.apiKey'], ['token'], ['a b;c'], Array.from({ length: 9 }, (_, index) => `f${index}`)]) expect(code({ webhook: { from: 'signed', fields } })).toBe('ERR_TRIGGER_WEBHOOK');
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
    const { session, sent, pass } = setup([trigger()], [new Promise<TriggerSend>(resolve => { answer = resolve; })]);
    const trying = pass();
    await expect.poll(() => session.triggers[0].waiting).toBeDefined();
    session.triggers = session.triggers.map(pausedTrigger);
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

  it('waits before trying again when a run cannot be saved', async () => {
    const now = at(15, 7, 30);
    const runner = new SessionTriggerRunner({
      machine: MACHINE, now: () => now,
      triggers: () => [{ id: 's1', name: 'Docs', agent: 'claude', triggers: [trigger()] }],
      advance: async () => { throw new Error('ENOSPC'); },
      send: async () => ({ state: 'sent' }),
      runEnded: () => undefined,
      pauseAgain: async () => false,
    });
    await expect(runner.pass()).rejects.toThrow('ENOSPC');
    expect(runner.soonest()).toBe(now + 30_000);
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
