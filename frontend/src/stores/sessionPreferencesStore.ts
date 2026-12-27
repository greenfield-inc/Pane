import type { PermissionMode } from '../../../shared/types/config';
import { create } from 'zustand';
import { getActiveRemoteHostId } from '../../../shared/types/remoteDaemon';
import { useConfigStore } from './configStore';
import { API } from '../utils/api';

export interface SessionCreationPreferences {
  sessionCount: number;
  toolType: 'claude' | 'none';
  selectedTools: {
    claude: boolean;
  };
  claudeConfig: {
    model: 'auto' | 'sonnet' | 'opus' | 'haiku';
    permissionMode: PermissionMode;
    ultrathink: boolean;
  };
  showAdvanced: boolean;
  showSessionOptions: boolean;
  startPinned: boolean;
  baseBranch?: string;
}

const defaultPreferences: SessionCreationPreferences = {
  sessionCount: 1,
  toolType: 'none',
  selectedTools: {
    claude: true
  },
  claudeConfig: {
    model: 'opus',
    permissionMode: 'ignore',
    ultrathink: false
  },
  showAdvanced: false,
  showSessionOptions: false,
  startPinned: false
};

function currentHost() {
  return getActiveRemoteHostId(useConfigStore.getState().config?.remoteDaemon);
}

interface SessionPreferencesStore {
  hostId: string | null | undefined;
  preferences: SessionCreationPreferences;
  isLoading: boolean;
  error: string | null;
  loadPreferences: () => Promise<void>;
  updatePreferences: (updates: Partial<SessionCreationPreferences>) => Promise<void>;
  resetPreferences: () => void;
}

export const useSessionPreferencesStore = create<SessionPreferencesStore>((set, get) => ({
  hostId: null,
  preferences: defaultPreferences,
  isLoading: false,
  error: null,

  loadPreferences: async () => {
    const hostId = currentHost();
    set({ hostId: undefined, isLoading: true, error: null, ...(get().hostId !== hostId && { preferences: defaultPreferences }) });
    try {
      const response = await API.config.getSessionPreferences();
      if (hostId !== currentHost()) return;
      if (response.success && response.data) {
        // Merge with defaults to ensure all fields are present
        const mergedPreferences: SessionCreationPreferences = {
          ...defaultPreferences,
          ...response.data,
          selectedTools: {
            ...defaultPreferences.selectedTools,
            ...response.data.selectedTools
          },
          claudeConfig: {
            ...defaultPreferences.claudeConfig,
            ...response.data.claudeConfig
          }
        };
        mergedPreferences.sessionCount = defaultPreferences.sessionCount;
        set({ hostId, preferences: mergedPreferences, isLoading: false });
      } else {
        set({ error: response.error || 'Failed to load session preferences', isLoading: false });
      }
    } catch {
      if (hostId !== currentHost()) return;
      set({ error: 'Failed to load session preferences', isLoading: false });
    }
  },

  updatePreferences: async (updates: Partial<SessionCreationPreferences>) => {
    const hostId = currentHost();
    if (get().hostId === undefined && !get().isLoading) await get().loadPreferences();
    if (get().hostId !== hostId || currentHost() !== hostId) return;
    const allowedUpdates = { ...updates };
    delete allowedUpdates.sessionCount;
    const currentPreferences = get().preferences;
    
    // Deep merge the updates while keeping session count at its default
    const newPreferences: SessionCreationPreferences = {
      ...currentPreferences,
      ...allowedUpdates,
      selectedTools: {
        ...currentPreferences.selectedTools,
        ...allowedUpdates.selectedTools
      },
      claudeConfig: {
        ...currentPreferences.claudeConfig,
        ...allowedUpdates.claudeConfig
      },
      sessionCount: defaultPreferences.sessionCount
    };

    // Update local state immediately
    set({ preferences: newPreferences, error: null });

    // Save to backend
    try {
      const response = await API.config.updateSessionPreferences(newPreferences, hostId);
      if (hostId !== currentHost()) return;
      if (!response.success) {
        // Revert on failure
        set({ preferences: currentPreferences, error: response.error || 'Failed to save preferences' });
      }
    } catch {
      if (hostId !== currentHost()) return;
      // Revert on failure
      set({ preferences: currentPreferences, error: 'Failed to save preferences' });
    }
  },

  resetPreferences: () => {
    set({ preferences: defaultPreferences });
  }
}));
