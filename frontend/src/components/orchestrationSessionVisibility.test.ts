import { describe, expect, it } from 'vitest';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import { visibleOrchestrationSessions } from './orchestrationSessionVisibility';

function session(id: string, extra: Partial<OrchestrationSessionRecord> = {}): OrchestrationSessionRecord {
  // SAFETY: the filter reads only id and archived.
  return { id, name: id, archived: false, associations: [], ...extra } as OrchestrationSessionRecord;
}

const ids = (list: readonly OrchestrationSessionRecord[]) => list.map(item => item.id);

describe('visibleOrchestrationSessions', () => {
  it('lists a Session that still carries a to-do\'s number (an older computer sends it), once, in its place', () => {
    const sessions = [session('first'), session('was-todo', { todoNumber: 26 }), session('last')];
    expect(ids(visibleOrchestrationSessions(sessions, {}))).toEqual(['first', 'was-todo', 'last']);
    expect(ids(visibleOrchestrationSessions(sessions, { openSessionId: 'was-todo', waitingCount: () => 1 }))).toEqual(['first', 'was-todo', 'last']);
  });

  it('lists a loop\'s Session only while it is open or a card from it waits', () => {
    const loopSessionIds = new Set(['loop']);
    const sessions = [session('plain'), session('loop')];
    expect(ids(visibleOrchestrationSessions(sessions, { loopSessionIds }))).toEqual(['plain']);
    expect(ids(visibleOrchestrationSessions(sessions, { loopSessionIds, openSessionId: 'loop' }))).toEqual(['plain', 'loop']);
    expect(ids(visibleOrchestrationSessions(sessions, { loopSessionIds, waitingCount: () => 1 }))).toEqual(['plain', 'loop']);
  });

  it('leaves archived Sessions out', () => {
    expect(visibleOrchestrationSessions([session('gone', { archived: true })], { openSessionId: 'gone' })).toEqual([]);
  });
});
