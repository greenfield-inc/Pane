import { afterEach, describe, expect, it, vi } from 'vitest';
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
});
