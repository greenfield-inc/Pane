import { describe, expect, it } from 'vitest';
import type { SessionLaterMessage } from '../../../shared/types/orchestrationSession';
import { SessionTimers, type LaterDelivery } from './sessionTimers';

interface FakeSession { id: string; name: string; snoozeUntil?: number; snoozeMessage?: string; later: SessionLaterMessage[] }

function host(sessions: FakeSession[], deliveries: LaterDelivery[]) {
  let now = 1_000_000;
  const sent: Array<[string, string]> = [];
  const timers = new SessionTimers({
    now: () => now,
    timers: () => sessions.map(({ snoozeMessage: _message, ...session }) => ({ ...session, later: [...session.later] })),
    wake: async sessionId => {
      const session = sessions.find(item => item.id === sessionId)!;
      if (session.snoozeMessage) session.later.push({ id: `wake-${sessionId}`, at: new Date(now).toISOString(), message: session.snoozeMessage });
      delete session.snoozeUntil;
    },
    settleLater: async (sessionId, id, outcome) => {
      const session = sessions.find(item => item.id === sessionId)!;
      session.later = outcome === 'sent' ? session.later.filter(item => item.id !== id) : session.later.map(item => item.id === id ? { ...item, due: true } : item);
    },
    deliver: async (sessionId, message) => {
      const outcome = deliveries.shift() ?? 'delivered';
      if (outcome === 'delivered') sent.push([sessionId, message]);
      return outcome;
    },
    onChanged: () => () => undefined,
  });
  return { timers, sent, advance: (ms: number) => { now += ms; } };
}

describe('SessionTimers', () => {
  it('wakes a snooze when its time comes and sends its wake-up message', async () => {
    const sessions: FakeSession[] = [{ id: 's1', name: 'Price sync', snoozeUntil: 1_060_000, snoozeMessage: 'Check the nightly run.', later: [] }];
    const { timers, sent, advance } = host(sessions, []);
    await timers.tick();
    expect(sessions[0].snoozeUntil).toBe(1_060_000);
    advance(60_000);
    await timers.tick();
    expect(sessions[0].snoozeUntil).toBeUndefined();
    expect(sent).toEqual([['s1', 'Check the nightly run.']]);
    expect(sessions[0].later).toEqual([]);
  });

  it('keeps a message the agent could not take, marks it due and tries again after 30 seconds', async () => {
    const sessions: FakeSession[] = [{ id: 's1', name: 'Docs', later: [{ id: 'm1', at: new Date(1_000_000).toISOString(), message: 'Ship it.' }] }];
    const { timers, sent, advance } = host(sessions, ['busy']);
    await timers.tick();
    expect(sent).toEqual([]);
    expect(sessions[0].later[0].due).toBe(true);
    advance(10_000);
    await timers.tick();
    expect(sent).toEqual([]);
    advance(25_000);
    await timers.tick();
    expect(sent).toEqual([['s1', 'Ship it.']]);
    expect(sessions[0].later).toEqual([]);
  });

  it('drops a message whose Session has no agent tab any more', async () => {
    const sessions: FakeSession[] = [{ id: 's1', name: 'Docs', later: [{ id: 'm1', at: new Date(999_000).toISOString(), message: 'Hello.' }] }];
    const { timers, sent } = host(sessions, ['gone']);
    await timers.tick();
    expect(sent).toEqual([]);
    expect(sessions[0].later).toEqual([]);
  });

  it('leaves a message whose time has not come', async () => {
    const sessions: FakeSession[] = [{ id: 's1', name: 'Docs', later: [{ id: 'm1', at: new Date(1_120_000).toISOString(), message: 'Later.' }] }];
    const { timers, sent, advance } = host(sessions, []);
    await timers.tick();
    expect(sent).toEqual([]);
    advance(120_000);
    await timers.tick();
    expect(sent).toEqual([['s1', 'Later.']]);
  });
});
