import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSidebarProjectsStore } from './sidebar-projects-store';
import { useErrorStore } from './errorStore';
import { renameGroup } from '../utils/project-groups';
import type { ProjectGroupRead } from '../../../shared/types/project-groups';

const state = useSidebarProjectsStore.getState;
const saved = { groups: [{ id: 'g', name: 'Work', color: null, collapsed: false, projectIds: [1] }], projectColors: {} };
const rename = (name: string) => state().update(layout => renameGroup(layout, 'g', name));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function stubMain() {
  const getConnectionState = vi.fn(async () => ({ success: true, data: { mode: 'remote', activeProfileId: 'host-a' } }));
  const getProjectGroups = vi.fn(async (): Promise<{ success: boolean; data: ProjectGroupRead }> => ({ success: true, data: { layout: saved } }));
  const saveProjectGroups = vi.fn(async () => ({ success: true }));
  const reorder = vi.fn(async () => ({ success: true }));
  const getAll = vi.fn(async () => ({ success: true, data: [{ id: 1, name: 'docs' }] }));
  vi.stubGlobal('window', { electronAPI: {
    projects: { getAll, reorder },
    remoteDaemon: { getConnectionState },
    uiState: { getProjectGroups, saveProjectGroups },
  } });
  return { getConnectionState, getProjectGroups, saveProjectGroups, getAll, reorder };
}

afterEach(() => {
  vi.unstubAllGlobals();
  state().reset();
  useErrorStore.getState().clearError();
});

describe('sidebar projects and groups', () => {
  it('refuses edits after a failed read and retries without replacing saved groups', async () => {
    const { getProjectGroups, saveProjectGroups } = stubMain();
    getProjectGroups.mockRejectedValueOnce(new Error('unreadable layout'));
    await state().load();
    expect(state().projects[0].name).toBe('docs');
    expect(state().loadError).toContain('unreadable layout');
    expect(useErrorStore.getState().currentError).toBeNull();
    rename('First');
    expect(saveProjectGroups).not.toHaveBeenCalled();
    expect(useErrorStore.getState().currentError?.error).toContain('Retry');
    await state().load();
    expect(state().loadError).toBeNull();
    expect(state().layout).toEqual(saved);
    rename('Second');
    expect(saveProjectGroups).toHaveBeenCalledWith('host-a', { ...saved, groups: [{ ...saved.groups[0], name: 'Second' }] });
  });

  it('reports a backup once and lets the user save a fresh layout', async () => {
    const { getProjectGroups, saveProjectGroups } = stubMain();
    getProjectGroups.mockResolvedValueOnce({
      success: true, data: { layout: { groups: [], projectColors: {} }, recovery: 'Original saved under backup-key.' },
    });
    await state().load();
    expect(useErrorStore.getState().currentError?.error).toContain('backup-key');
    useErrorStore.getState().clearError();
    await state().load();
    expect(useErrorStore.getState().currentError).toBeNull();
    state().update(() => saved);
    expect(saveProjectGroups).toHaveBeenCalledWith('host-a', saved);
  });

  it('keeps the previous list on repeated refresh failures without opening a dialog', async () => {
    const { getAll } = stubMain();
    await state().load();
    getAll.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
    await state().load();
    await state().load();
    expect(state().projects[0].name).toBe('docs');
    expect(state().loadError).toContain('offline');
    expect(useErrorStore.getState().currentError).toBeNull();
    await state().load();
    expect(state().loadError).toBeNull();
  });

  it('still lists projects without applying groups if one connection read fails', async () => {
    const { getConnectionState, getProjectGroups } = stubMain();
    getConnectionState.mockResolvedValueOnce({ success: false, data: { mode: 'local', activeProfileId: '' } });
    await state().load();
    expect(state().projects[0].name).toBe('docs');
    expect(state().hostId).toBeUndefined();
    expect(getProjectGroups).not.toHaveBeenCalled();
  });

  it('ignores a project read that crossed a switch, even before the reset arrives', async () => {
    const { getConnectionState } = stubMain();
    getConnectionState.mockResolvedValueOnce({ success: true, data: { mode: 'remote', activeProfileId: 'host-b' } });
    await state().load();
    expect(state().projects).toEqual([]);
    expect(state().hostId).toBeUndefined();
  });

  it('discards a layout that arrives after the reset, even for the same host id', async () => {
    const { getProjectGroups } = stubMain();
    const pending = deferred<{ success: boolean; data: { layout: typeof saved } }>();
    getProjectGroups.mockReturnValueOnce(pending.promise);
    const outgoing = state().load();
    await vi.waitFor(() => expect(getProjectGroups).toHaveBeenCalled());
    state().reset();
    await state().load();
    rename('Current');
    pending.resolve({ success: true, data: { layout: saved } });
    await outgoing;
    expect(state().layout.groups[0].name).toBe('Current');
  });

  it('keeps local edits during a project refresh and switches layouts with the serving host', async () => {
    const { getConnectionState, getAll, getProjectGroups } = stubMain();
    await state().load();
    getAll.mockResolvedValueOnce({ success: true, data: [{ id: 1, name: 'renamed' }] });
    const refresh = state().load();
    rename('Local edit');
    await refresh;
    expect(state().projects[0].name).toBe('renamed');
    expect(state().layout.groups[0].name).toBe('Local edit');
    getConnectionState.mockResolvedValue({ success: true, data: { mode: 'local', activeProfileId: 'host-a' } });
    getProjectGroups.mockResolvedValue({ success: true, data: { layout: { ...saved, groups: [] } } });
    await state().load();
    expect(getProjectGroups).toHaveBeenLastCalledWith(null);
    expect(state().layout.groups).toEqual([]);
  });

  it('does not send a pending move to a new host, even before its reset event', async () => {
    const { getConnectionState, saveProjectGroups, getAll, reorder } = stubMain();
    getAll.mockResolvedValue({ success: true, data: [{ id: 1, name: 'docs' }, { id: 2, name: 'api' }] });
    await state().load();
    const pending = deferred<{ success: boolean }>();
    saveProjectGroups.mockReturnValueOnce(pending.promise);
    const move = state().moveProject(2, 1);
    expect(saveProjectGroups).toHaveBeenCalledWith('host-a', expect.anything());
    expect(reorder).not.toHaveBeenCalled();
    getConnectionState.mockResolvedValue({ success: true, data: { mode: 'remote', activeProfileId: 'host-b' } });
    pending.resolve({ success: true });
    await move;
    expect(reorder).not.toHaveBeenCalled();
  });

  it('explains a skipped reorder when a later edit saves the membership', async () => {
    const { getAll, saveProjectGroups, reorder } = stubMain();
    getAll.mockResolvedValue({ success: true, data: [{ id: 1, name: 'docs' }, { id: 2, name: 'api' }] });
    await state().load();
    const pending = deferred<{ success: boolean }>();
    saveProjectGroups.mockReturnValueOnce(pending.promise);
    const move = state().moveProject(2, 1);
    await rename('Current');
    pending.reject(new Error('busy'));
    await move;
    expect(state().layout.groups[0]).toMatchObject({ name: 'Current', projectIds: [1, 2] });
    expect(reorder).not.toHaveBeenCalled();
    expect(useErrorStore.getState().currentError?.title).toBe('Project order unchanged');
  });

  it('ignores a late reorder failure after a reset, even for the same host', async () => {
    const { getAll, reorder } = stubMain();
    getAll.mockResolvedValue({ success: true, data: [{ id: 1, name: 'docs' }, { id: 2, name: 'api' }] });
    await state().load();
    const pending = deferred<{ success: boolean }>();
    reorder.mockReturnValueOnce(pending.promise);
    const move = state().moveProject(2, 1);
    await vi.waitFor(() => expect(reorder).toHaveBeenCalledOnce());
    state().reset();
    await state().load();
    pending.reject(new Error('late rejection'));
    await move;
    expect(getAll).toHaveBeenCalledTimes(2);
    expect(useErrorStore.getState().currentError).toBeNull();
  });

  it('restores the last saved layout after consecutive failures and reports the reason', async () => {
    const { saveProjectGroups } = stubMain();
    await state().load();
    rename('Accepted');
    saveProjectGroups.mockRejectedValue(new Error('disk full'));
    rename('Failed');
    rename('Failed too');
    await vi.waitFor(() => expect(state().layout.groups[0].name).toBe('Accepted'));
    expect(useErrorStore.getState().currentError?.error).toContain('disk full');
  });

  it('does not let a late rejection undo a newer save', async () => {
    const { saveProjectGroups } = stubMain();
    const pending = deferred<{ success: boolean }>();
    saveProjectGroups.mockReturnValueOnce(pending.promise);
    await state().load();
    rename('Older');
    rename('Newer');
    pending.reject(new Error('busy'));
    await pending.promise.catch(() => undefined);
    expect(state().layout.groups[0].name).toBe('Newer');
    expect(useErrorStore.getState().currentError).toBeNull();
  });
});
