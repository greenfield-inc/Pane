import { describe, expect, it } from 'vitest';

import { groupCounts, listedRows, looksEverywhere, sessionClock, snoozedRows, tileAt, tilesToList } from './sessionGroups';

const row = (id: string, session: { groupId?: string; snooze?: { until: string; at: string } }, waiting = 0) => ({ id, session, waiting });

describe('Session Groups on the phone', () => {
  const rows = [
    row('checkout', { groupId: 'shop' }, 2),
    row('pricing', { groupId: 'shop', snooze: { until: '2026-12-18T17:00:00Z', at: '2026-12-16T10:00:00Z' } }, 1),
    row('banners', { snooze: { until: '2026-12-17T08:00:00Z', at: '2026-12-16T10:00:00Z' } }),
    row('docs', {}, 1),
  ];

  const groups = [{ id: 'shop', name: 'Shop', icon: { kind: 'letter' as const, letter: 'S' }, color: '#3c7aa8', position: 0, updatedAt: 1 }];

  it('lists unsnoozed rows under their own tile, with the grouped ones apart under No group', () => {
    const list = (some: typeof groups, chosen: string | null) => {
      const { own, grouped } = listedRows(rows, some, chosen);
      return [own.map(item => item.id), grouped.map(item => item.id)];
    };
    expect(list(groups, null)).toEqual([['docs'], ['checkout']]);
    expect(list(groups, 'shop')).toEqual([['checkout'], []]);
    expect(list([], null)).toEqual([['checkout', 'docs'], []]);
  });

  it('lists snoozed rows soonest first, under the chosen tile', () => {
    expect(snoozedRows(rows, [], null).map(item => item.id)).toEqual(['banners', 'pricing']);
    expect(snoozedRows(rows, groups, null).map(item => item.id)).toEqual(['banners']);
    expect(snoozedRows(rows, groups, 'shop').map(item => item.id)).toEqual(['pricing']);
  });

  it('counts each tile’s Sessions, No group’s too, and what waits on you outside its snoozed ones', () => {
    expect([...groupCounts(rows, groups)]).toEqual([['shop', { sessions: 2, waiting: 2 }], [null, { sessions: 2, waiting: 1 }]]);
  });

  it('looks in every group for a search or the Working filter, from No group only', () => {
    expect([looksEverywhere(null, 'dark', 'all'), looksEverywhere(null, '', 'working')]).toEqual([true, true]);
    expect([looksEverywhere(null, ' ', 'all'), looksEverywhere('shop', 'dark', 'working')]).toEqual([false, false]);
  });

  it('lists what needs you from every group, whichever tile is chosen', () => {
    for (const chosen of [null, 'shop', 'empty']) {
      const waiting = listedRows(rows.filter(one => one.waiting > 0), ...tilesToList(groups, chosen, '', 'needs'));
      expect([waiting.own.map(one => one.id), waiting.grouped]).toEqual([['checkout', 'docs'], []]);
      expect(snoozedRows(rows.filter(one => one.waiting > 0), ...tilesToList(groups, chosen, '', 'needs')).map(one => one.id)).toEqual(['pricing']);
    }
    expect(tilesToList(groups, 'shop', 'dark', 'working')).toEqual([groups, 'shop']);
  });

  it('shows the soonest trigger or check-back on the bolt', () => {
    const now = Date.parse('2026-12-16T10:00:00Z');
    const once = { id: 'a', name: 'Post the summary', prompt: 'Post the summary', at: '2026-12-16T18:00:00Z', enabled: true, countedTo: '2026-12-16T09:00:00Z', nextRunAt: '2026-12-16T18:00:00Z', runs: [] };
    expect(sessionClock({}, now)).toBeNull();
    expect(sessionClock({ triggers: [once], checkBack: { at: '2026-12-16T10:30:00Z', reason: 'CI run' } }, now))
      .toEqual({ kind: 'check-back', at: Date.parse('2026-12-16T10:30:00Z'), text: 'CI run' });
  });

  it('is blue for a trigger an agent set, until the Session is opened after it', () => {
    const now = Date.parse('2026-12-16T10:00:00Z');
    const set = { id: 'a', name: 'Check the import', prompt: 'Check the import', at: '2026-12-16T13:15:00Z', enabled: true, countedTo: '2026-12-16T09:00:00Z', nextRunAt: '2026-12-16T13:15:00Z', runs: [],
      setBy: { by: 'agent' as const, at: '2026-12-16T09:04:00Z', agent: 'Claude', why: 'The file comes by 1 PM.' } };
    expect(sessionClock({ triggers: [set] }, now)?.agent).toBe(true);
    expect(sessionClock({ triggers: [set], openedAt: '2026-12-16T09:30:00Z' }, now)?.agent).toBeUndefined();
    expect(sessionClock({ triggers: [{ ...set, setBy: { ...set.setBy, seen: true as const } }] }, now)?.agent).toBeUndefined();
  });

  it('shows the next trigger, or one that did not run before anything else', () => {
    const now = Date.parse('2026-12-16T10:00:00Z');
    const brief = { id: 't', name: 'Morning brief', prompt: 'Go', cron: '0 11 * * *', enabled: true, countedTo: '2026-12-16T09:00:00Z', nextRunAt: '2026-12-16T11:00:00Z', runs: [] };
    const soon = { ...brief, id: 'a', name: 'Post the summary', cron: undefined, at: '2026-12-16T10:15:00Z', nextRunAt: '2026-12-16T10:15:00Z' };
    expect(sessionClock({ triggers: [brief] }, now)).toEqual({ kind: 'trigger', at: Date.parse('2026-12-16T11:00:00Z'), text: 'Morning brief' });
    expect(sessionClock({ triggers: [brief, soon] }, now)?.text).toBe('Post the summary');
    const failed = { ...brief, runs: [{ at: '2026-12-15T11:00:00Z', status: 'failed' as const, detail: 'Sign in again.' }] };
    expect(sessionClock({ triggers: [soon, failed] }, now)).toMatchObject({ kind: 'trigger', failed: true });
  });

  it('leaves out a trigger that stopped by itself', () => {
    const stopped = { id: 't1', name: 'Supplier file', prompt: 'Look.', cron: '0 9 * * *', enabled: false, countedTo: '2026-12-15T00:00:00Z', runs: [], stopped: { at: '2026-12-16T09:00:00Z', by: 'limit' as const } };
    expect(sessionClock({ triggers: [stopped] }, Date.parse('2026-12-17T00:00:00Z'))).toBeNull();
  });

  it('says paused only when every trigger is and Claude does not check back', () => {
    const now = Date.parse('2026-12-16T10:00:00Z');
    const on = { id: 't', name: 'Morning brief', prompt: 'Go', cron: '0 11 * * *', enabled: true, countedTo: '2026-12-16T09:00:00Z', nextRunAt: '2026-12-16T11:00:00Z', runs: [] };
    const off = { ...on, id: 'u', enabled: false, nextRunAt: undefined };
    expect(sessionClock({ triggers: [off] }, now)?.paused).toBe(true);
    expect(sessionClock({ triggers: [off, on] }, now)).toEqual({ kind: 'trigger', at: Date.parse('2026-12-16T11:00:00Z'), text: 'Morning brief' });
    expect(sessionClock({ triggers: [off], checkBack: { at: '2026-12-16T10:30:00Z' } }, now)?.kind).toBe('check-back');
    // A run on its way (Run now on a paused trigger) will reach the Session.
    expect(sessionClock({ triggers: [{ ...off, waiting: { at: '2026-12-16T10:00:00Z', manual: true as const } }] }, now)).toBeNull();
  });

  it('finds the tile a Session is dropped on', () => {
    const tiles = [{ id: null, x: 0, y: 100, width: 60, height: 70 }, { id: 'shop', x: 64, y: 100, width: 60, height: 70 }];
    expect(tileAt(tiles, 90, 130)).toBe('shop');
    expect(tileAt(tiles, 10, 130)).toBeNull();
    expect(tileAt(tiles, 10, 300)).toBeUndefined();
  });
});
