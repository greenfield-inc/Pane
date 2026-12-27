import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PaneCloudAsk } from '../../../../shared/types/paneCloud';
import { usePaneCloudStore } from '../../stores/paneCloudStore';
import { groupMachineSessions } from './groupMachineSessions';

/** Each machine answers the window's command as `answers` says: ok, refused, or not reachable. */
function machines(answers: Record<string, 'ok' | 'refused' | 'offline'>) {
  const run = vi.fn(async (machineId: string) => {
    const answer = answers[machineId];
    if (answer === 'offline') throw new Error('Laptop is offline.');
    return { data: answer === 'refused' ? { success: false, error: 'No group with that id here' } : { success: true } };
  });
  vi.stubGlobal('window', { electronAPI: { machines: { run } } });
  return run;
}

afterEach(() => vi.unstubAllGlobals());

describe('groupMachineSessions', () => {
  it('sends one group-session command per Session, to its own machine', async () => {
    const run = machines({ here: 'ok', laptop: 'ok' });
    const { moved, failure } = await groupMachineSessions([
      { machineId: 'here', sessionId: 's1', name: 'Garden shop' },
      { machineId: 'laptop', sessionId: 's2', name: 'Photo move' },
    ], 'g1');
    expect(failure).toBeNull();
    expect(moved.map(one => one.sessionId)).toEqual(['s1', 's2']);
    expect(run.mock.calls).toEqual([
      ['here', { type: 'group-session', sessionId: 's1', groupId: 'g1' }],
      ['laptop', { type: 'group-session', sessionId: 's2', groupId: 'g1' }],
    ]);
  });

  it('names each Session that did not move, and why', async () => {
    machines({ here: 'ok', laptop: 'offline', desk: 'refused' });
    const { moved, failure } = await groupMachineSessions([
      { machineId: 'here', sessionId: 's1', name: 'Garden shop' },
      { machineId: 'laptop', sessionId: 's2', name: 'Photo move' },
      { machineId: 'desk', sessionId: 's3', name: 'Link check' },
    ], 'g1');
    expect(failure).toBe('2 of 3 Sessions were not moved: Photo move (Laptop is offline); Link check (No group with that id here).');
    expect(moved.map(one => one.sessionId)).toEqual(['s1']);
  });

  it('gives a reason the Sessions share once, after their names', async () => {
    machines({ here: 'ok', desk: 'refused' });
    const { failure } = await groupMachineSessions([
      { machineId: 'desk', sessionId: 's1', name: 'Garden shop' },
      { machineId: 'here', sessionId: 's2', name: 'Photo move' },
      { machineId: 'desk', sessionId: 's3', name: 'Link check' },
    ], 'g1');
    expect(failure).toBe('2 of 3 Sessions were not moved: Garden shop, Link check (No group with that id here).');
  });

  it('asks once per organization, sends each question back as the yes, and asks again when it changed', async () => {
    const ask = (organization: string, ...ids: string[]) => ({ organization, sessions: ids.map(id => ({ id, name: `Session ${id}` })) });
    const wanted = new Map([['s1', ask('acme', 's1')], ['s2', ask('globex', 's2')]]);
    const run = vi.fn(async (_machineId: string, { sessionId, yes }: { sessionId: string; yes?: PaneCloudAsk[] }) =>
      ({ data: yes?.some(item => JSON.stringify(item) === JSON.stringify(wanted.get(sessionId))) ? { success: true } : { success: false, error: 'asks', ask: wanted.get(sessionId) } }));
    vi.stubGlobal('window', { electronAPI: { machines: { run } } });
    const seen: PaneCloudAsk[] = [];
    const stop = usePaneCloudStore.subscribe(({ question }) => {
      if (question?.kind !== 'save') return;
      seen.push(question.ask);
      // The rule there changes while the first question is open.
      if (seen.length === 1) wanted.set('s1', ask('globex', 's1'));
      question.answer(true);
    });
    expect(await groupMachineSessions([{ machineId: 'here', sessionId: 's1', name: 'One' }, { machineId: 'laptop', sessionId: 's2', name: 'Two' }], 'g1')).toMatchObject({ failure: null, moved: [{ sessionId: 's1' }, { sessionId: 's2' }] });
    stop();
    expect(seen).toEqual([ask('acme', 's1'), ask('globex', 's1'), ask('globex', 's2')]);
  });
});
