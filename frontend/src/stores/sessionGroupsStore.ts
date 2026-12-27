import { create } from 'zustand';
import { findSessionGroup, type SessionGroup, type SessionGroupInput } from '../../../shared/types/sessionGroups';
import { refusalError } from '../utils/askToSave';
import type { PaneCloudAsk } from '../../../shared/types/paneCloud';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import { isSessionGroupsEnabled, useConfigStore } from './configStore';

const CHOSEN_KEY = 'pane.sessionGroups.chosen';

interface SessionGroupsState {
  groups: SessionGroup[];
  loaded: boolean;
  /** This window's chosen group; null is the first tile: All, or No group once there is a group. Kept per window (sessionStorage), so two windows can show two groups. */
  chosenGroupId: string | null;
  /** The group whose page covers the main area. */
  pageGroupId: string | null;
  /** The New group dialog is open. */
  creating: boolean;
  error: string | null;
  load: () => Promise<void>;
  choose: (groupId: string | null) => void;
  openPage: (groupId: string | null) => void;
  setCreating: (creating: boolean) => void;
  create: (input: SessionGroupInput) => Promise<SessionGroup>;
  update: (groupId: string, input: SessionGroupInput) => Promise<SessionGroup>;
  remove: (groupId: string) => Promise<void>;
  reorder: (ids: string[]) => Promise<void>;
  /** `yes`: the questions the person said yes to, about what it starts saving to Pane Cloud. */
  assign: (sessionIds: string[], groupId: string | null, yes?: PaneCloudAsk[]) => Promise<void>;
}

function api() {
  return window.electronAPI?.sessionGroups;
}

function unwrap<T>(response: { success: boolean; data?: T; error?: string; ask?: PaneCloudAsk }, fallback: string): T {
  if (!response.success || response.data === undefined) throw refusalError(response, fallback);
  return response.data;
}

function readStorage(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStorage(storage: Storage | undefined, key: string, value: string | null): void {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch {
    // A window without storage keeps the choice until it closes.
  }
}

const sessionStore = globalThis.window?.sessionStorage;

export const useSessionGroupsStore = create<SessionGroupsState>((set, get) => ({
  groups: [],
  loaded: false,
  chosenGroupId: readStorage(sessionStore, CHOSEN_KEY),
  pageGroupId: null,
  creating: false,
  error: null,

  load: async () => {
    const groupsApi = api();
    if (!groupsApi) return;
    try {
      const groups = unwrap(await groupsApi.list(), 'Pane could not read the Session Groups.');
      // A chosen group deleted on another computer falls back to the first tile.
      const chosen = get().chosenGroupId;
      const keep = chosen === null || groups.some(group => group.id === chosen);
      if (!keep) writeStorage(sessionStore, CHOSEN_KEY, null);
      const page = get().pageGroupId;
      set({ groups, loaded: true, error: null, chosenGroupId: keep ? chosen : null, pageGroupId: groups.some(group => group.id === page) ? page : null });
    } catch (error) {
      set({ error: ipcErrorMessage(error, 'Pane could not read the Session Groups.') });
    }
  },

  choose: groupId => {
    writeStorage(sessionStore, CHOSEN_KEY, groupId);
    // An open page follows the tile you choose; the first tile has none.
    set(state => ({ chosenGroupId: groupId, pageGroupId: state.pageGroupId && groupId }));
  },

  openPage: pageGroupId => set({ pageGroupId }),
  setCreating: creating => set({ creating }),

  create: async input => {
    const groupsApi = api();
    if (!groupsApi) throw new Error('Session Groups need a newer Pane on this computer.');
    const group = unwrap(await groupsApi.create(input), 'Pane could not make the group.');
    set(state => ({ groups: [...state.groups.filter(item => item.id !== group.id), group].sort((a, b) => a.position - b.position) }));
    return group;
  },

  update: async (groupId, input) => {
    const groupsApi = api();
    if (!groupsApi) throw new Error('Session Groups need a newer Pane on this computer.');
    const group = unwrap(await groupsApi.update(groupId, input), 'Pane could not change the group.');
    set(state => ({ groups: state.groups.map(item => item.id === group.id ? group : item) }));
    return group;
  },

  remove: async groupId => {
    const groupsApi = api();
    if (!groupsApi) return;
    unwrap(await groupsApi.delete(groupId), 'Pane could not delete the group.');
    if (get().chosenGroupId === groupId) get().choose(null);
    set(state => ({ groups: state.groups.filter(item => item.id !== groupId), pageGroupId: state.pageGroupId === groupId ? null : state.pageGroupId }));
  },

  reorder: async ids => {
    const groupsApi = api();
    if (!groupsApi) return;
    const previous = get().groups;
    const byId = new Map(previous.map(group => [group.id, group]));
    set({ groups: ids.flatMap(id => byId.get(id) ?? []) });
    try {
      set({ groups: unwrap(await groupsApi.reorder(ids), 'Pane could not save the tile order.') });
    } catch (error) {
      set({ groups: previous });
      throw error;
    }
  },

  assign: async (sessionIds, groupId, yes) => {
    const groupsApi = api();
    if (!groupsApi) return;
    unwrap(await groupsApi.assign(sessionIds, groupId, yes), 'Pane could not move the Session.');
  },
}));

/** Why a name can't be used: another group has it, ignoring case. */
export function groupNameTaken(groups: readonly SessionGroup[], name: string, exceptId?: string): string | null {
  const taken = name.trim() && findSessionGroup(groups.filter(group => group.id !== exceptId), name);
  return taken && taken.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase() ? `You already have a group named ${taken.name}.` : null;
}

/** The window's chosen group while Session Groups is on (D-673); with it off, every list holds every Session. */
export function useChosenGroupId(): string | null {
  const on = useConfigStore(state => isSessionGroupsEnabled(state.config));
  const chosen = useSessionGroupsStore(state => state.chosenGroupId);
  return on ? chosen : null;
}

const NO_GROUPS: SessionGroup[] = [];

/** The groups that sort Sessions into tiles: none while Session Groups is off. */
export function useTileGroups(): SessionGroup[] {
  const on = useConfigStore(state => isSessionGroupsEnabled(state.config));
  const groups = useSessionGroupsStore(state => state.groups);
  return on ? groups : NO_GROUPS;
}

/** Whether a Session's menu offers Move to group: Session Groups is on and there is a group. */
export function useOffersGroups(): boolean {
  const on = useConfigStore(state => isSessionGroupsEnabled(state.config));
  const any = useSessionGroupsStore(state => state.groups.length > 0);
  return on && any;
}

/** The same, read once outside React. */
export function chosenGroupIdNow(): string | null {
  return isSessionGroupsEnabled(useConfigStore.getState().config) ? useSessionGroupsStore.getState().chosenGroupId : null;
}
