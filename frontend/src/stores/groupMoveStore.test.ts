import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import type { SessionGroup } from '../../../shared/types/sessionGroups';
import { moveSessionsToGroup, useGroupMoveStore } from './groupMoveStore';
import { useOrchestrationSessionStore } from './orchestrationSessionStore';
import { useSessionGroupsStore } from './sessionGroupsStore';

interface Answer { success: boolean; data: null; error?: string }
const assign = vi.fn(async (_ids: string[], _groupId: string | null): Promise<Answer> => ({ success: true, data: null }));
const group = (id: string, name: string, position: number): SessionGroup => ({ id, name, position, icon: { kind: 'letter', letter: name[0] }, color: '#3c7aa8', updatedAt: 1 });
// SAFETY: a move reads only a Session's id and group.
const session = (id: string, groupId?: string) => ({ id, name: id, ...(groupId && { groupId }) }) as OrchestrationSessionRecord;
const named = (...ids: string[]) => ids.map(sessionId => ({ sessionId, name: sessionId }));

beforeEach(() => {
  vi.stubGlobal('window', { electronAPI: { sessionGroups: { assign } } });
  assign.mockClear();
  useSessionGroupsStore.setState({ groups: [group('shop', 'Storefront', 0), group('ops', 'Platform', 1)] });
  useOrchestrationSessionStore.setState({ sessions: [session('loose'), session('prices', 'shop'), session('queue', 'ops'), session('old', 'deleted')] });
  useGroupMoveStore.setState({ move: null });
});
afterEach(() => vi.unstubAllGlobals());

it('says where a Session went, and Undo sends it back', async () => {
  await moveSessionsToGroup(named('prices'), 'ops');
  expect(useGroupMoveStore.getState().move?.message).toBe('Moved prices to Platform');
  await useGroupMoveStore.getState().move?.undo();
  expect(assign.mock.calls).toEqual([[['prices'], 'ops'], [['prices'], 'shop']]);
  expect(useGroupMoveStore.getState().move).toBeNull();
});

it('moves several at once, and Undo gives each its own group back', async () => {
  await moveSessionsToGroup(named('loose', 'prices', 'queue'), 'ops');
  expect(useGroupMoveStore.getState().move?.message).toBe('Moved 2 Sessions to Platform');
  await useGroupMoveStore.getState().move?.undo();
  expect(assign.mock.calls).toEqual([[['loose', 'prices'], 'ops'], [['loose'], null], [['prices'], 'shop']]);
});

it('says nothing for Sessions already there, a deleted group counting as none', async () => {
  expect(await moveSessionsToGroup(named('loose', 'old'), null)).toBeNull();
  expect(assign).not.toHaveBeenCalled();
  expect(useGroupMoveStore.getState().move).toBeNull();
});

it('shows no note when the move failed, and says why', async () => {
  assign.mockResolvedValueOnce({ success: false, data: null, error: 'The host is busy.' });
  expect(await moveSessionsToGroup(named('prices'), null)).toBe('The Session was not moved. The host is busy.');
  expect(useGroupMoveStore.getState().move).toBeNull();
});
