import { create } from 'zustand';
import { API } from '../utils/api';
import type { AppConfig, HtmlFileOpenMode, UpdateConfigRequest } from '../../../shared/types/config';
import { getActiveRemoteHostId } from '../../../shared/types/remoteDaemon';
import { LOCAL_MACHINE_ID } from '../../../shared/types/machineConnections';

interface ConfigStore {
  config: AppConfig | null;
  isLoading: boolean;
  error: string | null;
  fetchConfig: (ownsRequest?: () => boolean) => Promise<AppConfig>;
  updateConfig: (updates: UpdateConfigRequest) => Promise<AppConfig>;
  /** Follow `config:updated` from main; returns the unsubscribe. */
  subscribeToUpdates: () => () => void;
  /**
   * A host restore names the machine before its config is read: that machine's config as this
   * window last read it is shown now, and the read replaces it. False when there is none (D-658).
   */
  showKeptConfig: (machineId: string) => boolean;
}

/** Each machine's config as this window last read it, by machine id (LOCAL_MACHINE_ID for this computer). */
const keptConfigs = new Map<string, AppConfig>();

let configUpdateUnsubscribe: (() => void) | null = null;

export function areKeyboardShortcutsEnabled(config: AppConfig | null): boolean {
  return config !== null && config.keyboardShortcutsEnabled !== false;
}

export function isCommandPaletteShortcutEnabled(config: AppConfig | null): boolean {
  return config !== null && (
    config.keyboardShortcutsEnabled !== false
    || config.commandPaletteShortcutEnabled !== false
  );
}

/** Mission Control is experimental: every entry point waits for this opt-in. */
export function isMissionControlEnabled(config: AppConfig | null): boolean {
  return config?.missionControlEnabled === true;
}

/** Chat tabs: on for a fresh install (D-329); a config saved without the key keeps them off. */
export function isChatTabsEnabled(config: AppConfig | null): boolean {
  return config?.chatTabsEnabled === true;
}

/** Notes is experimental: every entry point and the agents' notes file wait for this opt-in. */
export function isNotesEnabled(config: AppConfig | null): boolean {
  return config?.notesEnabled === true;
}

/** Session Groups is an experiment, off unless turned on (D-673); Snooze and the clock don't depend on it. */
export function isSessionGroupsEnabled(config: AppConfig | null): boolean {
  return config?.sessionGroupsEnabled === true;
}

/** To-dos is removed: off for everyone, whatever a saved config still says. Its unused screens go next. */
export function isTodosEnabled(_config: AppConfig | null): boolean {
  return false;
}

/**
 * Profiles is experimental (T-63): Pane's own Agent Farm everywhere, its telemetry switch, and the
 * Profiles screens wait for this switch, turned on once for every install. Saved as `sessionProfilesEnabled`; the
 * removed Profiles engine's `profilesEnabled`, still saved on some computers, never turns it on.
 */
export function isProfilesEnabled(config: AppConfig | null): boolean {
  return config?.sessionProfilesEnabled === true;
}

/** The computer this window shows: this one (`local`), or the saved machine it was switched to (All machines, T-37). */
export function shownHostId(config: AppConfig | null): string {
  return getActiveRemoteHostId(config?.remoteDaemon) ?? LOCAL_MACHINE_ID;
}

/** Copy on select (Settings > Terminal); always on in remote mode, so text lands on this computer's clipboard. */
export function isCopyOnSelectEnabled(config: AppConfig | null): boolean {
  return config?.terminalCopyOnSelect === true || config?.remoteDaemon?.client.mode === 'remote';
}

/** What a click on an .html file in Explorer opens; the browser preview unless the user chose source. */
export function htmlFileOpenModeOf(config: AppConfig | null): HtmlFileOpenMode {
  return config?.htmlFileOpenMode === 'source' ? 'source' : 'preview';
}

export const useConfigStore = create<ConfigStore>((set, get) => ({
  config: null,
  isLoading: false,
  error: null,

  subscribeToUpdates: () => {
    if (!configUpdateUnsubscribe) {
      configUpdateUnsubscribe = window.electronAPI?.events?.onConfigUpdated?.((config) => {
        if (JSON.stringify(get().config) !== JSON.stringify(config)) set({ config });
      }) ?? null;
    }
    return () => {
      configUpdateUnsubscribe?.();
      configUpdateUnsubscribe = null;
    };
  },

  fetchConfig: async (ownsRequest = () => true) => {
    if (ownsRequest()) set({ isLoading: true, error: null });
    try {
      const response = await API.config.get();
      if (response.success && response.data) {
        if (ownsRequest()) set({ config: response.data, isLoading: false });
        return response.data;
      } else {
        const message = response.error || 'Failed to fetch config';
        if (ownsRequest()) set({ error: message, isLoading: false });
        throw new Error(message);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch config';
      if (ownsRequest()) set({ error: message, isLoading: false });
      throw new Error(message);
    }
  },

  updateConfig: async (updates: UpdateConfigRequest) => {
    try {
      const response = await API.config.update(updates, getActiveRemoteHostId(get().config?.remoteDaemon));
      if (response.success && response.data) {
        set({ config: response.data, error: null });
        return response.data;
      } else {
        const msg = response.error || 'Failed to update config';
        set({ error: msg });
        throw new Error(msg);
      }
    } catch (error) {
      if (error instanceof Error && get().error) {
        // Already set above — re-throw so callers can react
        throw error;
      }
      set({ error: 'Failed to update config' });
      throw new Error('Failed to update config');
    }
  },

  showKeptConfig: (machineId) => {
    const kept = keptConfigs.get(machineId);
    if (!kept) return false;
    if (get().config !== kept) set({ config: kept });
    return true;
  },
}));

useConfigStore.subscribe((state, previous) => {
  if (state.config && state.config !== previous.config) keptConfigs.set(getActiveRemoteHostId(state.config.remoteDaemon) ?? LOCAL_MACHINE_ID, state.config);
});
