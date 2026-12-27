import { describe, expect, it } from 'vitest';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import { snoozedOrchestrationSessions, visibleOrchestrationSessions } from './orchestrationSessionVisibility';

function session(id: string, extra: Partial<OrchestrationSessionRecord> = {}): OrchestrationSessionRecord {
  // SAFETY: the filters read only id, archived, snooze and groupId.
  return { id, name: id, archived: false, associations: [], ...extra } as OrchestrationSessionRecord;
}

const GROUPS = [{ id: 'g1' }, { id: 'g2' }];
const ALL = { groups: [], chosen: null };

const ids = (list: readonly OrchestrationSessionRecord[]) => list.map(item => item.id);

describe('visibleOrchestrationSessions', () => {
  it('lists a Session that still carries a to-do\'s number (an older computer sends it), once, in its place', () => {
    const sessions = [session('first'), session('was-todo', { todoNumber: 26 }), session('last')];
    expect(ids(visibleOrchestrationSessions(sessions, ALL).own)).toEqual(['first', 'was-todo', 'last']);
  });

  it('leaves archived and snoozed Sessions out', () => {
    const sessions = [session('gone', { archived: true }), session('asleep', { snooze: { until: '2026-12-16T09:00:00Z', at: '2026-12-16T09:00:00Z' } }), session('here')];
    expect(ids(visibleOrchestrationSessions(sessions, ALL).own)).toEqual(['here']);
  });

  it('lists each Session under one tile, with the grouped ones, in tile order, apart under No group', () => {
    const sessions = [session('ops', { groupId: 'g2' }), session('shop', { groupId: 'g1' }), session('loose'), session('left', { groupId: 'deleted' })];
    const list = (groups: { id: string }[], chosen: string | null) => {
      const { own, grouped } = visibleOrchestrationSessions(sessions, { groups, chosen });
      return [ids(own), ids(grouped)];
    };
    expect(list(GROUPS, 'g1')).toEqual([['shop'], []]);
    expect(list(GROUPS, null)).toEqual([['loose', 'left'], ['shop', 'ops']]);
    // No groups, or Session Groups off: All.
    expect(list([], null)).toEqual([['ops', 'shop', 'loose', 'left'], []]);
  });
});

describe('snoozedOrchestrationSessions', () => {
  it('lists the chosen tile\'s snoozed Sessions, soonest first', () => {
    const sessions = [
      session('later', { groupId: 'g1', snooze: { until: '2026-12-19T09:00:00Z', at: '2026-12-16T09:00:00Z' } }),
      session('other', { groupId: 'g2', snooze: { until: '2026-12-17T09:00:00Z', at: '2026-12-16T09:00:00Z' } }),
      session('soon', { groupId: 'g1', snooze: { until: '2026-12-18T09:00:00Z', at: '2026-12-16T09:00:00Z' } }),
      session('awake', { groupId: 'g1' }),
    ];
    expect(ids(snoozedOrchestrationSessions(sessions, { groups: GROUPS, chosen: 'g1' }))).toEqual(['soon', 'later']);
    expect(ids(snoozedOrchestrationSessions(sessions, { groups: GROUPS, chosen: null }))).toEqual([]);
    expect(ids(snoozedOrchestrationSessions(sessions, ALL))).toEqual(['other', 'soon', 'later']);
  });
});
