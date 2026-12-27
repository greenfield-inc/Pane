import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import type { PaneCloudAsk } from '../../../shared/types/paneCloud';
import type { SessionGroup } from '../../../shared/types/sessionGroups';
import { moveSessionsToGroup, useGroupMoveStore } from './groupMoveStore';
import { useOrchestrationSessionStore } from './orchestrationSessionStore';
import { usePaneCloudStore } from './paneCloudStore';
import { useSessionGroupsStore } from './sessionGroupsStore';

interface Answer { success: boolean; data: null; error?: string; ask?: PaneCloudAsk }
const assign = vi.fn(async (_ids: string[], _groupId: string | null, _yes?: PaneCloudAsk[]): Promise<Answer> => ({ success: true, data: null }));
const moves = () => assign.mock.calls.map(([ids, groupId]) => [ids, groupId]);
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
  usePaneCloudStore.setState({ question: null });
});
afterEach(() => vi.unstubAllGlobals());

it('says where a Session went, and Undo sends it back', async () => {
  await moveSessionsToGroup(named('prices'), 'ops');
  expect(useGroupMoveStore.getState().move?.message).toBe('Moved prices to Platform');
  await useGroupMoveStore.getState().move?.undo();
  expect(moves()).toEqual([[['prices'], 'ops'], [['prices'], 'shop']]);
  expect(useGroupMoveStore.getState().move).toBeNull();
});

it('moves several at once, and Undo gives each its own group back', async () => {
  await moveSessionsToGroup(named('loose', 'prices', 'queue'), 'ops');
  expect(useGroupMoveStore.getState().move?.message).toBe('Moved 2 Sessions to Platform');
  await useGroupMoveStore.getState().move?.undo();
  expect(moves()).toEqual([[['loose', 'prices'], 'ops'], [['loose'], null], [['prices'], 'shop']]);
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

it('asks before a move that starts saving, and No moves nothing and shows no note', async () => {
  const ask: PaneCloudAsk = { organization: 'acme', sessions: [{ id: 'loose', name: 'loose' }] };
  assign.mockResolvedValueOnce({ success: false, data: null, error: 'asks', ask });
  const stop = usePaneCloudStore.subscribe(({ question }) => { if (question?.kind === 'save') question.answer(false); });
  expect(await moveSessionsToGroup(named('loose'), 'shop')).toBeNull();
  stop();
  expect(assign).toHaveBeenCalledTimes(1);
  expect(useGroupMoveStore.getState().move).toBeNull();
});

it('Undo that takes a Session out of a saving group offers to delete what was saved', async () => {
  const [shop, ops] = useSessionGroupsStore.getState().groups;
  useSessionGroupsStore.setState({ groups: [{ ...shop, save: { to: 'acme', at: 1 } }, ops] });
  await moveSessionsToGroup(named('queue'), 'shop');
  expect(usePaneCloudStore.getState().question).toBeNull();
  useOrchestrationSessionStore.setState({ sessions: [{ ...session('queue', 'shop'), cloud: { organization: 'acme', state: 'saved' } }] });
  await useGroupMoveStore.getState().move?.undo();
  expect(usePaneCloudStore.getState().question).toMatchObject({ kind: 'stopped', sessions: [{ id: 'queue', organization: 'acme' }] });
});

it('Undo into two saving groups asks about each in turn, and then offers to delete what stopped', async () => {
  const [shop, ops] = useSessionGroupsStore.getState().groups;
  useSessionGroupsStore.setState({ groups: [{ ...shop, save: { to: 'acme', at: 1 } }, { ...ops, save: { to: 'acme', at: 1 } }, { ...group('lab', 'Lab', 2), save: { to: 'globex', at: 1 } }] });
  await moveSessionsToGroup(named('loose', 'prices', 'queue'), 'lab');
  useOrchestrationSessionStore.setState({ sessions: ['loose', 'prices', 'queue'].map(id => ({ ...session(id, 'lab'), cloud: { organization: 'globex', state: 'saved' } })) });
  assign.mockClear();
  assign.mockImplementation(async (ids, groupId, yes) => groupId && !yes?.length
    ? { success: false, data: null, error: 'asks', ask: { organization: 'acme', sessions: ids.map(id => ({ id, name: id })) } }
    : { success: true, data: null });
  const asked: string[][] = [];
  const stop = usePaneCloudStore.subscribe(({ question }) => {
    // Answered later, as a person does.
    if (question?.kind === 'save') setTimeout(() => { if (usePaneCloudStore.getState().question === question) { asked.push(question.ask.sessions.map(one => one.id)); question.answer(true); } });
  });
  await useGroupMoveStore.getState().move?.undo();
  stop();
  assign.mockImplementation(async () => ({ success: true, data: null }));
  expect(asked).toEqual([['prices'], ['queue']]);
  expect(usePaneCloudStore.getState().question).toMatchObject({ kind: 'stopped', sessions: [{ id: 'loose' }, { id: 'prices' }, { id: 'queue' }] });
});
