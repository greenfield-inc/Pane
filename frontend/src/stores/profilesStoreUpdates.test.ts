import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginUpdatesState } from '../../../shared/types/pluginUpdates';
import { useProfilesStore } from './profilesStore';

const STATE: PluginUpdatesState = { checking: false, updates: [], pending: ['orchestra'], profiles: 1, versions: {}, upstream: {} };

function stubProfiles(overrides: { update?: () => Promise<{ success: boolean; error?: string }> } = {}) {
  let listener: ((state: PluginUpdatesState) => void) | undefined;
  const profiles = {
    updates: vi.fn(async () => ({ success: true, data: STATE })),
    checkUpdates: vi.fn(async () => ({ success: true, data: { ...STATE, checkedAt: 5 } })),
    update: vi.fn(async () => ({ success: true, data: { kind: 'update', at: 1, results: [] } })),
    updateAll: vi.fn(async () => ({ success: true, data: { kind: 'update', at: 1, results: [] } })),
    onUpdatesChanged: vi.fn((callback: (state: PluginUpdatesState) => void) => { listener = callback; return () => { listener = undefined; }; }),
    ...overrides,
  };
  vi.stubGlobal('window', { electronAPI: { profiles } });
  return { profiles, emit: (state: PluginUpdatesState) => listener?.(state), listening: () => listener !== undefined };
}

describe('the profiles store’s updates (T-164 P-4..P-6)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useProfilesStore.setState({ updates: null });
  });

  it('reads the state, and follows it with one listener for every follower', async () => {
    const { profiles, emit, listening } = stubProfiles();
    const stopA = useProfilesStore.getState().followUpdates();
    const stopB = useProfilesStore.getState().followUpdates();
    expect(profiles.onUpdatesChanged).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(useProfilesStore.getState().updates?.pending).toEqual(['orchestra']));
    emit({ ...STATE, pending: [], profiles: 0 });
    expect(useProfilesStore.getState().updates?.pending).toEqual([]);
    stopA();
    expect(listening()).toBe(true);
    stopB();
    expect(listening()).toBe(false);
  });

  it('checks on request and reads the state again after an Update', async () => {
    const { profiles } = stubProfiles();
    await useProfilesStore.getState().checkUpdates();
    expect(profiles.checkUpdates).toHaveBeenCalledTimes(1);
    const run = await useProfilesStore.getState().update('orchestra', 'e03b9a1');
    expect(run.kind).toBe('update');
    // The commit the Update sheet showed goes with it, so only that version installs (review).
    expect(profiles.update).toHaveBeenCalledWith('orchestra', 'e03b9a1');
    await useProfilesStore.getState().updateAll([{ plugin: 'orchestra', commit: 'e03b9a1' }]);
    expect(profiles.updateAll).toHaveBeenCalledWith([{ plugin: 'orchestra', commit: 'e03b9a1' }]);
    expect(profiles.updates).toHaveBeenCalled();
  });

  it('throws an Update’s error, which says what to do', async () => {
    stubProfiles({ update: vi.fn(async () => ({ success: false, error: 'orchestra is yours. Pull from its source instead.' })) });
    await expect(useProfilesStore.getState().update('orchestra')).rejects.toThrow('orchestra is yours');
  });
});
