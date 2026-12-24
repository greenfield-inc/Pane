import { create } from 'zustand';
import type { OrchestrationSessionSummary, OrchestrationSessionView } from '../../../../shared/types/orchestrationSession';
import type { ToolPanel } from '../../../../shared/types/panels';
import type { Session } from '../../types/session';
import type { RemoteProjectWithSessions } from '../runtime/remoteRuntimeAdapter';
import { readRemoteView, rememberRemoteView } from './remoteViewMemory';

/** `unavailable` means the host predates Sessions, so the PWA hides them. */
type RemoteOrchestrationAvailability = 'idle' | 'ready' | 'unavailable' | 'error';

/**
 * Everything here belongs to the connected host. `reset` clears it on a host
 * switch or disconnect; the app refetches it after a reconnect.
 */
interface RemoteHostState {
  /** The saved connection this state belongs to; this client's view memory is kept per host. */
  hostId: string | null;
  /**
   * The Session this client had open, read from its memory when connecting.
   * While set, no Pane is selected in its place, so startup cannot overwrite it.
   */
  pendingSessionId: string | null;
  projects: RemoteProjectWithSessions[];
  /** The Pane whose panels are on screen. An open Session shows its own workspace Pane. */
  selectedSessionId: string | null;
  selectedPanelId: string | null;
  panelsBySessionId: Record<string, ToolPanel[]>;
  orchestrationSessions: OrchestrationSessionSummary[];
  orchestrationAvailability: RemoteOrchestrationAvailability;
  orchestrationError: string | null;
  /** The open Session, set while its workspace Pane is selected. */
  openOrchestrationSession: OrchestrationSessionView<Session> | null;
  /**
   * The Pane or Session this screen showed when the host archived or removed it; its name is empty when it isn't known.
   * While set, nothing opens in its place until the person opens something, or it is back on the host.
   */
  gone: { id: string; name: string } | null;
  /** Null until the first archived load. */
  archivedProjects: RemoteProjectWithSessions[] | null;
}

interface RemoteSessionState extends RemoteHostState {
  /** Clears the previous host's state; `hostId` names the host about to connect. */
  reset: (hostId?: string | null) => void;
  /** Ends a pending Session restore that did not happen, showing a Pane instead. */
  cancelSessionRestore: () => void;
  setProjects: (projects: RemoteProjectWithSessions[]) => void;
  /** Leaves the Pane or Session on screen, which the host no longer has. */
  leaveGone: (gone: { id: string; name: string }) => void;
  /** Applies a single `session:updated` payload in place; returns false if the session isn't loaded yet. */
  upsertSession: (session: Session) => boolean;
  selectSession: (sessionId: string | null) => void;
  /** Opens a Session on this client's remembered tab there, or on its chat with `showChat`. */
  openSession: (view: OrchestrationSessionView<Session>, options?: { showChat?: boolean }) => void;
  setOrchestrationSessions: (sessions: OrchestrationSessionSummary[]) => void;
  setOrchestrationFailure: (availability: 'unavailable' | 'error', error: string | null) => void;
  setArchivedProjects: (projects: RemoteProjectWithSessions[]) => void;
  setPanels: (sessionId: string, panels: ToolPanel[]) => void;
  /** Background restoration updates this page and caches only an unremembered default. */
  setSelectedPanel: (panelId: string | null, options?: { restore?: boolean }) => void;
  upsertPanel: (panel: ToolPanel) => void;
  removePanel: (sessionId: string, panelId: string) => void;
}

const INITIAL_HOST_STATE: RemoteHostState = {
  hostId: null,
  pendingSessionId: null,
  projects: [],
  selectedSessionId: null,
  selectedPanelId: null,
  panelsBySessionId: {},
  orchestrationSessions: [],
  orchestrationAvailability: 'idle',
  orchestrationError: null,
  openOrchestrationSession: null,
  gone: null,
  archivedProjects: null,
};

export const useRemoteSessionStore = create<RemoteSessionState>((set, get) => ({
  ...INITIAL_HOST_STATE,

  reset: (hostId = null) => set({
    ...INITIAL_HOST_STATE,
    hostId,
    pendingSessionId: hostId ? readRemoteView(hostId).sessionId : null,
  }),

  cancelSessionRestore: () => set((state) => ({
    pendingSessionId: null,
    selectedSessionId: state.selectedSessionId ?? findRememberedPaneId(state.hostId, state.projects) ?? findFirstSessionId(state.projects),
  })),

  setProjects: (projects) => {
    const { selectedSessionId: shown, openOrchestrationSession: open, projects: before } = get();
    if (shown !== null && open?.internalSession.id !== shown && findSessionName(projects, shown) === null) {
      get().leaveGone({ id: shown, name: findSessionName(before, shown) ?? '' });
    }
    set((state) => {
      // Restored, or a list from before it was made called it gone: it shows again.
      const back = state.gone && findSessionName(projects, state.gone.id) !== null ? state.gone.id : null;
      return {
        projects,
        gone: back ? null : state.gone,
        selectedSessionId: state.selectedSessionId ?? back
          ?? (state.pendingSessionId || state.gone ? null : findRememberedPaneId(state.hostId, projects) ?? findFirstSessionId(projects)),
      };
    });
  },

  leaveGone: (gone) => set({ gone, selectedSessionId: null, selectedPanelId: null, openOrchestrationSession: null }),

  upsertSession: (updated) => {
    let matched = false;
    set((state) => {
      let projectsChanged = false;
      const nextProjects = state.projects.map(project => {
        const list = project.sessions;
        if (!list) return project;
        const idx = list.findIndex(candidate => candidate.id === updated.id);
        if (idx === -1) return project;
        matched = true;
        projectsChanged = true;
        const nextSessions = list.slice();
        nextSessions[idx] = { ...list[idx], ...updated };
        return { ...project, sessions: nextSessions };
      });
      const openView = state.openOrchestrationSession;
      const openMatches = openView?.internalSession.id === updated.id;
      if (openMatches) matched = true;
      if (!projectsChanged && !openMatches) return state;
      const patch: Partial<RemoteSessionState> = {};
      if (projectsChanged) patch.projects = nextProjects;
      if (openMatches && openView) {
        patch.openOrchestrationSession = { ...openView, internalSession: { ...openView.internalSession, ...updated } };
      }
      return patch;
    });
    return matched;
  },

  selectSession: (sessionId) => {
    set({
      selectedSessionId: sessionId,
      selectedPanelId: null,
      openOrchestrationSession: null,
      pendingSessionId: null,
      gone: null,
    });
    const { hostId } = get();
    if (hostId && sessionId) rememberRemoteView(hostId, { paneId: sessionId, sessionId: null });
  },

  openSession: (view, options = {}) => {
    const { hostId } = get();
    const paneId = view.internalSession.id;
    const rememberedPanelId = hostId && !options.showChat ? readRemoteView(hostId).panelIdByPaneId[paneId] : undefined;
    set({
      selectedSessionId: paneId,
      // loadPanels checks the remembered tab against the workspace's visible tabs.
      selectedPanelId: rememberedPanelId ?? view.panel.id,
      openOrchestrationSession: view,
      pendingSessionId: null,
      gone: null,
    });
    if (hostId) rememberRemoteView(hostId, { paneId, sessionId: view.session.id, panelId: rememberedPanelId ? undefined : view.panel.id });
  },

  setOrchestrationSessions: (orchestrationSessions) => set({
    orchestrationSessions,
    orchestrationAvailability: 'ready',
    orchestrationError: null,
  }),

  setOrchestrationFailure: (orchestrationAvailability, orchestrationError) => set({
    orchestrationAvailability,
    orchestrationError,
  }),

  setArchivedProjects: (archivedProjects) => set({ archivedProjects }),

  setPanels: (sessionId, panels) => set((state) => ({
    panelsBySessionId: {
      ...state.panelsBySessionId,
      [sessionId]: panels,
    },
    selectedPanelId: state.selectedPanelId ?? panels[0]?.id ?? null,
  })),

  setSelectedPanel: (panelId, options) => {
    set({ selectedPanelId: panelId });
    const { hostId, selectedSessionId, openOrchestrationSession, panelsBySessionId } = get();
    if (hostId && selectedSessionId && panelId) {
      // A tab the phone cannot show stays viewable, but only its Pane is remembered, so the phone never comes back to it.
      const panel = panelsBySessionId[selectedSessionId]?.find(candidate => candidate.id === panelId);
      const remembered = !panel || phoneShows(panel) ? panelId : undefined;
      rememberRemoteView(hostId, { paneId: selectedSessionId, sessionId: openOrchestrationSession?.session.id ?? null, panelId: remembered }, options);
    }
  },

  upsertPanel: (panel) => set((state) => {
    const panels = state.panelsBySessionId[panel.sessionId] ?? [];
    const nextPanels = panels.some(existing => existing.id === panel.id)
      ? panels.map(existing => existing.id === panel.id ? panel : existing)
      : [...panels, panel];

    return {
      panelsBySessionId: {
        ...state.panelsBySessionId,
        [panel.sessionId]: nextPanels,
      },
      // Only a Pane on screen with no tab yet takes the new tab; otherwise nobody moves.
      selectedPanelId: state.selectedPanelId ?? (panel.sessionId === state.selectedSessionId ? panel.id : null),
    };
  }),

  removePanel: (sessionId, panelId) => {
    const state = get();
    const panels = state.panelsBySessionId[sessionId] ?? [];
    set({ panelsBySessionId: { ...state.panelsBySessionId, [sessionId]: panels.filter(panel => panel.id !== panelId) } });
    if (state.selectedPanelId !== panelId) return;
    // Closing the shown tab elsewhere moves this client to its neighbour in its own tab strip, as closing a browser tab does.
    const strip = visibleTabs(state.openOrchestrationSession, sessionId, panels);
    const index = strip.findIndex(panel => panel.id === panelId);
    const remaining = strip.filter(panel => panel.id !== panelId);
    get().setSelectedPanel(remaining[Math.min(Math.max(index, 0), remaining.length - 1)]?.id ?? null);
  },
}));

export function findFirstSessionId(projects: Array<{ sessions?: Session[] }>): string | null {
  for (const project of projects) {
    const session = project.sessions?.[0];
    if (session) {
      return session.id;
    }
  }
  return null;
}

/** The name of a Pane in the host's list; null when the list does not have it. */
export function findSessionName(projects: Array<{ sessions?: Session[] }>, sessionId: string): string | null {
  for (const project of projects) {
    const session = project.sessions?.find(candidate => candidate.id === sessionId);
    if (session) return session.name || 'Untitled';
  }
  return null;
}

function findRememberedPaneId(hostId: string | null, projects: Array<{ sessions?: Session[] }>): string | null {
  if (!hostId) return null;
  const { paneId } = readRemoteView(hostId);
  return paneId && projects.some(project => project.sessions?.some(session => session.id === paneId)) ? paneId : null;
}

/** Panel types the phone renders; other types open a card pointing to desktop Pane. */
export function phoneShows(panel: ToolPanel): boolean {
  return panel.type === 'terminal' || panel.type === 'chat' || panel.type === 'browser' || panel.type === 'explorer' || panel.type === 'diff' || panel.type === 'device';
}

/** The tabs a client shows for a Pane: a Session's workspace hides other agents' chats. */
export function visibleTabs(openSession: OrchestrationSessionView<Session> | null, paneId: string, panels: ToolPanel[]): ToolPanel[] {
  return openSession?.internalSession.id === paneId ? sessionWorkspacePanels(openSession, panels) : panels;
}

/** A Session shows its current agent's chat first, then its own tools, like desktop; other agents' chats stay hidden. */
function sessionWorkspacePanels(view: OrchestrationSessionView<Session>, panels: ToolPanel[]): ToolPanel[] {
  const agentPanelIds = new Set(Object.values(view.session.panelIds));
  const agentPanel = panels.find(panel => panel.id === view.panel.id) ?? view.panel;
  return [agentPanel, ...panels.filter(panel => !agentPanelIds.has(panel.id))];
}
