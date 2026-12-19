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

  it('finds the tile a Session is dropped on', () => {
    const tiles = [{ id: null, x: 0, y: 100, width: 60, height: 70 }, { id: 'shop', x: 64, y: 100, width: 60, height: 70 }];
    expect(tileAt(tiles, 90, 130)).toBe('shop');
    expect(tileAt(tiles, 10, 130)).toBeNull();
    expect(tileAt(tiles, 10, 300)).toBeUndefined();
  });
});
