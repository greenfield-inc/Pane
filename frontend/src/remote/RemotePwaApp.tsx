import type { JsonValue } from '../../../shared/validation/boundaryDecoder';
import { downloadBytes } from '../components/documents/documentFiles';
import { tokenAccess } from '../../../shared/types/accessLevel';
import { setHostAccess, useReadOnlyHost } from '../stores/readOnlyHostStore';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { OrchestrationSessionSummary, OrchestrationSessionView } from '../../../shared/types/orchestrationSession';
import { pausedMarkOf, type BrowserPanelState, type PanelActivationRequest, type ToolPanel, type ToolPanelType } from '../../../shared/types/panels';
import type { RemotePaneConnectionProfile, RemotePaneConnectionStatus, RemotePwaAffordances } from '../../../shared/types/remoteDaemon';
import type { Session } from '../types/session';
import {
  RemoteConnectionScreen,
  type RemoteConnectionErrorKind,
} from './components/RemoteConnectionScreen';
import { RemoteCreateOrchestrationSessionDialog } from './components/RemoteCreateOrchestrationSessionDialog';
import { RemoteCreateSessionDialog } from './components/RemoteCreateSessionDialog';
import {
  RemotePanelTabs,
  type RemoteTerminalCreateOptions,
} from './components/RemotePanelTabs';
import { getRemotePanelTabId, getRemotePanelTabPanelId } from './components/remotePanelTabIds';
import { RemoteSessionList } from './components/RemoteSessionList';
import { RemoteSidebar, type RemoteSidebarActions } from './components/RemoteSidebar';
import { RemoteStatusBar } from './components/RemoteStatusBar';
import { singleFlight } from './utils/singleFlight';
import { RemoteTerminalPanel } from './components/RemoteTerminalPanel';
import { RemoteBrowserPanel } from './components/RemoteBrowserPanel';
import { RemoteStreamedBrowser } from './components/RemoteStreamedBrowser';
import type { RelayPreview } from '../../../shared/utils/phonePage';
import { RELAY_CLIENT_COMMANDS } from '../../../shared/types/relay';
import { RemoteExplorerPanel } from './components/RemoteExplorerPanel';
import { RemoteDiffPanel } from './components/RemoteDiffPanel';
import { RemoteChatTab } from './components/RemoteChatTab';
import { AgentFarmProfileDialog } from '../components/chatTab/AgentFarmProfileDialog';
import type { ChatTabCreate } from '../../../shared/types/chatTab';
import { refreshChatAgents, useChatAgentsStore } from '../stores/chatAgentsStore';
import { useRemoteListeningPorts } from './hooks/useRemoteListeningPorts';
import { PORTS_QUIET_INTERVAL_MS } from '../../../shared/types/listeningPorts';
import { decodeRemoteConnectionCode } from '../../../shared/remoteClient/pairing';
import { RemoteRuntimeAdapter, type RemoteProjectWithSessions } from './runtime/remoteRuntimeAdapter';
import { loadRemoteProfiles, saveRemoteProfiles } from './runtime/remoteProfileStorage';
import { withNewProfiles } from '../../../shared/remoteClient/relay';
import { browserPairingJoin, pairingErrorText, pairThisBrowser, takePairingSecret } from './runtime/relayBrowserPairing';
import type { RelayLinkJoin } from '../../../shared/remoteClient/relayLinkPreview';
import { RemotePairJoinScreen } from './components/RemotePairJoinScreen';
import { RelayConnectionBar } from './components/RelayConnectionBar';
import { getClientLabel, getRuntimeId } from './runtime/remoteDaemonBrowserClient';
import { addNativeAppListener, isNativeMobile } from './runtime/nativeMobile';
import { consumeNativePushRoute, getNativePushStatus, installNativePushRouting, revokeNativePush, setupNativePush, updateNativePushControls, type NativePushRoute } from './runtime/nativePush';
import { findSessionName, phoneShows, useRemoteSessionStore, visibleTabs } from './stores/remoteSessionStore';
import { readRemoteView } from './stores/remoteViewMemory';
import { useRemoteBrowserHistory, type RemoteHistoryView } from './remoteBrowserHistory';
import { subscribeRemotePanelStatus } from './runtime/remotePanelStatus';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { ErrorDialog } from '../components/ErrorDialog';
import { UndoToast } from '../components/ui/UndoToast';
import { PortalContainerProvider } from '../contexts/PortalContainerContext';
import { DevicePanel } from '../components/panels/device/DevicePanel';
import { DeviceClientContext } from '../components/panels/device/deviceClient';
import { remoteDeviceClient } from './components/remoteDeviceClient';
import { RemoteTodos } from './components/RemoteTodos';
import { useReadHere } from './hooks/useReadHere';
import { forgetTyped } from './utils/forgetTyped';
import { dropOpenFiles } from './utils/unsavedFiles';
import { terminalClosed, terminalOpened } from './utils/terminalDrafts';
import { forgetReadyMarks } from './utils/readyMarks';
import { remoteDictation, startRemoteApprovals } from './runtime/remoteTodosHost';
import { DictationLayer } from '../controller/ControllerDictation';
import { isOverlayRoute, parseRouteView, routeParent, routeView, type PhoneTodosRoute } from '../components/todos/phone/phoneRoute';
import { todoDetailNow, useSessionTodosWaiting, useTodosStore } from '../stores/todosStore';
import type { PhoneTodosSession } from '../components/todos/phone/PhoneSessionTodos';
import { LoadingStatus } from '../components/ui/Skeleton';
import { LinkPopoverHost, type LinkActions } from '../components/links/LinkPopover';

const EMPTY_AFFORDANCES: RemotePwaAffordances = {
  terminalShortcuts: [],
  customCommands: [],
  voiceTranscription: {
    availableModes: [],
    defaultMode: 'streaming',
    configured: {
      cleanup: false,
      recorded: false,
      streaming: false,
      fal: false,
      deepgram: false,
      openRouter: false,
    },
    modes: {
      streaming: {
        label: 'Live',
        priceLabel: '~$0.462/hr ASR + cleanup',
        latencyLabel: 'Realtime text while speaking',
        recommended: true,
      },
      recorded: {
        label: 'Batch',
        priceLabel: '~$0.084/hr full pipeline',
        latencyLabel: 'Text appears after stop',
        recommended: false,
      },
    },
  },
};

const DEFAULT_PUSH_CONTROLS = { needsInputEnabled: true, completedEnabled: true };

/** Set by Disconnect so the next open shows the connect form; cleared by the next successful connect. */
const AUTO_CONNECT_PAUSED_KEY = 'pane.remotePwa.autoConnectPaused';
function setAutoConnectPaused(paused: boolean): void {
  try {
    if (paused) window.localStorage.setItem(AUTO_CONNECT_PAUSED_KEY, '1');
    else window.localStorage.removeItem(AUTO_CONNECT_PAUSED_KEY);
  } catch {
    // Without storage the PWA reconnects on every open, which is the default.
  }
}
function isAutoConnectPaused(): boolean {
  try { return window.localStorage.getItem(AUTO_CONNECT_PAUSED_KEY) === '1'; } catch { return false; }
}

/** Events that change which Panes or repositories there are. Others, like output or changed files, say nothing about the list. */
const LIST_CHANGES: ReadonlySet<string> = new Set(['session:created', 'session:deleted', 'sessions:loaded', 'project:updated', 'project:list-changed']);

interface ConnectionState {
  adapter: RemoteRuntimeAdapter | null;
  activeProfile: RemotePaneConnectionProfile | null;
  connectionStatus: RemotePaneConnectionStatus;
  /** What the connection last reported; each status update replaces it. */
  connectionError: string | null;
  /** What the person's last action failed with; it stays until they act again. */
  actionError: string | null;
  connectionErrorKind: RemoteConnectionErrorKind | null;
  updateIntent?: import('../../../shared/remoteClient/updateIntent').RemoteUpdateIntent | null;
}
const INITIAL_CONNECTION: ConnectionState = {
  adapter: null, activeProfile: null, connectionStatus: 'local', connectionError: null, actionError: null,
  connectionErrorKind: null,
};
function connectionReducer(state: ConnectionState, update: Partial<ConnectionState>): ConnectionState {
  // SAFETY: `update` is `Partial<ConnectionState>`, so every own key is a `keyof ConnectionState`.
  for (const key of Object.keys(update) as Array<keyof ConnectionState>) {
    if (!Object.is(state[key], update[key])) {
      return { ...state, ...update };
    }
  }
  return state;
}

const DESKTOP_SIDEBAR_QUERY = '(min-width: 768px)';
function useIsDesktopSidebar(): boolean {
  const [matches, setMatches] = useState(() => (
    globalThis.window?.matchMedia?.(DESKTOP_SIDEBAR_QUERY).matches ?? false
  ));
  useEffect(() => {
    const mql = globalThis.window?.matchMedia?.(DESKTOP_SIDEBAR_QUERY);
    if (!mql) return;
    setMatches(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);
  return matches;
}

export function RemotePwaApp() {
  const [savedProfiles, setSavedProfiles] = useState<RemotePaneConnectionProfile[]>([]);
  const isDesktopSidebar = useIsDesktopSidebar();
  const [profilesLoading, setProfilesLoading] = useState(true);
  const readOnly = useReadOnlyHost();
  const [pendingPushRoute, setPendingPushRoute] = useState<NativePushRoute | null>(null);
  const [pushStatus, setPushStatus] = useState<{ registration: 'registered' | 'not-registered' | 'revoked'; provider: string; message: string; needsInputEnabled?: boolean; completedEnabled?: boolean } | null>(null);
  const [pushControls, setPushControls] = useState(DEFAULT_PUSH_CONTROLS);
  const [{ adapter, activeProfile, connectionStatus, connectionError, actionError, connectionErrorKind, updateIntent }, setConnection] = useState(INITIAL_CONNECTION);
  // The computer reports every few seconds. State, not a reducer: React skips the render when an update changes nothing.
  const updateConnection = useCallback((update: Partial<ConnectionState>) => setConnection(state => connectionReducer(state, update)), []);
  const setLoadError = useCallback((error: string | null) => updateConnection({ connectionError: error }), [updateConnection]);
  const setActionError = useCallback((error: string | null) => updateConnection({ actionError: error }), [updateConnection]);
  const lastError = connectionStatus === 'connected' ? actionError ?? connectionError : connectionError ?? actionError;
  const [loading, setLoading] = useState(false);
  const [creatingTerminal, setCreatingTerminal] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [affordances, setAffordances] = useState<RemotePwaAffordances>(EMPTY_AFFORDANCES);
  const [affordancesLoading, setAffordancesLoading] = useState(false);
  const chatAgents = useChatAgentsStore(state => state.entries);
  const [sidebarActionId, setSidebarActionId] = useState<string | null>(null);
  const [createSessionProject, setCreateSessionProject] = useState<RemoteProjectWithSessions | null>(null);
  const [createOrchestrationOpen, setCreateOrchestrationOpen] = useState(false);
  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const [creationFailure, setCreationFailure] = useState<{ name: string; error: string } | null>(null);
  const [mountedTerminalPanelIds, setMountedTerminalPanelIds] = useState<string[]>([]);
  /** The sidebar row the open Pane was tapped in, so only that copy is highlighted. */
  const [selectedPaneScope, setSelectedPaneScope] = useState<{ paneId: string; scope: string } | null>(null);
  const [archivedSessionToast, setArchivedSessionToast] = useState<OrchestrationSessionSummary | null>(null);
  /** The saved profile being reconnected to on open, until that attempt ends. */
  const [reconnectingProfile, setReconnectingProfile] = useState<RemotePaneConnectionProfile | null>(null);
  /** A pairing link that would join this browser's computers with another group, until the person answers. */
  const [pendingJoin, setPendingJoin] = useState<{ secret: string; join: RelayLinkJoin } | null>(null);
  /** Whether the notification tap that launched the app, if any, has been read; reconnecting waits for it. */
  const [pushRouteChecked, setPushRouteChecked] = useState(() => !isNativeMobile());
  /** Menus opened from the drawer render inside it, so the drawer's focus trap and outside-click dismissal leave them alone. */
  const [drawerElement, setDrawerElement] = useState<HTMLDivElement | null>(null);
  const autoConnectStartedRef = useRef(false);
  const profilesLoadedRef = useRef(false);
  const activeRuntimeRef = useRef<RemoteRuntimeAdapter | null>(null);
  /** Counts connection drops, so a request can tell it was held through one. */
  const dropsRef = useRef(0);
  const panelLoadRequestRef = useRef(0);
  const sidebarOpenerRef = useRef<HTMLElement | null>(null);
  const createSessionOpenerRef = useRef<HTMLElement | null>(null);
  const createOrchestrationOpenerRef = useRef<HTMLElement | null>(null);
  /** Bumped by each Pane or Session open, so a slow Session open cannot replace a later choice. */
  const navigationRequestRef = useRef(0);
  const archivedLoadRequestRef = useRef(0);
  const archivedLoadingForRuntimeRef = useRef<RemoteRuntimeAdapter | null>(null);
  const pushRoutePanelRef = useRef<{ sessionId: string; panelId: string } | null>(null);
  /** To-dos on screen (P7): its screen, or null while a Pane or Session shows. */
  const [todosRoute, setTodosRoute] = useState<PhoneTodosRoute | null>(null);
  /** The history views under each To-dos screen opened forward, so back can step out through the history. */
  const todosStackRef = useRef<string[]>([]);
  const todosAvailable = useTodosStore(state => state.snapshot !== null);
  // T-39: the host turned To-dos off: a To-dos screen open (or restored from history) closes back to the workspace.
  const hostTodosOff = useTodosStore(state => state.hostTodosOff);
  useEffect(() => { if (hostTodosOff && todosRoute) setTodosRoute(null); }, [hostTodosOff, todosRoute]);
  /** To-dos opened from a Session's header (T-23): that Session's list, until To-dos closes. */
  const [todosSession, setTodosSession] = useState<PhoneTodosSession | null>(null);
  useEffect(() => { if (!todosRoute) setTodosSession(null); }, [todosRoute]);

  useEffect(() => {
    void loadRemoteProfiles()
      .then(profiles => { profilesLoadedRef.current = true; setSavedProfiles(profiles); })
      .catch(error => setActionError(error instanceof Error ? error.message : 'Could not load saved remote connections.'))
      .finally(() => setProfilesLoading(false));
  }, [setActionError]);
  useEffect(() => {
    let mounted = true;
    void installNativePushRouting()
      .then(consumeNativePushRoute)
      .then(route => {
        if (!mounted) return;
        // Set together so the reconnect effect sees the route in the same render.
        if (route) setPendingPushRoute(route);
        setPushRouteChecked(true);
      })
      .catch(error => {
        if (!mounted) return;
        setActionError(error instanceof Error ? error.message : 'Native notification setup failed.');
        setPushRouteChecked(true);
      });
    return () => { mounted = false; };
  }, [setActionError]);
  useEffect(() => {
    if (!profilesLoading && profilesLoadedRef.current) {
      void saveRemoteProfiles(savedProfiles).catch(error => {
        setActionError(error instanceof Error ? error.message : 'Could not save remote connections.');
      });
    }
  }, [profilesLoading, savedProfiles, setActionError]);

  const openSidebar = useCallback(() => {
    sidebarOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSidebarOpen(true);
  }, []);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);

  /** Without a repository, starts in desktop's default one: the active repository, else the first. */
  const openCreateSession = useCallback((project?: RemoteProjectWithSessions) => {
    const { projects: hostProjects } = useRemoteSessionStore.getState();
    const initialProject = project ?? hostProjects.find(candidate => candidate.active) ?? hostProjects[0];
    if (!initialProject) return;
    createSessionOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSidebarOpen(false);
    setCreateSessionProject(initialProject);
  }, []);

  const openCreateOrchestrationSession = useCallback(() => {
    createOrchestrationOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSidebarOpen(false);
    setCreateOrchestrationOpen(true);
  }, []);

  const projects = useRemoteSessionStore(state => state.projects);
  const selectedSessionId = useRemoteSessionStore(state => state.selectedSessionId);
  const selectedPanelId = useRemoteSessionStore(state => state.selectedPanelId);
  const gone = useRemoteSessionStore(state => state.gone);
  const selectedSessionPanels = useRemoteSessionStore(state => (
    state.selectedSessionId ? state.panelsBySessionId[state.selectedSessionId] : undefined
  ));
  const setProjects = useRemoteSessionStore(state => state.setProjects);
  const upsertSession = useRemoteSessionStore(state => state.upsertSession);
  const selectSession = useRemoteSessionStore(state => state.selectSession);
  const setPanels = useRemoteSessionStore(state => state.setPanels);
  const setSelectedPanel = useRemoteSessionStore(state => state.setSelectedPanel);
  const upsertPanel = useRemoteSessionStore(state => state.upsertPanel);
  const removePanel = useRemoteSessionStore(state => state.removePanel);
  const resetRemoteHost = useRemoteSessionStore(state => state.reset);
  const openSession = useRemoteSessionStore(state => state.openSession);
  const openOrchestrationSession = useRemoteSessionStore(state => state.openOrchestrationSession);
  const orchestrationSessions = useRemoteSessionStore(state => state.orchestrationSessions);
  const setOrchestrationSessions = useRemoteSessionStore(state => state.setOrchestrationSessions);
  const setOrchestrationFailure = useRemoteSessionStore(state => state.setOrchestrationFailure);
  const setArchivedProjects = useRemoteSessionStore(state => state.setArchivedProjects);

  /** Android back while To-dos is open steps out of it; set once the handler exists below. */
  const todosBackRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    let listener: { remove(): Promise<void> } | null = null;
    let cancelled = false;
    void addNativeAppListener('backButton', () => {
      if (sidebarOpen) {
        setSidebarOpen(false);
        return;
      }
      if (todosBackRef.current) {
        todosBackRef.current();
        return;
      }
      if (selectedPanelId) {
        setSelectedPanel(null);
        return;
      }
      if (selectedSessionId) selectSession(null);
    }).then(result => {
      if (cancelled) void result?.remove();
      else listener = result;
    }).catch(() => {});
    return () => { cancelled = true; void listener?.remove(); };
  }, [selectedPanelId, selectedSessionId, selectSession, setSelectedPanel, sidebarOpen]);

  useEffect(() => {
    const route = () => {
      void consumeNativePushRoute().then(detail => {
        if (detail) setPendingPushRoute(detail);
      }).catch(() => setActionError('Could not open the notification.'));
    };
    window.addEventListener('pane-native-push-route', route);
    return () => window.removeEventListener('pane-native-push-route', route);
  }, [setActionError]);

  useEffect(() => {
    if (!adapter || !isNativeMobile()) return;
    let listener: { remove(): Promise<void> } | null = null;
    let active = true;
    void addNativeAppListener('appStateChange', (event) => {
      const isActive = event.isActive === true;
      if (!isActive) adapter.suspend();
      if (isActive && active) adapter.resume();
    }).then(result => {
      if (!active) void result?.remove();
      else listener = result;
    }).catch(() => setActionError('Could not monitor app activity.'));
    return () => { active = false; void listener?.remove(); };
  }, [adapter, setActionError]);

  const selectedSession = useMemo(() => {
    if (!selectedSessionId) return null;
    if (openOrchestrationSession?.internalSession.id === selectedSessionId) return openOrchestrationSession.internalSession;
    for (const project of projects) {
      const session = project.sessions?.find(candidate => candidate.id === selectedSessionId);
      if (session) return session;
    }
    return null;
  }, [openOrchestrationSession, projects, selectedSessionId]);

  const selectedPanels = useMemo(
    () => selectedSessionId ? visibleTabs(openOrchestrationSession, selectedSessionId, selectedSessionPanels ?? []) : [],
    [openOrchestrationSession, selectedSessionId, selectedSessionPanels],
  );
  const terminalPanels = useMemo(
    () => selectedPanels.filter(panel => panel.type === 'terminal'),
    [selectedPanels],
  );
  const selectedPanel = selectedPanels.find(panel => panel.id === selectedPanelId) ?? firstSupportedPanel(selectedPanels);
  const { snapshot: listeningPorts, refresh: refreshListeningPorts } = useRemoteListeningPorts(adapter);
  const deviceClient = useMemo(() => adapter && remoteDeviceClient(adapter, isNativeMobile() ? 'phone' : 'browser'), [adapter]);
  // A browser tab coming on screen shows the host's ports (a new tab lists them), so read them now.
  const browserPanelShown = selectedPanel?.type === 'browser' ? selectedPanel.id : null;
  // SAFETY: The browser panel type discriminator establishes BrowserPanelState.
  const listsPorts = browserPanelShown !== null && !(selectedPanel?.state.customState as BrowserPanelState | undefined)?.currentUrl;
  useEffect(() => {
    if (!browserPanelShown) return;
    refreshListeningPorts(listsPorts ? 'all' : undefined);
    if (!listsPorts) return;
    // A program that starts while the list is on screen is found out about too.
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshListeningPorts('all');
    }, PORTS_QUIET_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [browserPanelShown, listsPorts, refreshListeningPorts]);

  useEffect(() => {
    if (!selectedPanel || selectedPanel.type !== 'terminal') return;
    setMountedTerminalPanelIds(previous => previous.includes(selectedPanel.id)
      ? previous
      : [...previous, selectedPanel.id]);
  }, [selectedPanel]);

  useEffect(() => {
    const currentPanelIds = new Set(terminalPanels.map(panel => panel.id));
    setMountedTerminalPanelIds(previous => previous.filter(panelId => currentPanelIds.has(panelId)));
  }, [terminalPanels]);

  const readProjects = useMemo(() => singleFlight(async (runtime: RemoteRuntimeAdapter) => {
    setLoading(true);
    try {
      const nextProjects = await runtime.getProjectsWithSessions();
      if (runtime !== activeRuntimeRef.current) return null;
      setProjects(nextProjects);
      setLoadError(null);
      return nextProjects;
    } catch (error) {
      if (runtime === activeRuntimeRef.current) setLoadError(error instanceof Error ? error.message : 'Failed to load remote panes');
      return null;
    } finally {
      if (runtime === activeRuntimeRef.current) setLoading(false);
    }
  }), [setProjects, setLoadError]);
  const refreshProjects = useCallback(async (runtime: RemoteRuntimeAdapter | null = adapter) => runtime && readProjects(runtime), [adapter, readProjects]);

  const loadPanels = useCallback(async (sessionId: string, runtime: RemoteRuntimeAdapter | null = adapter) => {
    if (!runtime) return;
    const request = ++panelLoadRequestRef.current;
    try {
      const [panels, activePanel] = await Promise.all([
        runtime.getPanels(sessionId),
        runtime.getActivePanel(sessionId).catch(() => null),
      ]);
      if (runtime !== activeRuntimeRef.current || request !== panelLoadRequestRef.current || useRemoteSessionStore.getState().selectedSessionId !== sessionId) return;
      // Read before setPanels, which fills an empty selection with the first panel.
      const { selectedPanelId: currentPanelId, hostId, openOrchestrationSession: openView } = useRemoteSessionStore.getState();
      const rememberedPanelId = hostId ? readRemoteView(hostId).panelIdByPaneId[sessionId] : undefined;
      setPanels(sessionId, panels);
      const routedPanel = pushRoutePanelRef.current;
      const routeMatches = routedPanel?.sessionId === sessionId && panels.some(panel => panel.id === routedPanel.panelId);
      if (routedPanel?.sessionId === sessionId) pushRoutePanelRef.current = null;
      const strip = visibleTabs(openView, sessionId, panels);
      const shown = (panelId: string | null | undefined) => strip.some(panel => panel.id === panelId && phoneShows(panel)) ? panelId : null;
      const fallbackActiveId = activePanel?.id ?? panels.find(panel => panel.state?.isActive)?.id;
      // This client's own tab first; the host's last-used tab only for a Pane this client has not opened;
      // else the first tab it can show. A tab the phone cannot show is never restored.
      setSelectedPanel(
        routeMatches ? routedPanel.panelId : shown(currentPanelId) ?? shown(rememberedPanelId) ?? shown(fallbackActiveId) ?? firstSupportedPanel(strip)?.id ?? null,
        { restore: !routeMatches },
      );
      if (routedPanel?.sessionId === sessionId && !routeMatches) {
        setActionError('The notified panel is no longer available on this Pane host.');
      } else {
        setLoadError(null);
      }
    } catch (error) {
      if (runtime === activeRuntimeRef.current && request === panelLoadRequestRef.current) setLoadError(error instanceof Error ? error.message : 'Failed to load remote panels');
    }
  }, [adapter, setPanels, setSelectedPanel, setActionError, setLoadError]);

  const loadAffordances = useCallback(async (runtime: RemoteRuntimeAdapter | null = adapter) => {
    if (!runtime) return;
    setAffordancesLoading(true);
    try {
      const nextAffordances = await runtime.getPwaAffordances();
      if (runtime === activeRuntimeRef.current) setAffordances(nextAffordances);
    } catch {
      if (runtime === activeRuntimeRef.current) setAffordances(EMPTY_AFFORDANCES);
    } finally {
      if (runtime === activeRuntimeRef.current) setAffordancesLoading(false);
    }
  }, [adapter]);

  const loadArchived = useCallback(async (runtime: RemoteRuntimeAdapter | null = adapter, options?: { force?: boolean }) => {
    if (!runtime) return;
    if (!options?.force && archivedLoadingForRuntimeRef.current === runtime) return;
    archivedLoadingForRuntimeRef.current = runtime;
    // Only the newest request applies, so an older snapshot never overwrites a later archive or restore.
    const request = ++archivedLoadRequestRef.current;
    try {
      const archived = await runtime.getArchivedProjectsWithSessions();
      if (runtime === activeRuntimeRef.current && request === archivedLoadRequestRef.current) setArchivedProjects(archived);
    } catch (error) {
      if (runtime !== activeRuntimeRef.current || request !== archivedLoadRequestRef.current) return;
      setArchivedProjects([]);
      setLoadError(error instanceof Error ? error.message : 'Failed to load archived panes');
    } finally {
      if (archivedLoadingForRuntimeRef.current === runtime && request === archivedLoadRequestRef.current) {
        archivedLoadingForRuntimeRef.current = null;
      }
    }
  }, [adapter, setArchivedProjects, setLoadError]);

  /** Resolves false when the Session failed to open. */
  const openRemoteOrchestrationSession = useCallback(async (sessionId: string, runtime: RemoteRuntimeAdapter | null = adapter): Promise<boolean> => {
    if (!runtime) return false;
    const request = ++navigationRequestRef.current;
    // What was archived under this page no longer waits to come back (`refreshOrchestrationSessions`). The page
    // that says so stays until the Session opens: without it, a refresh meanwhile would open some Pane.
    useRemoteSessionStore.setState(({ gone }) => ({ gone: gone && { ...gone, id: '' } }));
    try {
      const view = await runtime.openOrchestrationSession(sessionId);
      if (runtime !== activeRuntimeRef.current || request !== navigationRequestRef.current) return true;
      openSession(view);
      setActionError(null);
      return true;
    } catch (error) {
      if (runtime !== activeRuntimeRef.current) return true;
      setActionError(error instanceof Error ? error.message : 'Failed to open Session');
      return false;
    }
  }, [adapter, openSession, setActionError]);

  const workspaceView: RemoteHistoryView = openOrchestrationSession
    ? `session:${openOrchestrationSession.session.id}`
    : selectedSessionId ? `pane:${selectedSessionId}` : null;
  const historyView: RemoteHistoryView = todosRoute ? routeView(todosRoute) : workspaceView;
  const historyEnabled = adapter !== null && !isNativeMobile();
  const { requestView, cancelRequest } = useRemoteBrowserHistory({
    enabled: historyEnabled,
    host: activeProfile?.id ?? '',
    view: historyView,
    overlayOpen: sidebarOpen || createSessionProject !== null || createOrchestrationOpen || (todosRoute !== null && isOverlayRoute(todosRoute)),
    onNavigate: (view) => {
      // Back and Forward retire a Session still opening, even when they land on the view on screen.
      navigationRequestRef.current += 1;
      if (todosRoute) {
        todosStackRef.current = [];
        setTodosRoute(null);
      }
      if (view === workspaceView) return;
      const state = useRemoteSessionStore.getState();
      if (view?.startsWith('session:')) {
        const sessionId = view.slice('session:'.length);
        if (state.orchestrationSessions.some(session => session.id === sessionId && session.archived !== true)) {
          void openRemoteOrchestrationSession(sessionId);
        }
        return;
      }
      const paneId = view?.slice('pane:'.length) ?? null;
      if (paneId && !state.projects.some(project => project.sessions?.some(session => session.id === paneId))) return;
      selectSession(paneId);
    },
    onCloseOverlays: () => {
      setSidebarOpen(false);
      setCreateSessionProject(null);
      setCreateOrchestrationOpen(false);
      setTodosRoute(route => (route && isOverlayRoute(route) ? routeParent(route) : route));
    },
  });

  /** Leaves To-dos for a Pane or Session the person picked. */
  const closeTodos = useCallback(() => {
    todosStackRef.current = [];
    setTodosRoute(null);
  }, []);

  /** Opens a To-dos screen as its own history entry; a form opens over the screen under it. */
  const navigateTodos = useCallback((next: PhoneTodosRoute) => {
    if (!isOverlayRoute(next)) {
      todosStackRef.current.push(historyView ?? '');
      requestView(routeView(next));
    }
    setTodosRoute(next);
  }, [historyView, requestView]);

  const openTodos = useCallback(() => {
    setSidebarOpen(false);
    setTodosSession(null);
    if (todosRoute) {
      // The entry again, from a to-do: back to the list in place.
      setTodosRoute({ screen: 'list' });
      return;
    }
    navigateTodos({ screen: 'list' });
  }, [navigateTodos, todosRoute]);

  /**
   * Back one screen: approval or files → to-do → list → where To-dos was opened from. Through the
   * browser's history when that is where it leads, so browser back and this stay in step.
   */
  const backTodos = useCallback(() => {
    const route = todosRoute;
    if (!route) return;
    if (isOverlayRoute(route)) {
      // The history closes the form's entry itself.
      setTodosRoute(routeParent(route));
      return;
    }
    const parentNumber = route.screen === 'todo' ? todoDetailNow(route.number)?.todo.parentNumber ?? null : null;
    const parent = routeParent(route, parentNumber);
    const stack = todosStackRef.current;
    const under = stack[stack.length - 1];
    const throughHistory = under !== undefined && (parent ? under === routeView(parent) : parseRouteView(under) === null);
    if (historyEnabled && throughHistory) {
      window.history.back();
      return;
    }
    if (parent) setTodosRoute(parent);
    else closeTodos();
  }, [closeTodos, historyEnabled, todosRoute]);
  useEffect(() => {
    todosBackRef.current = todosRoute ? backTodos : null;
  }, [backTodos, todosRoute]);

  // The host's approvals while connected to it; a new host starts with none.
  useEffect(() => (adapter ? startRemoteApprovals(adapter) : undefined), [adapter]);
  const dictation = useMemo(() => (adapter ? remoteDictation(adapter) : null), [adapter]);


  const readOrchestrationSessions = useCallback(async (runtime: RemoteRuntimeAdapter, required = false) => {
    try {
      const { sessions } = await runtime.listOrchestrationSessions();
      if (runtime !== activeRuntimeRef.current) return;
      setOrchestrationSessions(sessions);
      const state = useRemoteSessionStore.getState();
      const openView = state.openOrchestrationSession;
      if (!openView) {
        // The Session this page showed is back: Undo, or restored on another device.
        const back = sessions.find(session => session.id === state.gone?.id && session.archived !== true);
        if (back) await openRemoteOrchestrationSession(back.id, runtime);
        return;
      }
      const record = sessions.find(session => session.id === openView.session.id);
      if (!record || record.archived === true) {
        state.leaveGone({ id: openView.session.id, name: (record ?? openView.session).name || 'Untitled' });
      } else if (record.agent !== openView.agent) {
        // Desktop switched the Session's agent; show the new agent's chat if the Session is still open.
        await runtime.openOrchestrationSession(record.id).then(view => {
          const stillOpen = useRemoteSessionStore.getState().openOrchestrationSession?.session.id === record.id;
          if (runtime === activeRuntimeRef.current && stillOpen) openSession(view, { showChat: true });
        });
      }
    } catch (error) {
      if (runtime !== activeRuntimeRef.current) return;
      const message = error instanceof Error ? error.message : 'Failed to load Sessions';
      if (message.includes('No Pane daemon command registered')) setOrchestrationFailure('unavailable', null);
      else {
        setOrchestrationFailure('error', message);
        if (required) throw error;
      }
    }
  }, [openRemoteOrchestrationSession, openSession, setOrchestrationFailure, setOrchestrationSessions]);
  const sharedOrchestrationRead = useMemo(() => singleFlight((runtime: RemoteRuntimeAdapter) => readOrchestrationSessions(runtime)), [readOrchestrationSessions]);
  const refreshOrchestrationSessions = useCallback(async (runtime: RemoteRuntimeAdapter | null = adapter) => {
    if (runtime) await sharedOrchestrationRead(runtime);
  }, [adapter, sharedOrchestrationRead]);

  const loadArchivedIfShown = useCallback(async (runtime: RemoteRuntimeAdapter) => {
    if (useRemoteSessionStore.getState().archivedProjects !== null) await loadArchived(runtime, { force: true });
  }, [loadArchived]);

  /** Refetches the host's state, e.g. after the event stream was down and events were missed. */
  const resyncHost = useCallback(async (runtime: RemoteRuntimeAdapter | null) => {
    if (!runtime) return;
    await Promise.all([refreshProjects(runtime), refreshOrchestrationSessions(runtime), loadArchivedIfShown(runtime)]);
    const paneId = useRemoteSessionStore.getState().selectedSessionId;
    if (paneId && runtime === activeRuntimeRef.current) await loadPanels(paneId, runtime);
  }, [loadArchivedIfShown, loadPanels, refreshOrchestrationSessions, refreshProjects]);

  /** Clears everything that belongs to the previous host; `hostId` names the next one. */
  const resetHostState = useCallback((hostId: string | null = null) => {
    pushRoutePanelRef.current = null;
    archivedLoadRequestRef.current += 1;
    navigationRequestRef.current += 1;
    resetRemoteHost(hostId);
    setSidebarOpen(false);
    setSidebarActionId(null);
    setCreateSessionProject(null);
    setCreateOrchestrationOpen(false);
    setCreationFailure(null);
    setPushStatus(null);
    setPushControls(DEFAULT_PUSH_CONTROLS);
    setAffordances(EMPTY_AFFORDANCES);
    setAffordancesLoading(false);
    setMountedTerminalPanelIds([]);
    setSelectedPaneScope(null);
    setArchivedSessionToast(null);
    todosStackRef.current = [];
    setTodosRoute(null);
  }, [resetRemoteHost]);

  const reopeningRef = useRef<{ runtime: RemoteRuntimeAdapter; done: Promise<void> } | null>(null);
  /**
   * Reopens the Session this client had open, unless the person already went elsewhere. The first
   * connect and the restore step both ask, in either order, and share one try.
   */
  const reopenRememberedSession = useCallback((runtime: RemoteRuntimeAdapter): Promise<void> => {
    if (reopeningRef.current?.runtime === runtime) return reopeningRef.current.done;
    const { pendingSessionId, orchestrationSessions } = useRemoteSessionStore.getState();
    if (!pendingSessionId || activeRuntimeRef.current !== runtime) return Promise.resolve();
    const reopen = async () => {
      if (orchestrationSessions.some(session => session.id === pendingSessionId && session.archived !== true)) {
        await openRemoteOrchestrationSession(pendingSessionId, runtime);
      }
      if (activeRuntimeRef.current === runtime && useRemoteSessionStore.getState().pendingSessionId === pendingSessionId) {
        useRemoteSessionStore.getState().cancelSessionRestore();
      }
    };
    const done = reopen();
    reopeningRef.current = { runtime, done };
    return done;
  }, [openRemoteOrchestrationSession]);

  const connectProfile = useCallback(async (profile: RemotePaneConnectionProfile) => {
    const runtime = new RemoteRuntimeAdapter(profile);
    activeRuntimeRef.current?.disconnect();
    activeRuntimeRef.current = runtime;
    setHostAccess(runtime.access);
    updateConnection({ ...INITIAL_CONNECTION, connectionStatus: 'connecting' });
    resetHostState(profile.id);
    updateConnection({ adapter: runtime, activeProfile: profile });
    runtime.onRestore(async signal => {
      // Required reads reject on failure; run one clean pass instead of refetching everything twice via resyncHost.
      const [nextProjects] = await Promise.all([
        runtime.getProjectsWithSessions(),
        // On its own: the connection waits for this step, and a shared read may be waiting for the connection.
        readOrchestrationSessions(runtime, true),
        loadArchivedIfShown(runtime),
      ]);
      if (signal.aborted || runtime !== activeRuntimeRef.current) return;
      setProjects(nextProjects);
      // The first connect may have failed, and this is the retry that got through. Not awaited: `connected` waits for this step.
      void reopenRememberedSession(runtime);
      const paneId = useRemoteSessionStore.getState().selectedSessionId;
      if (paneId) await loadPanels(paneId, runtime);
      setLoadError(null);
    });

    try {
      await runtime.connect();
      if (activeRuntimeRef.current !== runtime) return null;
      updateConnection({ adapter: runtime, activeProfile: profile });
      setAutoConnectPaused(false);
      saveProfile(profile, setSavedProfiles);
      await Promise.all([refreshProjects(runtime), refreshOrchestrationSessions(runtime), loadAffordances(runtime)]);
      await reopenRememberedSession(runtime);
      return activeRuntimeRef.current === runtime ? runtime : null;
    } catch {
      if (activeRuntimeRef.current !== runtime) return null;
      const state = runtime.getStatus();
      updateConnection({ connectionStatus: state.status, connectionError: state.lastError });
      // The client owns bounded recovery. Keep its workspace and subscriptions
      // alive through an initial network failure; auth errors stop immediately.
      return runtime;
    }
  }, [loadAffordances, loadArchivedIfShown, loadPanels, readOrchestrationSessions, refreshOrchestrationSessions, refreshProjects, reopenRememberedSession, resetHostState, setLoadError, setProjects, updateConnection]);

  useEffect(() => {
    if (!pendingPushRoute || profilesLoading) return;
    // Claim this route before connecting: profile/store updates must not start it again.
    const route = pendingPushRoute;
    setPendingPushRoute(null);
    const profile = savedProfiles.find(candidate => candidate.id === route.hostProfileId);
    if (!profile) {
      setActionError('The notification belongs to a connection that is no longer saved.');
      return;
    }
    const applyRoute = (runtime: RemoteRuntimeAdapter | null) => {
      if (!runtime || runtime !== activeRuntimeRef.current) return;
      if (route.paneId) {
        const state = useRemoteSessionStore.getState();
        if (!state.projects.some(project => project.sessions?.some(session => session.id === route.paneId))) {
          setActionError('The notified pane is no longer available on this Pane host.');
          return;
        }
        pushRoutePanelRef.current = route.panelId ? { sessionId: route.paneId, panelId: route.panelId } : null;
        closeTodos();
        requestView(`pane:${route.paneId}`);
        selectSession(route.paneId);
        // Selecting the same pane does not rerun the panel-loading effect.
        if (state.selectedSessionId === route.paneId) void loadPanels(route.paneId, runtime);
      }
    };
    if (activeProfile?.id === profile.id) {
      applyRoute(adapter);
      return;
    }
    void connectProfile(profile).then(applyRoute).catch(() => {});
  }, [activeProfile?.id, adapter, closeTodos, connectProfile, loadPanels, pendingPushRoute, profilesLoading, requestView, savedProfiles, selectSession, setActionError]);

  const pairFromLink = useCallback(async (secret: string, watching = false) => {
    updateConnection({ connectionError: null, actionError: null });
    try {
      const [computer, ...linked] = await pairThisBrowser(window, secret, {
        fetch: (url, init) => fetch(url, init),
        label: getClientLabel(),
        phoneId: getRuntimeId(),
        saved: savedProfiles,
        watching,
      });
      if (!computer) return;
      // Computers the Pane app already linked with this one come along. The browser links none itself:
      // each computer's browser app has its own storage, so it never sees the others.
      setSavedProfiles(previous => withNewProfiles(previous, linked));
      // A read-only link never takes the place of full access this browser already has.
      const saved = tokenAccess(computer.token) === 'read' ? savedProfiles.find(profile => profile.id === computer.id && tokenAccess(profile.token) !== 'read') : undefined;
      await connectProfile(saved ?? computer);
    } catch (error) {
      setActionError(error instanceof Error ? pairingErrorText(error) : 'Pairing failed.');
    }
  }, [connectProfile, savedProfiles, setActionError, updateConnection]);

  // Reconnects to the last used host once on open; a notification tap picks its own host instead.
  useEffect(() => {
    if (profilesLoading || !pushRouteChecked || autoConnectStartedRef.current) return;
    autoConnectStartedRef.current = true;
    // Opened from the pairing page's "Continue in browser": pair with the computer that served this page,
    // first asking when that joins this browser's computers with another group.
    const pairingSecret = takePairingSecret(window);
    if (pairingSecret) {
      void browserPairingJoin(window, pairingSecret, (url, init) => fetch(url, init), savedProfiles).then(join => {
        if (join) setPendingJoin({ secret: pairingSecret, join });
        else void pairFromLink(pairingSecret);
      });
      return;
    }
    // saveProfile keeps the last connected profile first.
    const profile = savedProfiles[0];
    if (!profile || pendingPushRoute || isAutoConnectPaused()) return;
    setReconnectingProfile(profile);
    void connectProfile(profile).catch(() => {}).finally(() => setReconnectingProfile(null));
  }, [connectProfile, pairFromLink, pendingPushRoute, profilesLoading, pushRouteChecked, savedProfiles]);

  const connectCode = useCallback(async (code: string) => {
    updateConnection({ connectionError: null, actionError: null, connectionErrorKind: null });
    let profile: RemotePaneConnectionProfile;
    try {
      profile = decodeRemoteConnectionCode(code);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Invalid remote Pane connection code');
      updateConnection({ connectionErrorKind: 'connection-code' });
      throw error;
    }

    forgetProfilesForBaseUrl(profile.baseUrl, setSavedProfiles);
    // A new code makes this computer a new entry: messages typed under the old one could no longer be reached. Files go by its address and stay.
    for (const replaced of savedProfiles) if (replaced.baseUrl === profile.baseUrl && replaced.id !== profile.id) void forgetTyped({ id: replaced.id });
    await connectProfile(profile);
  }, [connectProfile, savedProfiles, setActionError, updateConnection]);

  const disconnect = useCallback(() => {
    activeRuntimeRef.current?.disconnect();
    activeRuntimeRef.current = null;
    setHostAccess(undefined);
    setAutoConnectPaused(true);
    updateConnection(INITIAL_CONNECTION);
    resetHostState();
    if (activeProfile) void forgetTyped(activeProfile);
  }, [activeProfile, resetHostState, updateConnection]);

  /** Stops the reconnect on open and shows the connect form, without pausing the next one. */
  const cancelReconnect = useCallback(() => {
    activeRuntimeRef.current?.disconnect();
    activeRuntimeRef.current = null;
    setHostAccess(undefined);
    setReconnectingProfile(null);
    updateConnection(INITIAL_CONNECTION);
  }, [updateConnection]);

  const forgetProfile = useCallback((profileId: string) => {
    const profile = savedProfiles.find(candidate => candidate.id === profileId);
    if (!profile) return;
    // Now: a computer that is off takes seconds to give up on, and the page may be closed before.
    void forgetTyped(profile);
    dropOpenFiles(profile.baseUrl);
    void (async () => {
      const runtime = activeProfile?.id === profile.id && adapter ? adapter : new RemoteRuntimeAdapter(profile);
      const ownsRuntime = runtime !== adapter;
      try {
        if (ownsRuntime) await runtime.connect();
        await revokeNativePush(profile, runtime);
      } catch {
        // Forget still removes the local bearer token; the host can revoke by pairing rotation.
      } finally {
        if (ownsRuntime) runtime.disconnect();
        setSavedProfiles(previous => previous.filter(candidate => candidate.id !== profileId));
        forgetReadyMarks(profileId);
      }
    })();
  }, [activeProfile?.id, adapter, savedProfiles]);

  const createTerminal = useCallback(async (options?: RemoteTerminalCreateOptions) => {
    if (!adapter || !selectedSessionId) return;
    setCreatingTerminal(true);
    setActionError(null);
    const runtime = adapter;
    const sessionId = selectedSessionId;
    const requestedFrom = useRemoteSessionStore.getState().selectedPanelId;
    const drops = dropsRef.current;
    try {
      const panel = await runtime.createTerminalPanel(sessionId, options);
      // The host or the open Pane may have changed while the tab was created.
      if (runtime !== activeRuntimeRef.current) return;
      upsertPanel(panel);
      // A create held through a dropped connection lands later, while the person may be typing elsewhere:
      // it joins the tab strip without taking over.
      if (drops !== dropsRef.current || !stillOn(sessionId, requestedFrom)) return;
      setSelectedPanel(panel.id);
      await runtime.setActivePanel(sessionId, panel.id);
    } catch (error) {
      if (runtime === activeRuntimeRef.current) setActionError(error instanceof Error ? error.message : 'Failed to create terminal');
    } finally {
      setCreatingTerminal(false);
    }
  }, [adapter, selectedSessionId, setSelectedPanel, upsertPanel, setActionError]);

  // The host's chat agents for the + menu, read again for each host and whenever it turns chat tabs on.
  useEffect(() => {
    if (adapter && affordances.chatTabsEnabled) void refreshChatAgents(adapter.chatTab);
  }, [adapter, affordances.chatTabsEnabled]);

  /** Opens a chat tab on the host: a plain agent, or an Agent Farm profile (`launch`). Rejects with the host's reason. */
  const createChat = useCallback(async (request: Pick<ChatTabCreate, 'agent' | 'launch'>) => {
    if (!adapter || !selectedSessionId) return;
    setCreatingTerminal(true);
    setActionError(null);
    const runtime = adapter;
    const sessionId = selectedSessionId;
    const requestedFrom = useRemoteSessionStore.getState().selectedPanelId;
    const drops = dropsRef.current;
    try {
      const { panelId } = await runtime.chatTab.create({ sessionId, ...request });
      if (runtime !== activeRuntimeRef.current) return;
      const panels = await runtime.getPanels(sessionId);
      const panel = panels.find(entry => entry.id === panelId);
      if (panel) upsertPanel(panel);
      if (drops !== dropsRef.current || !stillOn(sessionId, requestedFrom)) return;
      setSelectedPanel(panelId);
      await runtime.setActivePanel(sessionId, panelId);
    } catch (error) {
      // The profile dialog shows the reason itself and stays open.
      if (request.launch?.kind === 'profile') throw error;
      if (runtime === activeRuntimeRef.current) setActionError(error instanceof Error ? error.message : 'Failed to open a chat tab');
    } finally {
      setCreatingTerminal(false);
    }
  }, [adapter, selectedSessionId, setSelectedPanel, upsertPanel, setActionError]);

  const createBrowser = useCallback(async () => {
    if (!adapter || !selectedSessionId) return;
    setCreatingTerminal(true);
    setActionError(null);
    const runtime = adapter;
    const sessionId = selectedSessionId;
    const requestedFrom = useRemoteSessionStore.getState().selectedPanelId;
    const drops = dropsRef.current;
    try {
      const panel = await runtime.createBrowserPanel(sessionId);
      // The host or the open Pane may have changed while the tab was created.
      if (runtime !== activeRuntimeRef.current) return;
      upsertPanel(panel);
      if (drops !== dropsRef.current || !stillOn(sessionId, requestedFrom)) return;
      setSelectedPanel(panel.id);
      await runtime.setActivePanel(sessionId, panel.id);
    } catch (error) {
      if (runtime === activeRuntimeRef.current) setActionError(error instanceof Error ? error.message : 'Failed to create browser tab');
    } finally {
      setCreatingTerminal(false);
    }
  }, [adapter, selectedSessionId, setSelectedPanel, upsertPanel, setActionError]);

  /** Shows the new address at once, then saves it on the host for every client; a refused save goes back. */
  const navigateBrowser = useCallback((panel: ToolPanel, currentUrl: string) => {
    if (!adapter) return;
    setActionError(null);
    const state = { ...panel.state, customState: { ...panel.state.customState, currentUrl } };
    const shown = { ...panel, state };
    upsertPanel(shown);
    adapter.updatePanelState(panel.id, state).catch((error: Error) => {
      if (adapter !== activeRuntimeRef.current) return;
      setActionError(error instanceof Error ? error.message : 'Could not open this address.');
      // Only undo this save: a newer address or a host update since then stays.
      const current = useRemoteSessionStore.getState().panelsBySessionId[panel.sessionId]?.find(candidate => candidate.id === panel.id);
      if (current === shown) upsertPanel(panel);
    });
  }, [adapter, upsertPanel, setActionError]);

  const isRelayComputer = activeProfile?.relay !== undefined;
  const relayAddress = useCallback(async (ask: RelayPreview['ask']): Promise<string> => {
    if (!adapter) throw new Error('Not connected to the computer.');
    const { url } = await adapter.invoke<{ url: string }>(RELAY_CLIENT_COMMANDS.previewAddress, [ask]);
    return url;
  }, [adapter]);

  const requestPhoneAddress = useCallback((port: number) => {
    if (!adapter) return;
    setActionError(null);
    adapter.requestPhoneAddress(port).catch((error: Error) => {
      if (adapter === activeRuntimeRef.current) setActionError(error instanceof Error ? error.message : 'Could not open this port.');
    });
  }, [adapter, setActionError]);

  // The Pane the person just picked in the sidebar, until its shown tab has loaded. Selections the
  // app makes itself (the first Pane after loading, back and forward, a notification) never set it.
  const personOpenedPaneRef = useRef<string | null>(null);
  const selectRemoteSession = useCallback((sessionId: string, scope: string) => {
    navigationRequestRef.current += 1;
    personOpenedPaneRef.current = sessionId;
    setSelectedPaneScope({ paneId: sessionId, scope });
    closeTodos();
    requestView(`pane:${sessionId}`);
    selectSession(sessionId);
    setSidebarOpen(false);
  }, [closeTodos, requestView, selectSession]);

  /** A worker line's Open in the Session orchestrator's chat: that worker's Pane, as its row under the Session. */
  const openWorkerPane = useCallback((paneId: string, orchestrationSessionId: string) => {
    selectRemoteSession(paneId, `sessions:${orchestrationSessionId}`);
  }, [selectRemoteSession]);

  /** Runs one pin, archive or restore at a time, marking its row busy. */
  const runSidebarAction = useCallback(async (id: string, failure: string, action: (runtime: RemoteRuntimeAdapter) => Promise<void>) => {
    if (!adapter || sidebarActionId) return;
    setSidebarActionId(id);
    try {
      await action(adapter);
      if (adapter === activeRuntimeRef.current) setActionError(null);
    } catch (error) {
      if (adapter === activeRuntimeRef.current) setActionError(error instanceof Error ? error.message : failure);
    } finally {
      setSidebarActionId(null);
    }
  }, [adapter, sidebarActionId, setActionError]);

  const handleOrchestrationSessionCreated = useCallback((view: OrchestrationSessionView<Session>) => {
    // The create request can finish after a switch to another host.
    if (adapter !== activeRuntimeRef.current) return;
    navigationRequestRef.current += 1;
    closeTodos();
    requestView(`session:${view.session.id}`);
    openSession(view, { showChat: true });
    void refreshOrchestrationSessions(adapter);
  }, [adapter, closeTodos, openSession, refreshOrchestrationSessions, requestView]);

  const sidebarActions = useMemo<RemoteSidebarActions>(() => ({
    selectPane: selectRemoteSession,
    togglePanePinned: (paneId) => void runSidebarAction(paneId, 'Failed to update pinned pane', async (runtime) => {
      await runtime.toggleFavorite(paneId);
      await refreshProjects(runtime);
    }),
    archivePane: (paneId) => {
      const paneName = findSessionName(useRemoteSessionStore.getState().projects, paneId) ?? 'this pane';
      if (!window.confirm(`Archive pane "${paneName}"?`)) return;
      void runSidebarAction(paneId, 'Failed to archive pane', async (runtime) => {
        await runtime.archiveSession(paneId);
        await Promise.all([refreshProjects(runtime), loadArchivedIfShown(runtime)]);
      });
    },
    setPanePaused: (paneId, paused) => void runSidebarAction(paneId, paused ? 'Failed to pause pane' : 'Failed to resume pane', async (runtime) => {
      const note = await runtime.setPaused({ kind: 'pane', id: paneId }, paused);
      await refreshProjects(runtime);
      // Shown where the sidebar shows what it needs the person to read.
      if (note) throw new Error(note);
    }),
    restorePane: (paneId) => void runSidebarAction(paneId, 'Failed to restore pane', async (runtime) => {
      await runtime.restoreSession(paneId);
      await Promise.all([refreshProjects(runtime), loadArchived(runtime, { force: true })]);
    }),
    createPane: openCreateSession,
    openSession: (sessionId) => {
      closeTodos();
      requestView(`session:${sessionId}`);
      setSidebarOpen(false);
      void openRemoteOrchestrationSession(sessionId).then(opened => { if (!opened) cancelRequest(); });
    },
    createSession: openCreateOrchestrationSession,
    toggleSessionPinned: (session) => void runSidebarAction(session.id, 'Failed to update Session pin', async (runtime) => {
      await runtime.updateOrchestrationSession(session.id, { isPinned: session.isPinned !== true });
      await refreshOrchestrationSessions(runtime);
    }),
    setSessionArchived: (session, archived) => {
      // Asks before archiving, as archiving a pane does; restoring and Undo need no confirm.
      if (archived && !window.confirm(`Archive Session "${session.name || 'Untitled'}"? Its Panes are archived too, except ones with work in progress. Undo brings back only the Session.`)) return;
      void runSidebarAction(session.id, archived ? 'Failed to archive Session' : 'Failed to restore Session', async (runtime) => {
        await runtime.updateOrchestrationSession(session.id, { archived });
        setArchivedSessionToast(current => archived ? session : current?.id === session.id ? null : current);
        await refreshOrchestrationSessions(runtime);
      });
    },
    setSessionPaused: (session, paused) => void runSidebarAction(session.id, paused ? 'Failed to pause Session' : 'Failed to resume Session', async (runtime) => {
      const note = await runtime.setPaused({ kind: 'session', id: session.id }, paused);
      await Promise.all([refreshOrchestrationSessions(runtime), refreshProjects(runtime)]);
      if (note) throw new Error(note);
    }),
    reloadSessions: () => void refreshOrchestrationSessions(adapter),
    loadArchived: () => void loadArchived(adapter),
    refresh: () => { setActionError(null); void resyncHost(adapter); },
  }), [adapter, cancelRequest, closeTodos, loadArchived, loadArchivedIfShown, openCreateOrchestrationSession, openCreateSession, openRemoteOrchestrationSession, refreshOrchestrationSessions, refreshProjects, requestView, resyncHost, runSidebarAction, selectRemoteSession, setActionError]);

  // Links in a chat: Open in Pane opens a tab on the host, as the desktop does; the browser and clipboard are this device's.
  const linkActions = useMemo<LinkActions | null>(() => adapter && ({
    openInPane: async (paneId, url) => { await adapter.invoke('runpane:panels:open', [{ paneId, url, placement: 'split', source: 'user' }]); },
    openInBrowser: async url => { window.open(url, '_blank', 'noopener,noreferrer'); },
    copy: url => navigator.clipboard.writeText(url),
  }), [adapter]);

  const dismissArchivedSessionToast = useCallback(() => setArchivedSessionToast(null), []);
  const archivedSessionToastElement = archivedSessionToast && (
    <UndoToast
      key={archivedSessionToast.id}
      message={`Archived ${archivedSessionToast.name || 'Untitled'}`}
      onUndo={() => sidebarActions.setSessionArchived(archivedSessionToast, false)}
      onDismiss={dismissArchivedSessionToast}
    />
  );

  const handleRemoteSessionCreated = useCallback(async (projectId: number, sessionName: string) => {
    if (!adapter) return;

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const nextProjects = await refreshProjects(adapter);
      const createdSessionId = nextProjects ? findSessionIdByName(nextProjects, projectId, sessionName) : null;
      if (createdSessionId) {
        closeTodos();
        requestView(`pane:${createdSessionId}`);
        selectSession(createdSessionId);
        setSidebarOpen(false);
        return;
      }
      await delay(500);
    }

    setSidebarOpen(false);
  }, [adapter, closeTodos, refreshProjects, requestView, selectSession]);

  // With the host's resume-on-open setting, a paused tab the person opens resumes: the tab shown
  // when they pick a Pane or Session, or a tab they pick. Tabs kept loaded out of sight never count.
  const resumeOnOpen = affordances.resumePausedOnOpen === true;
  const resumeOpenedPanel = useCallback((panel: ToolPanel | undefined) => {
    if (!adapter || !resumeOnOpen || !panel || !pausedMarkOf(panel)) return;
    setActionError(null);
    adapter.resumePanel(panel.id).catch((error: Error) => {
      if (adapter === activeRuntimeRef.current) setActionError(error.message || 'Could not resume the tab.');
    });
  }, [adapter, resumeOnOpen, setActionError]);
  useEffect(() => {
    if (!selectedSessionId || !selectedPanel || personOpenedPaneRef.current !== selectedSessionId) return;
    personOpenedPaneRef.current = null;
    resumeOpenedPanel(selectedPanel);
  }, [resumeOpenedPanel, selectedPanel, selectedSessionId]);

  const selectPanel = useCallback((panelId: string) => {
    if (!adapter || !selectedSessionId) return;
    setActionError(null);
    if (panelId !== selectedPanel?.id) resumeOpenedPanel(selectedPanels.find(panel => panel.id === panelId));
    setSelectedPanel(panelId);
    void adapter.setActivePanel(selectedSessionId, panelId).catch(error => {
      setActionError(error instanceof Error ? error.message : 'Failed to set active panel');
    });
  }, [adapter, resumeOpenedPanel, selectedPanel?.id, selectedPanels, selectedSessionId, setSelectedPanel, setActionError]);

  useEffect(() => {
    if (!adapter) return;
    const unsubscribeStatus = adapter.onStatus(state => {
      if (state.status !== 'connected') dropsRef.current += 1;
      updateConnection({ connectionStatus: state.status, connectionError: state.lastError, updateIntent: state.updateIntent });
    });
    return unsubscribeStatus;
  }, [adapter, updateConnection]);

  useEffect(() => adapter ? subscribeRemotePanelStatus(adapter) : undefined, [adapter]);

  useReadHere(adapter, {
    paneId: selectedSessionId,
    session: orchestrationSessions.find(session => session.id === openOrchestrationSession?.session.id),
    panelId: sidebarOpen ? undefined : selectedPanel?.id,
  });

  // Back online or back in view: retry now instead of waiting out the backoff. The Pane app's shell suspends and resumes instead.
  useEffect(() => {
    if (!adapter || isNativeMobile()) return;
    const retry = () => {
      // After five minutes without the computer the client gives up with an error; coming back tries once more.
      if (document.visibilityState === 'visible' && ['reconnecting', 'error'].includes(adapter.getStatus().status)) adapter.retryNow();
    };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [adapter]);

  useEffect(() => {
    // A computer this device only watches sends it no alerts.
    if (!adapter || !activeProfile || !isNativeMobile() || readOnly) return;
    let cancelled = false;
    void (async () => {
      const pushError = await setupNativePush(activeProfile, adapter);
      const status = await getNativePushStatus(adapter);
      if (cancelled) return;
      setPushStatus(status);
      setPushControls({ needsInputEnabled: status?.needsInputEnabled ?? true, completedEnabled: status?.completedEnabled ?? true });
      if (pushError) setActionError(pushError);
    })().catch(error => {
      if (!cancelled) setActionError(error instanceof Error ? error.message : 'Could not set up notifications.');
    });
    return () => { cancelled = true; };
  }, [adapter, activeProfile, readOnly, setActionError]);

  const changePushControl = useCallback((key: 'needsInputEnabled' | 'completedEnabled', value: boolean) => {
    if (!adapter) return;
    setActionError(null);
    const next = { ...pushControls, [key]: value };
    setPushControls(next);
    void updateNativePushControls(adapter, { [key]: value }).then(status => {
      if (adapter !== activeRuntimeRef.current) return;
      if (status) {
        setPushStatus(status);
        setPushControls({ needsInputEnabled: status.needsInputEnabled ?? next.needsInputEnabled, completedEnabled: status.completedEnabled ?? next.completedEnabled });
      }
    }).catch(error => {
      if (adapter !== activeRuntimeRef.current) return;
      setPushControls(pushControls);
      setActionError(error instanceof Error ? error.message : 'Could not update notification settings.');
    });
  }, [adapter, pushControls, setActionError]);

  useEffect(() => {
    if (!adapter) return;
    return adapter.onEvent(event => {
      if (event.channel === 'session:creation-failed') {
        const failure = decodeBoundary(event.args[0], boundary.object({ name: boundary.string, error: boundary.string }));
        setCreationFailure(failure);
        return;
      }
      if (event.channel === 'panel:created' || event.channel === 'panel:updated') {
        // SAFETY: The surrounding typed producer establishes the narrower value shape consumed here.
        const panel = event.args[0] as ToolPanel | undefined;
        if (panel?.id && panel.sessionId) {
          upsertPanel(panel);
          // One moved to a Pane of its own was deleted a moment ago: its unsent text stays with it.
          if (event.channel === 'panel:created') {
            const { hostId } = useRemoteSessionStore.getState();
            terminalOpened(panel.id);
            if (hostId && panel.type === 'chat') void import('../components/chatTab/chatDrafts').then(({ keptDrafts }) => keptDrafts?.tabCreated(hostId, panel.id, panel.sessionId));
          }
        }
        return;
      }

      if (event.channel === 'panel:deleted') {
        // SAFETY: The surrounding typed producer establishes the narrower value shape consumed here.
        const payload = event.args[0] as { panelId?: string; sessionId?: string } | undefined;
        if (payload?.panelId && payload.sessionId) {
          const { panelId } = payload;
          const { hostId } = useRemoteSessionStore.getState();
          removePanel(payload.sessionId, panelId);
          if (!hostId) return;
          // Its unsent text goes with it. This page may not know which kind of tab it was: it loads a Pane's tabs as it opens it.
          terminalClosed(hostId, panelId);
          void import('../components/chatTab/chatDrafts').then(({ keptDrafts }) => keptDrafts?.tabDeleted(hostId, panelId));
        }
        return;
      }

      // The host or an agent asks clients to bring a tab forward; only a client showing that Pane follows.
      // Other clients' tab clicks send nothing.
      if (event.channel === 'panel:activeChanged') {
        // SAFETY: The surrounding typed producer establishes the narrower value shape consumed here.
        const payload = event.args[0] as Partial<PanelActivationRequest> | undefined;
        // A phone stays put when the tab is one it cannot show, such as an editor.
        const panel = payload?.sessionId === selectedSessionId
          ? useRemoteSessionStore.getState().panelsBySessionId[payload.sessionId]?.find(candidate => candidate.id === payload.panelId)
          : undefined;
        if (panel && phoneShows(panel)) {
          setSelectedPanel(panel.id);
        }
        return;
      }

      if (event.channel === 'session:updated') {
        // SAFETY: `session:updated` emits a full Session snapshot; patch it in place to avoid refetching all projects.
        const updated = event.args[0] as Session | undefined;
        // Hidden Panes and repository Panes are never in this list, so reading it again would not show them.
        if (updated?.id && !updated.archived && (upsertSession(updated) || updated.isHidden || updated.isMainRepo)) {
          return;
        }
        void refreshProjects(adapter);
        return;
      }

      if (LIST_CHANGES.has(event.channel)) {
        if (event.channel === 'session:created' || event.channel === 'session:deleted') void loadArchivedIfShown(adapter);
        void refreshProjects(adapter);
        return;
      }

      if (event.channel === 'orchestration-sessions:changed') {
        void refreshOrchestrationSessions(adapter);
      }
    });
  }, [adapter, loadArchivedIfShown, refreshOrchestrationSessions, refreshProjects, removePanel, selectedSessionId, setSelectedPanel, upsertPanel, upsertSession]);

  useEffect(() => {
    if (!selectedSessionId || !adapter) return;
    void loadPanels(selectedSessionId, adapter);
  }, [adapter, loadPanels, selectedSessionId]);

  const sidebarTodos = todosAvailable ? { open: todosRoute !== null, onOpen: openTodos } : undefined;
  const openSessionId = openOrchestrationSession?.session.id ?? '';
  const sessionTodosWaiting = useSessionTodosWaiting(openSessionId);
  const openName = openOrchestrationSession
    // The list carries renames (such as a first-message name); the open snapshot does not.
    ? (orchestrationSessions.find(session => session.id === openOrchestrationSession.session.id)?.name ?? openOrchestrationSession.session.name) || 'Untitled'
    : selectedSession ? selectedSession.name || 'Untitled' : null;
  // The open Session's to-dos (T-23): the same list as the desktop's To-dos tab, full screen, with back.
  const sessionTodos = todosAvailable && openOrchestrationSession && openName ? {
    waiting: sessionTodosWaiting,
    onOpen: () => {
      setTodosSession({ id: openSessionId, name: openName });
      navigateTodos({ screen: 'list' });
    },
  } : undefined;
  /** A to-do's "Open its Session": the Session itself, here. */
  const openTodoSession = (sessionId: string) => {
    closeTodos();
    requestView(`session:${sessionId}`);
    void openRemoteOrchestrationSession(sessionId).then(opened => { if (!opened) cancelRequest(); });
  };

  const connectionBar = (
    <RelayConnectionBar profile={activeProfile ?? reconnectingProfile ?? savedProfiles[0]} status={connectionStatus} lastError={lastError} />
  );
  // What follows is unknown until the saved connections are read (a reconnect, a pairing join, or
  // the connection screen), so the screen stays blank; reading local storage is near-instant.
  if (profilesLoading) return <main className="min-h-dvh bg-bg-primary"><LoadingStatus label="Loading saved connections" /></main>;
  if (pendingJoin) {
    return (
      <RemotePairJoinScreen
        join={pendingJoin.join}
        onLink={() => {
          setPendingJoin(null);
          void pairFromLink(pendingJoin.secret, pendingJoin.join.access === 'read');
        }}
        onCancel={() => setPendingJoin(null)}
      />
    );
  }
  if (reconnectingProfile && (!adapter || !activeProfile)) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-bg-primary px-4 text-center text-text-secondary">
        <p role="status" className="min-w-0 max-w-full truncate">Reconnecting to {reconnectingProfile.label}…</p>
        <button
          type="button"
          onClick={cancelReconnect}
          className="min-h-11 rounded-md px-3 text-sm font-medium text-text-tertiary hover:bg-surface-hover hover:text-text-primary md:min-h-9"
        >
          Cancel
        </button>
      </main>
    );
  }
  if (!adapter || !activeProfile) {
    return (
      <>
        <div className="fixed inset-x-0 top-0 z-[60]">{connectionBar}</div>
        <RemoteConnectionScreen
          savedProfiles={savedProfiles}
          error={lastError}
          errorKind={connectionErrorKind}
          onConnectCode={connectCode}
          onConnectProfile={async profile => { await connectProfile(profile); }}
          onForgetProfile={forgetProfile}
        />
      </>
    );
  }

  return (
    <div className="flex h-dvh min-h-dvh w-full overflow-hidden bg-bg-primary text-text-primary">
      {dictation && <DictationLayer transport={dictation} />}
      <ErrorDialog
        isOpen={creationFailure !== null}
        onClose={() => setCreationFailure(null)}
        title="Failed to Create Pane"
        error={creationFailure?.error ?? ''}
        details={creationFailure ? `Pane: ${creationFailure.name}` : undefined}
      />
      {!isDesktopSidebar && (
      <Dialog.Root open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="pane-scrim fixed inset-0 z-50 bg-black/60 md:hidden" />
          <Dialog.Content
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              // Focus the drawer container directly instead of letting FocusScope walk every row with getComputedStyle.
              event.preventDefault();
              if (event.currentTarget instanceof HTMLElement) {
                event.currentTarget.focus({ preventScroll: true });
              }
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              requestAnimationFrame(() => {
                if (document.activeElement?.closest('[aria-modal="true"]')) return;
                if (sidebarOpenerRef.current?.isConnected) sidebarOpenerRef.current.focus();
              });
            }}
            ref={setDrawerElement}
            className="pane-drawer fixed inset-y-0 left-0 z-50 w-[min(22rem,calc(100vw-2rem))] max-w-full shadow-2xl outline-none md:hidden"
          >
            <Dialog.Title className="sr-only">Remote panes</Dialog.Title>
            <PortalContainerProvider value={drawerElement}>
              <RemoteSidebar
                loading={loading}
                actionId={sidebarActionId}
                actions={sidebarActions}
                selectedPane={selectedPaneScope}
                todos={sidebarTodos}
                opensResuming={resumeOnOpen}
                onClose={closeSidebar}
                className="flex h-full w-full shadow-2xl"
              />
            </PortalContainerProvider>
            {/* Inside the drawer while it is open, or the scrim would cover it. */}
            {archivedSessionToastElement}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      )}
      {/* Once for the whole app, outside the drawer: links in chats need it whether or not the drawer is open. */}
      {linkActions && <LinkPopoverHost actions={linkActions} />}

      {isDesktopSidebar && (
        <RemoteSidebar
          loading={loading}
          actionId={sidebarActionId}
          actions={sidebarActions}
          selectedPane={selectedPaneScope}
          todos={sidebarTodos}
          opensResuming={resumeOnOpen}
          className="hidden w-80 shrink-0 md:flex"
        />
      )}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {todosRoute && (
          <RemoteTodos
            route={todosRoute}
            onNavigate={navigateTodos}
            onReplace={setTodosRoute}
            onBack={backTodos}
            onOpenSidebar={openSidebar}
            onOpenSession={openTodoSession}
            hostLabel={activeProfile.label}
            sessionAgents={affordances.sessionAgents}
            status={connectionStatus}
            session={todosSession ?? undefined}
          />
        )}
        {/* Kept mounted under To-dos, so its terminals and chats don't start over on the way back. */}
        <div className={todosRoute ? 'hidden' : 'contents'}>
          <RemoteStatusBar
            profile={activeProfile}
            openName={openName}
            status={connectionStatus}
            lastError={lastError}
            connection={adapter}
            updateIntent={updateIntent}
            onRetry={() => adapter.retryNow()}
            onDisconnect={disconnect}
            onOpenSidebar={openSidebar}
            todos={sessionTodos}
          />
          {connectionBar}

          {isNativeMobile() && !readOnly && (
            <details className="border-b border-border-primary bg-surface-secondary px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium text-text-secondary">Notifications {pushStatus?.registration === 'registered' ? 'enabled' : 'setup'}</summary>
              <p className="mt-2 text-text-tertiary">{pushStatus?.message ?? 'Allow notifications to receive host attention alerts.'}</p>
              <label className="mt-2 flex items-center gap-2 text-text-secondary">
                <input type="checkbox" disabled={pushStatus?.registration !== 'registered'} checked={pushControls.needsInputEnabled} onChange={event => changePushControl('needsInputEnabled', event.target.checked)} />
                Alert when a Pane needs input
              </label>
              <label className="mt-2 flex items-center gap-2 text-text-secondary">
                <input type="checkbox" disabled={pushStatus?.registration !== 'registered'} checked={pushControls.completedEnabled} onChange={event => changePushControl('completedEnabled', event.target.checked)} />
                Alert when a turn completes
              </label>
            </details>
          )}

          {openOrchestrationSession && <SessionBlockers sessionId={openOrchestrationSession.session.id} fallback={openOrchestrationSession.session.blockers} />}

          <RemotePanelTabs
            panels={selectedPanels}
            selectedPanelId={selectedPanel?.id ?? null}
            creating={creatingTerminal}
            customCommands={affordances.customCommands}
            onSelectPanel={selectPanel}
            onCreateTerminal={createTerminal}
            onCreateBrowser={createBrowser}
            onCreateChat={affordances.chatTabsEnabled && adapter ? agent => void createChat({ agent }) : undefined}
            chatAgents={chatAgents}
            onCreateProfileChat={affordances.chatTabsEnabled && adapter ? () => setProfileDialogOpen(true) : undefined}
          />

          {profileDialogOpen && (
            <AgentFarmProfileDialog onClose={() => setProfileDialogOpen(false)} onCreate={launch => createChat({ launch })} />
          )}

          <RemoteSessionList
            session={selectedSession}
            goneName={gone?.name ?? null}
            panels={selectedPanels}
            onCreateTerminal={createTerminal}
          />

          {selectedSession && terminalPanels
            .filter(panel => panel.id === selectedPanel?.id || mountedTerminalPanelIds.includes(panel.id))
            .map(panel => {
              const selected = panel.id === selectedPanel?.id;
              return (
                <div
                  key={panel.id}
                  id={getRemotePanelTabPanelId(panel.id)}
                  role="tabpanel"
                  aria-labelledby={getRemotePanelTabId(panel.id)}
                  hidden={!selected}
                  tabIndex={0}
                  className={selected ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : undefined}
                >
                  <RemoteTerminalPanel
                    active={selected}
                    adapter={adapter}
                    panel={panel}
                    sessionId={selectedSession.id}
                    connectionStatus={connectionStatus}
                    shortcuts={affordances.terminalShortcuts}
                    shortcutsLoading={affordancesLoading}
                    voiceTranscription={affordances.voiceTranscription}
                    onRefreshShortcuts={() => { void loadAffordances(adapter); }}
                  />
                </div>
              );
            })}

          {selectedSession && selectedPanel && selectedPanel.type !== 'terminal' && (
            <div
              id={getRemotePanelTabPanelId(selectedPanel.id)}
              role="tabpanel"
              aria-labelledby={getRemotePanelTabId(selectedPanel.id)}
              tabIndex={0}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              {selectedPanel.type === 'browser' && adapter && (
                // The page's own copy, or the host's stream while an agent acts on it.
                <RemoteStreamedBrowser key={selectedPanel.id} adapter={adapter} panel={selectedPanel} hostName={activeProfile?.label ?? listeningPorts?.host ?? 'the computer'} ownCopy={onViewLive => (
                  <RemoteBrowserPanel panel={selectedPanel} readFile={readOnly ? undefined : url => adapter.invoke<JsonValue>('panels:read-browser-file', [selectedPanel.id, url]).then(downloadBytes)} ports={listeningPorts} onRefreshPorts={() => refreshListeningPorts('all')} onNavigate={url => navigateBrowser(selectedPanel, url)} onRequestAddress={requestPhoneAddress} onError={setActionError} onRelayAddress={isRelayComputer ? relayAddress : undefined} onViewLive={onViewLive} />
                )} />
              )}
              {selectedPanel.type === 'explorer' && adapter && (
                <RemoteExplorerPanel key={selectedPanel.id} adapter={adapter} panelId={selectedPanel.id} sessionId={selectedPanel.sessionId} ports={listeningPorts} onError={setActionError} />
              )}
              {selectedPanel.type === 'chat' && adapter && (
                <Suspense fallback={null}>
                  <RemoteChatTab key={selectedPanel.id} adapter={adapter} panel={selectedPanel} panels={selectedPanels} worktreePath={selectedSession.worktreePath} connected={connectionStatus === 'connected'}
                    onOpenWorker={openWorkerPane} onSelectPanel={selectPanel} />
                </Suspense>
              )}
              {selectedPanel.type === 'device' && deviceClient && (
                <DeviceClientContext.Provider value={deviceClient}>
                  <DevicePanel key={selectedPanel.id} panel={selectedPanel} isActive />
                </DeviceClientContext.Provider>
              )}
              {selectedPanel.type === 'diff' && adapter && (
                <RemoteDiffPanel key={selectedPanel.id} adapter={adapter} sessionId={selectedPanel.sessionId} />
              )}
              {!phoneShows(selectedPanel) && <UnsupportedPanel session={selectedSession} panel={selectedPanel} />}
            </div>
          )}
        </div>
      </section>

      {createSessionProject && (
        <RemoteCreateSessionDialog
          adapter={adapter}
          projects={projects}
          initialProject={createSessionProject}
          restoreFocusRef={createSessionOpenerRef}
          fallbackFocusRef={sidebarOpenerRef}
          onClose={() => setCreateSessionProject(null)}
          onCreated={handleRemoteSessionCreated}
        />
      )}

      {createOrchestrationOpen && (
        <RemoteCreateOrchestrationSessionDialog
          adapter={adapter}
          sessionAgents={affordances.sessionAgents}
          sessions={orchestrationSessions}
          restoreFocusRef={createOrchestrationOpenerRef}
          fallbackFocusRef={sidebarOpenerRef}
          onClose={() => setCreateOrchestrationOpen(false)}
          onCreated={handleOrchestrationSessionCreated}
        />
      )}

      {!sidebarOpen && archivedSessionToastElement}
    </div>
  );
}

const PANEL_TYPE_LABELS = {
  terminal: 'Terminal',
  diff: 'Diff',
  explorer: 'Explorer',
  editor: 'Editor',
  logs: 'Logs',
  dashboard: 'Dashboard',
  'setup-tasks': 'Setup task',
  browser: 'Browser',
  notes: 'Notes',
  chat: 'Chat',
  device: 'Device',
  computer: 'Computer',
} satisfies Record<ToolPanelType, string>;

/** The open Session's recorded blockers, from the latest Session list. */
function SessionBlockers({ sessionId, fallback }: { sessionId: string; fallback: string[] }) {
  const blockers = useRemoteSessionStore(state => state.orchestrationSessions.find(session => session.id === sessionId)?.blockers) ?? fallback;
  if (blockers.length === 0) return null;
  return (
    <section aria-label="Blockers" className="max-h-28 shrink-0 overflow-y-auto border-b border-border-primary bg-surface-secondary px-4 py-2 text-sm">
      <p className="font-medium text-status-error">Blocked</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-text-secondary">
        {blockers.map((blocker, index) => <li key={`${index}:${blocker}`}>{blocker}</li>)}
      </ul>
    </section>
  );
}

function UnsupportedPanel({ session, panel }: { session: Session; panel: ToolPanel }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center bg-bg-primary p-6">
      <div className="max-w-md rounded-lg border border-border-primary bg-surface-primary p-6">
        <p className="text-sm font-semibold text-text-primary">{panel.title}</p>
        <p className="mt-2 text-sm text-text-secondary">
          {PANEL_TYPE_LABELS[panel.type]} panels are visible in desktop Pane. Remote Pane PWA shows terminal, chat, browser, explorer, diff and device tabs for {session.name}.
        </p>
      </div>
    </div>
  );
}

function firstSupportedPanel(panels: ToolPanel[]): ToolPanel | null {
  return panels.find(phoneShows) ?? panels[0] ?? null;
}

function findSessionIdByName(projects: Array<{ id?: number; sessions?: Session[] }>, projectId: number, sessionName: string): string | null {
  const project = projects.find(candidate => candidate.id === projectId);
  const session = project?.sessions?.find(candidate => candidate.name === sessionName);
  return session?.id ?? null;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function saveProfile(
  profile: RemotePaneConnectionProfile,
  setSavedProfiles: (updater: (profiles: RemotePaneConnectionProfile[]) => RemotePaneConnectionProfile[]) => void,
): void {
  setSavedProfiles(previous => {
    return [profile, ...previous.filter(candidate => (
      candidate.id !== profile.id && candidate.baseUrl !== profile.baseUrl
    ))];
  });
}

function forgetProfilesForBaseUrl(
  baseUrl: string,
  setSavedProfiles: (updater: (profiles: RemotePaneConnectionProfile[]) => RemotePaneConnectionProfile[]) => void,
): void {
  setSavedProfiles(previous => {
    return previous.filter(profile => profile.baseUrl !== baseUrl);
  });
}

/** Whether the person is still on the Pane and tab they asked for a new tab from. */
function stillOn(sessionId: string, panelId: string | null): boolean {
  const { selectedSessionId, selectedPanelId } = useRemoteSessionStore.getState();
  return selectedSessionId === sessionId && selectedPanelId === panelId;
}
