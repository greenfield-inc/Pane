import { describe, expect, it, vi } from 'vitest';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { useOfflineDismissed } from '@/features/home/offlineDismissed';

import type { MachineSnapshot } from './allMachinesList';
import { readMachineSnapshot } from './useOtherMachines';

/** What each channel answers; an Error is a read that failed. */
let answers: Record<string, unknown> = {};

vi.mock('@/auth/secureStore', () => ({ secureStore: { getItem: async () => null, setItem: async () => undefined } }));
vi.mock('@/daemon', () => ({ queryClient: {} }));
vi.mock('@/daemon/machines', () => ({
  withMachineClient: (_profile: unknown, use: (client: unknown) => unknown) => use({
    read: async (channel: string) => {
      const answer = answers[channel];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  }),
}));

const profile = { id: 'devbox', label: 'Parsa-DevBox', token: 'token' } as RemotePaneConnectionProfile;
const everything = {
  'sessions:get-all-with-projects': [],
  'runpane:workspace:state': { entries: [] },
  'permission:getPending': [],
  'notify:remote-snapshot': { items: [] },
  'orchestration-sessions:list': { sessions: [] },
};

describe('readMachineSnapshot', () => {
  it('names no missed list when every read answers', async () => {
    answers = everything;
    expect((await readMachineSnapshot(profile, undefined)).missed).toBeUndefined();
  });

  it('names the lists whose read failed, and keeps their last answer', async () => {
    answers = { ...everything, 'runpane:workspace:state': new Error('timed out'), 'notify:remote-snapshot': new Error('timed out') };
    const previous = { projects: [], notify: { items: ['old'] } } as unknown as MachineSnapshot;
    const snapshot = await readMachineSnapshot(profile, previous);
    expect(snapshot.missed).toEqual(['statuses', 'notify']);
    expect(snapshot.statuses).toBeUndefined();
    expect(snapshot.notify).toBe(previous.notify);
  });

  it('does not count a list an older Pane does not have as missed', async () => {
    answers = { ...everything, 'orchestration-sessions:list': new Error('No Pane daemon command registered for orchestration-sessions:list') };
    const snapshot = await readMachineSnapshot(profile, undefined);
    expect(snapshot.missed).toBeUndefined();
    expect(snapshot.sessions).toBeUndefined();
  });

  it('counts statuses as missed on a Pane that has no such read: nothing else says an agent is working', async () => {
    answers = { ...everything, 'runpane:workspace:state': new Error('No Pane daemon command registered for runpane:workspace:state') };
    expect((await readMachineSnapshot(profile, undefined)).missed).toEqual(['statuses']);
  });

  it('ends a dismissed offline note when the computer answers, not when the retry fails', async () => {
    useOfflineDismissed.getState().dismiss([profile.id]);
    answers = { ...everything, 'sessions:get-all-with-projects': new Error('timed out') };
    await expect(readMachineSnapshot(profile, undefined)).rejects.toThrow('timed out');
    expect(useOfflineDismissed.getState().ids).toEqual([profile.id]);
    answers = everything;
    await readMachineSnapshot(profile, undefined);
    await vi.waitFor(() => expect(useOfflineDismissed.getState().ids).toEqual([]));
  });
});
