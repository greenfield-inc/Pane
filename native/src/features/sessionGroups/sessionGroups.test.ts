import { describe, expect, it } from 'vitest';

import { groupCounts, listedRows, sessionClock, snoozedRows, tileAt } from './sessionGroups';

const row = (id: string, session: { groupId?: string; snooze?: { until: string; at: string } }, waiting = 0) => ({ id, session, waiting });

describe('Session Groups on the phone', () => {
  const rows = [
    row('checkout', { groupId: 'shop' }, 2),
    row('pricing', { groupId: 'shop', snooze: { until: '2026-12-18T17:00:00Z', at: '2026-12-16T10:00:00Z' } }, 1),
    row('banners', { snooze: { until: '2026-12-17T08:00:00Z', at: '2026-12-16T10:00:00Z' } }),
    row('docs', {}, 1),
  ];

  it('lists unsnoozed rows, only the chosen group’s when one is chosen', () => {
    expect(listedRows(rows, null).map(item => item.id)).toEqual(['checkout', 'docs']);
    expect(listedRows(rows, 'shop').map(item => item.id)).toEqual(['checkout']);
  });

  it('lists snoozed rows soonest first, in the chosen group', () => {
    expect(snoozedRows(rows, null).map(item => item.id)).toEqual(['banners', 'pricing']);
    expect(snoozedRows(rows, 'shop').map(item => item.id)).toEqual(['pricing']);
  });

  it('counts each group’s Sessions, and what waits on you outside its snoozed ones', () => {
    expect([...groupCounts(rows)]).toEqual([['shop', { sessions: 2, waiting: 2 }]]);
  });

  it('shows the soonest message or check-back on the clock', () => {
    const now = Date.parse('2026-12-16T10:00:00Z');
    expect(sessionClock({}, now)).toBeNull();
    expect(sessionClock({
      later: [{ id: 'a', at: '2026-12-16T18:00:00Z', message: 'Post the summary' }],
      checkBack: { at: '2026-12-16T10:30:00Z', reason: 'CI run' },
    }, now)).toEqual({ kind: 'check-back', at: Date.parse('2026-12-16T10:30:00Z'), text: 'CI run' });
  });

  it('shows the next trigger, or one that did not run before anything else', () => {
    const now = Date.parse('2026-12-16T10:00:00Z');
    const brief = { id: 't', name: 'Morning brief', prompt: 'Go', cron: '0 11 * * *', enabled: true, countedTo: '2026-12-16T09:00:00Z', nextRunAt: '2026-12-16T11:00:00Z', runs: [] };
    const later = [{ id: 'a', at: '2026-12-16T10:15:00Z', message: 'Post the summary' }];
    expect(sessionClock({ triggers: [brief] }, now)).toEqual({ kind: 'trigger', at: Date.parse('2026-12-16T11:00:00Z'), text: 'Morning brief' });
    expect(sessionClock({ later, triggers: [brief] }, now)?.kind).toBe('later');
    const failed = { ...brief, runs: [{ at: '2026-12-15T11:00:00Z', status: 'failed' as const, detail: 'Sign in again.' }] };
    expect(sessionClock({ later, triggers: [failed] }, now)).toMatchObject({ kind: 'trigger', failed: true });
    expect(sessionClock({ triggers: [{ ...brief, enabled: false, nextRunAt: undefined }] }, now)).toBeNull();
  });

  it('finds the tile a Session is dropped on', () => {
    const tiles = [{ id: null, x: 0, y: 100, width: 60, height: 70 }, { id: 'shop', x: 64, y: 100, width: 60, height: 70 }];
    expect(tileAt(tiles, 90, 130)).toBe('shop');
    expect(tileAt(tiles, 10, 130)).toBeNull();
    expect(tileAt(tiles, 10, 300)).toBeUndefined();
  });
});
