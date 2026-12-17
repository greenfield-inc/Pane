import { ipcMain } from 'electron';
import { UIStateManager } from '../services/uiStateManager';
import type { AppServices } from './types';
import { getActiveRemoteHostId } from '../../../shared/types/remoteDaemon';
import { decodeHostNavigationMemory } from '../../../shared/types/hostNavigation';
import type { HostNavigationMemory } from '../../../shared/types/hostNavigation';
import { decodeSessionWorkspaceLayout } from '../../../shared/types/sessionWorkspaceLayout';
import type { SessionWorkspaceLayout } from '../../../shared/types/sessionWorkspaceLayout';
import { decodeSessionPanelLayout } from '../../../shared/types/panels';
import type { SessionPanelLayout } from '../../../shared/types/panels';
import { projectGroupLayoutSchema } from '../../../shared/types/project-groups';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { PaneError, reasonOf } from '../../../shared/paneError';
import { rejectWithPaneErrorText } from '../daemon/commandRegistry';
import type { ProjectGroupLayout } from '../../../shared/types/project-groups';

export function registerUIStateHandlers(services: AppServices) {
  const uiStateManager = new UIStateManager(
    services.databaseService,
    () => getActiveRemoteHostId(services.configManager.getConfig().remoteDaemon),
  );

  ipcMain.handle('ui-state:get-expanded', async () => {
    try {
      return {
        success: true,
        data: uiStateManager.getExpandedState()
      };
    } catch (error) {
      console.error('Error getting expanded state:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:save-expanded', async (_, projectIds: number[], folderIds: string[]) => {
    try {
      uiStateManager.saveExpandedState(projectIds, folderIds);
      return {
        success: true
      };
    } catch (error) {
      console.error('Error saving expanded state:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:save-expanded-projects', async (_, projectIds: number[]) => {
    try {
      uiStateManager.saveExpandedProjects(projectIds);
      return {
        success: true
      };
    } catch (error) {
      console.error('Error saving expanded projects:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:save-expanded-folders', async (_, folderIds: string[]) => {
    try {
      uiStateManager.saveExpandedFolders(folderIds);
      return {
        success: true
      };
    } catch (error) {
      console.error('Error saving expanded folders:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:save-session-sort-ascending', async (_, ascending: boolean) => {
    try {
      uiStateManager.saveSessionSortAscending(ascending);
      return {
        success: true
      };
    } catch (error) {
      console.error('Error saving session sort order:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:save-expanded-sessions', async (_, sessionIds: string[]) => {
    try {
      uiStateManager.saveExpandedSessions(sessionIds);
      return {
        success: true
      };
    } catch (error) {
      console.error('Error saving opened Sessions:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:save-expanded-archived-projects', async (_, projectIds: number[]) => {
    try {
      uiStateManager.saveExpandedArchivedProjects(projectIds);
      return {
        success: true
      };
    } catch (error) {
      console.error('Error saving expanded archived projects:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // Read and save against the host that served the projects. The configured host can
  // change before project reads switch to it. Null names this computer.
  const groupHost = boundary.nullable(boundary.nonEmptyString);
  const readGroups = async (hostId: string | null) => {
    try {
      return { success: true, data: uiStateManager.getProjectGroups(decodeBoundary(hostId, groupHost)) };
    } catch (cause) {
      if (cause instanceof PaneError) throw cause;
      throw new PaneError('PROJECT_GROUPS_READ_FAILED',
        `Pane could not read the project groups. ${reasonOf(cause)}. The saved groups are unchanged.`,
        'Choose Retry under Projects in the sidebar.');
    }
  };
  const saveGroups = async (hostId: string | null, layout: ProjectGroupLayout) => {
    try {
      uiStateManager.saveProjectGroups(decodeBoundary(hostId, groupHost), decodeBoundary(layout, projectGroupLayoutSchema));
      return { success: true };
    } catch (cause) {
      throw new PaneError('PROJECT_GROUPS_SAVE_FAILED',
        `Pane could not save the project groups. ${reasonOf(cause)}. The saved groups are unchanged.`,
        'Try the change again. If it fails again, restart Pane.');
    }
  };
  ipcMain.handle('ui-state:get-project-groups', (_, hostId) => rejectWithPaneErrorText(readGroups(hostId)));
  ipcMain.handle('ui-state:save-project-groups', (_, hostId, layout) => rejectWithPaneErrorText(saveGroups(hostId, layout)));

  ipcMain.handle('ui-state:save-sidebar-section-expanded', async (_, section: 'pinned' | 'repositories' | 'sshHosts' | 'sessions' | 'archived', expanded: boolean) => {
    try {
      if (section !== 'pinned' && section !== 'repositories' && section !== 'sshHosts' && section !== 'sessions' && section !== 'archived') {
        throw new Error(`Invalid sidebar section: ${section}`);
      }

      uiStateManager.saveSidebarSectionExpanded(section, expanded);
      return {
        success: true
      };
    } catch (error) {
      console.error('Error saving sidebar section expanded state:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  // The renderer names the host: it can still be showing the outgoing one while
  // this process has already switched runtimes. Null means this computer.
  ipcMain.handle('ui-state:get-navigation-memory', async (_, hostId: string | null) => {
    try {
      return {
        success: true,
        data: uiStateManager.getNavigationMemory(hostId)
      };
    } catch (error) {
      console.error('Error getting host navigation memory:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:get-launch-chat', async () => {
    try {
      return {
        success: true,
        data: uiStateManager.getLaunchChat(services.databaseService)
      };
    } catch (error) {
      console.error('Error finding the chat to reopen at launch:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:get-session-workspace-layout', async (_, hostId: string | null) => {
    try {
      return {
        success: true,
        data: uiStateManager.getSessionWorkspaceLayout(hostId)
      };
    } catch (error) {
      console.error('Error getting Session workspace layout:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:save-session-workspace-layout', async (_, hostId: string | null, layout: SessionWorkspaceLayout | null) => {
    try {
      // Decoded on the way in, so a stored layout is always readable back and a
      // tree past the tile or depth bounds never reaches the database.
      const decoded = layout === null ? null : decodeSessionWorkspaceLayout(layout);
      if (layout !== null && !decoded) {
        throw new Error('Invalid Session workspace layout');
      }
      uiStateManager.saveSessionWorkspaceLayout(hostId, decoded);
      return {
        success: true
      };
    } catch (error) {
      console.error('Error saving Session workspace layout:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:get-pane-layout', async (_, hostId: string | null, paneId: string) => {
    try {
      return {
        success: true,
        data: uiStateManager.getPaneLayout(hostId, paneId)
      };
    } catch (error) {
      console.error('Error getting Pane layout memory:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:save-pane-layout', async (_, hostId: string | null, paneId: string, layout: SessionPanelLayout | null) => {
    try {
      // Decoded on the way in, so a stored layout is always readable back.
      const decoded = layout === null ? null : decodeSessionPanelLayout(layout);
      if (!paneId || (layout !== null && !decoded)) {
        throw new Error('Invalid Pane layout');
      }
      uiStateManager.savePaneLayout(hostId, paneId, decoded);
      return {
        success: true
      };
    } catch (error) {
      console.error('Error saving Pane layout memory:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle('ui-state:save-navigation-memory', async (_, hostId: string | null, memory: HostNavigationMemory) => {
    try {
      // Decoded on the way in so a stored location is always readable back.
      const decoded = decodeHostNavigationMemory(memory);
      if (!decoded) {
        throw new Error('Invalid host navigation memory');
      }
      uiStateManager.saveNavigationMemory(hostId, decoded);
      return {
        success: true
      };
    } catch (error) {
      console.error('Error saving host navigation memory:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });
}
