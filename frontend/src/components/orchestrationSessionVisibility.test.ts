import { describe, expect, it } from 'vitest';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import { snoozedOrchestrationSessions, visibleOrchestrationSessions } from './orchestrationSessionVisibility';

function session(id: string, extra: Partial<OrchestrationSessionRecord> = {}): OrchestrationSessionRecord {
  // SAFETY: the filters read only id, archived, snooze and groupId.
  return { id, name: id, archived: false, associations: [], ...extra } as OrchestrationSessionRecord;
}

const ids = (list: readonly OrchestrationSessionRecord[]) => list.map(item => item.id);

describe('visibleOrchestrationSessions', () => {
  it('lists a Session that still carries a to-do\'s number (an older computer sends it), once, in its place', () => {
    const sessions = [session('first'), session('was-todo', { todoNumber: 26 }), session('last')];
    expect(ids(visibleOrchestrationSessions(sessions, {}))).toEqual(['first', 'was-todo', 'last']);
  });

  it('leaves archived and snoozed Sessions out', () => {
    const sessions = [session('gone', { archived: true }), session('asleep', { snooze: { until: '2026-12-16T09:00:00Z', at: '2026-12-16T09:00:00Z' } }), session('here')];
    expect(ids(visibleOrchestrationSessions(sessions, {}))).toEqual(['here']);
  });

  it('lists only the chosen group\'s Sessions, and every Session for All', () => {
    const sessions = [session('shop', { groupId: 'g1' }), session('ops', { groupId: 'g2' }), session('loose')];
    expect(ids(visibleOrchestrationSessions(sessions, { groupId: 'g1' }))).toEqual(['shop']);
    expect(ids(visibleOrchestrationSessions(sessions, { groupId: null }))).toEqual(['shop', 'ops', 'loose']);
  });
});

describe('snoozedOrchestrationSessions', () => {
  it('lists the chosen group\'s snoozed Sessions, soonest first', () => {
    const sessions = [
      session('later', { groupId: 'g1', snooze: { until: '2026-12-19T09:00:00Z', at: '2026-12-16T09:00:00Z' } }),
      session('other', { groupId: 'g2', snooze: { until: '2026-12-17T09:00:00Z', at: '2026-12-16T09:00:00Z' } }),
      session('soon', { groupId: 'g1', snooze: { until: '2026-12-18T09:00:00Z', at: '2026-12-16T09:00:00Z' } }),
      session('awake', { groupId: 'g1' }),
    ];
    expect(ids(snoozedOrchestrationSessions(sessions, { groupId: 'g1' }))).toEqual(['soon', 'later']);
    expect(ids(snoozedOrchestrationSessions(sessions, {}))).toEqual(['other', 'soon', 'later']);
  });
});
