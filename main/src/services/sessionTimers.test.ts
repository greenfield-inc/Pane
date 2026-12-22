import { describe, expect, it } from 'vitest';
import { SessionTimers } from './sessionTimers';

describe('SessionTimers', () => {
  it('wakes a snooze when its time comes, not before', async () => {
    let now = 1_000_000;
    const sessions = [{ id: 's1', name: 'Price sync', snoozeUntil: 1_060_000 }];
    const woken: string[] = [];
    const timers = new SessionTimers({
      now: () => now,
      timers: () => sessions,
      wake: async sessionId => { woken.push(sessionId); sessions.length = 0; },
      onChanged: () => () => undefined,
    });
    await timers.tick();
    expect(woken).toEqual([]);
    now += 60_000;
    await timers.tick();
    expect(woken).toEqual(['s1']);
  });
});
