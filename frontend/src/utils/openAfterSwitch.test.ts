import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Session } from '../types/session';
import type { MachineEntry } from './machineList';
import { useConfigStore } from '../stores/configStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { useSessionStore } from '../stores/sessionStore';
import { openAfterSwitch, openCreatedPane, openCreatedSession } from './openAfterSwitch';

const local: MachineEntry = {
  id: 'local', name: 'Studio', kind: 'local', os: null, action: 'switch', active: false,
  slot: 0, letters: 'S', markKey: 'local', customMark: false, presence: 'solid', stateText: 'Online', subtitle: 'Online',
};
const restored = (detail: string) => window.dispatchEvent(new CustomEvent('pane:host-restored', { detail }));

beforeEach(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout, electronAPI: {} }));
  useConfigStore.setState({ config: {} });
});

afterEach(() => { vi.unstubAllGlobals(); });

it('ignores another host finishing first and opens only after the destination restores', async () => {
  const open = vi.fn(async () => {});
  const switching = openAfterSwitch(local, [local], async () => ({ ok: true }), open);
  restored('build');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(open).not.toHaveBeenCalled();
  restored('local');
  await switching;
  expect(open).toHaveBeenCalledOnce();
});

it('checks the active host again when the switch finishes after the restore', async () => {
  const build = { ...local, id: 'build', name: 'Build box' };
  Object.assign(window.electronAPI, { remoteDaemon: {
    onConnectionStateChanged: (notify: (state: { activeProfileId: string; status: string }) => void) => {
      notify({ activeProfileId: 'build', status: 'connected' });
      return () => {};
    },
  } });
  const open = vi.fn(async () => {});
  await openAfterSwitch(build, [build], async () => {
    restored('build');
    restored('local');
    return { ok: true };
  }, open);
  expect(open).not.toHaveBeenCalled();
});

it('leaves a newer machine choice alone even when the old host restored', async () => {
  const open = vi.fn(async () => {});
  await openAfterSwitch(local, [local], async () => {
    restored('local');
    return { ok: false, cancelled: true, error: 'Cancelled' };
  }, open);
  expect(open).not.toHaveBeenCalled();
});

it('keeps the newly created Session over saved layout focus when only the host selected it', async () => {
  const store = useOrchestrationSessionStore;
  const sessions = [{ id: 'new', name: 'New' }];
  const listed = async () => ({ success: true, data: { sessions, selectedSessionId: 'new' } });
  Object.assign(window.electronAPI, { orchestrationSessions: { list: listed, select: listed } });
  await store.getState().load();
  expect(store.getState().selectionRevision).toBe(0);
  await openCreatedSession('new');
  expect(store.getState()).toMatchObject({ selectedSessionId: 'new', selectionRevision: 1 });
  expect(useNavigationStore.getState().activeView).toBe('pane-chat');
});

it('opens a new Pane under its repository after switching from a pinned row', () => {
  useNavigationStore.getState().setSidebarNavigationScope('pinned');
  // SAFETY: this already loaded Pane only needs its identity to open.
  useSessionStore.setState({ sessions: [{ id: 'new' } as Session] });
  Object.assign(window.electronAPI, { invoke: async () => {} });
  openCreatedPane(['new']);
  expect(useSessionStore.getState().activeSessionId).toBe('new');
  expect(useNavigationStore.getState()).toMatchObject({ sidebarNavigationScope: 'repositories', activeView: 'sessions' });
});
