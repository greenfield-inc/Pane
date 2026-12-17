import { create } from 'zustand';
import { EMPTY_PROJECT_GROUP_LAYOUT, type ProjectGroupLayout } from '../../../shared/types/project-groups';
import type { Project } from '../types/project';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import { API } from '../utils/api';
import { arrangeProjects, groupOfProject, moveProjectToGroup } from '../utils/project-groups';
import { showActionError } from './errorStore';
import { isReadOnlyHost } from './readOnlyHostStore';

interface SidebarProjectsState {
  projects: Project[];
  layout: ProjectGroupLayout;
  loadError: string | null;
  /** Undefined until the groups and projects belong to the same host. Null means this computer. */
  hostId: string | null | undefined;
  load: () => Promise<void>;
  reset: () => void;
  update: (change: (layout: ProjectGroupLayout) => ProjectGroupLayout) => Promise<'saved' | 'failed' | 'superseded'>;
  moveProject: (sourceId: number, targetId: number) => Promise<void>;
}

// Configuration can switch before the connection that actually serves projects.
async function servingHostId(): Promise<string | null | undefined> {
  try {
    const response = await window.electronAPI.remoteDaemon.getConnectionState();
    if (!response.success || !response.data) return undefined;
    return response.data.mode === 'remote' ? response.data.activeProfileId ?? undefined : null;
  } catch (error) {
    console.warn('Could not identify the host serving sidebar projects.', error);
    return undefined;
  }
}

export const useSidebarProjectsStore = create<SidebarProjectsState>((set, get) => {
  let request = 0;
  // A list refresh may replace every project object while a move is pending.
  // Only another move or a host change supersedes that move's result.
  let moveRevision = 0;
  let saved = EMPTY_PROJECT_GROUP_LAYOUT;
  let saveRevision = 0;
  let savedRevision = 0;
  const clear = { loadError: null, projects: [], layout: EMPTY_PROJECT_GROUP_LAYOUT, hostId: undefined };

  return {
    ...clear,
    reset: () => {
      ++request;
      ++moveRevision;
      savedRevision = ++saveRevision;
      set(clear);
    },
    load: async () => {
      const read = ++request;
      try {
        // Main routes the list between these two connection reads. Never pair a list
        // that crossed a switch with another computer's project ids.
        const [before, response] = await Promise.all([servingHostId(), API.projects.getAll()]);
        const hostId = await servingHostId();
        if (request !== read) return;
        if (!response.success || !response.data) {
          throw new Error(response.error || 'The host did not return its project list.');
        }
        const projects = response.data;
        if (hostId === undefined || before === undefined) {
          set({ ...clear, projects, loadError: 'Pane could not identify the host. Project groups are unavailable.' });
          return;
        }
        if (before !== hostId) {
          set(clear);
          return;
        }
        // Refreshing a project name or order must keep edits made during the read.
        if (get().hostId === hostId) {
          set({ projects, loadError: null });
          return;
        }
        try {
          const groups = await window.electronAPI.uiState.getProjectGroups(hostId);
          if (!groups.success || !groups.data) throw new Error(groups.error || 'Pane did not return the saved groups.');
          // Only the read that made the backup has its key, even if a refresh superseded it.
          if (groups.data.recovery) showActionError('Pane backed up unreadable project groups', groups.data.recovery);
          if (request !== read) return;
          savedRevision = ++saveRevision;
          saved = groups.data.layout;
          set({ projects, layout: saved, hostId, loadError: null });
        } catch (cause) {
          if (request !== read) return;
          set({ ...clear, projects, loadError: ipcErrorMessage(cause, 'Could not load project groups.') });
        }
      } catch (cause) {
        if (request === read) {
          set({ loadError: `Could not refresh projects. ${ipcErrorMessage(cause, 'The host did not answer.')}` });
        }
      }
    },
    moveProject: async (sourceId, targetId) => {
      if (isReadOnlyHost() || sourceId === targetId) return;
      const { projects, layout, hostId, update } = get();
      if (hostId === undefined) {
        showActionError('Project order unchanged', 'Pane could not load this host’s groups. Choose Retry under Projects, then try the move again.');
        return;
      }
      const ordered = arrangeProjects(projects, layout).flatMap(section => section.projects);
      const from = ordered.findIndex(project => project.id === sourceId);
      const to = ordered.findIndex(project => project.id === targetId);
      if (from === -1 || to === -1) return;

      const move = ++moveRevision;
      const target = groupOfProject(layout, targetId);
      const joins = groupOfProject(layout, sourceId)?.id !== target?.id;
      if (joins) {
        // Persist membership before changing the order shared with other clients.
        const result = await update(current => moveProjectToGroup(current, sourceId, target?.id ?? null));
        if (result === 'superseded' && move === moveRevision && get().hostId === hostId) {
          // A later edit may have saved the membership even though this write failed.
          showActionError('Project order unchanged', 'The group save failed during another edit. Check the group and drag the project again to set its position.');
        }
        if (result !== 'saved') return;
      }

      // Main may have switched before the renderer received the reset event.
      const serving = await servingHostId();
      const current = get();
      if (move !== moveRevision || current.hostId !== hostId) return;
      if (serving === undefined) {
        showActionError(joins ? 'Group saved, project order unchanged' : 'Project order unchanged',
          'Pane could not confirm which host is connected. Check the machine menu and try moving the project again.');
        return;
      }
      if (serving !== hostId || isReadOnlyHost()) return;
      const moved = current.projects.find(project => project.id === sourceId);
      const reordered = current.projects.filter(project => project.id !== sourceId);
      const targetIndex = reordered.findIndex(project => project.id === targetId);
      if (!moved || targetIndex === -1) return;

      // Use the latest list, but the drag direction the person saw in the sidebar.
      reordered.splice(from > to ? targetIndex : targetIndex + 1, 0, moved);
      ++request;
      set({ projects: reordered });

      try {
        const response = await API.projects.reorder(reordered.map(({ id }, displayOrder) => ({ id, displayOrder })));
        if (!response.success) throw new Error(response.error || 'The host did not confirm the new order.');
        if (move === moveRevision && get().hostId === hostId) window.dispatchEvent(new Event('project-changed'));
      } catch (cause) {
        if (move !== moveRevision || get().hostId !== hostId) return;
        const joined = joins && groupOfProject(get().layout, sourceId)?.id === target?.id;
        showActionError(
          joined ? `${moved.name} moved to ${target?.name ?? 'no group'}, but its new place was not saved` : 'Could not save the new project order',
          cause,
        );
        await get().load();
      }
    },
    update: async change => {
      const { hostId, layout } = get();
      if (hostId === undefined) {
        showActionError('Project groups unchanged', 'Pane could not load this host’s groups. Choose Retry under Projects, then try the change again.');
        return 'failed';
      }
      const next = change(layout);
      if (next === layout) return 'saved';
      const revision = ++saveRevision;
      set({ layout: next });

      // Main writes whole layouts synchronously in send order. Only the latest edit
      // can roll back, and only to a layout main accepted for this host.
      try {
        const result = await window.electronAPI.uiState.saveProjectGroups(hostId, next);
        if (!result.success) throw new Error(result.error || 'Pane did not confirm the save.');
        if (revision > savedRevision) {
          savedRevision = revision;
          saved = next;
        }
        return 'saved';
      } catch (cause) {
        if (revision !== saveRevision || hostId !== get().hostId) return 'superseded';
        set({ layout: saved });
        showActionError('Project groups restored to the last saved layout', cause);
        return 'failed';
      }
    },
  };
});
