import { sessionIsUnread } from '../../../shared/sessionUnread';
import { sessionAgentTabShown } from '../utils/sessionReplyVisible';
import { registerRemoteWorkspaceRestore } from '../utils/remoteRestoration';
import { openSessionApproval, useApprovalColumnStore } from '../stores/approvalColumnStore';
import { SessionApprovalColumn, SessionApprovalsButton } from './approvals/SessionApprovals';
import { openNewSessionApprovals } from './approvals/useSessionApprovals';
import type { CustomCommandResume } from '../../../shared/types/customCommandResume';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Info, RefreshCw, Settings, Terminal, X } from 'lucide-react';
import { API } from '../utils/api';
import type { Session } from '../types/session';
import { PANE_CHAT_AGENT_LABELS, type PaneChatAgent, type PaneChatState } from '../../../shared/types/paneChat';
import type {
  OrchestrationSessionRecord,
  OrchestrationSessionSummary,
  OrchestrationSessionUpdateInput,
  OrchestrationSessionView,
} from '../../../shared/types/orchestrationSession';
import type { SessionTileNode, SessionWorkspaceLayout } from '../../../shared/types/sessionWorkspaceLayout';
import { getActiveRemoteHostId } from '../../../shared/types/remoteDaemon';
import { SessionProvider } from '../contexts/SessionContext';
import { SwitchToChatPaletteEntry } from './panels/SwitchToChat';
import { PanelContainer } from './panels/PanelContainer';
import { DropOverlay } from './panels/DropOverlay';
import { SessionWorkspacePanels } from './SessionWorkspacePanels';
import { SessionTodosTab } from './todos/SessionTodosTab';
import { showSessionTodo } from './todos/sessionTodosTabMemory';
import { SessionTodosSidebar } from './todos/SessionTodosSidebar';
import { SessionTileLayout, type SessionTileContext } from './SessionTileLayout';
import { Button } from './ui/Button';
import { SessionWorkspaceSkeleton } from './SessionWorkspaceSkeleton';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';
import { SessionLaunchFields } from './SessionLaunchFields';
import { SessionChangesPanel, SessionOverviewPanel, useSessionOverview } from './SessionOverviewPanel';
import { newestFullRecord, SessionSettingsForm, withNewerSummary } from '../utils/sessionRecords';
import { useConfigStore } from '../stores/configStore';
import { cn } from '../utils/cn';
import { LiveRegion } from './ui/LiveRegion';
import { Tooltip } from './ui/Tooltip';
import {
  isArchivedOrchestrationSession,
  useOrchestrationSessionStore,
} from '../stores/orchestrationSessionStore';
import { useSessionWorkspaceLayoutStore } from '../stores/sessionWorkspaceLayoutStore';
import { usePanelStore } from '../stores/panelStore';
import { useNavigationStore } from '../stores/navigationStore';
import { shownSnapshot, useSessionTodosWaiting, useShownHostId, useTodosEnabled, useTodosStore } from '../stores/todosStore';
import { TodoStatusIcon } from './todos/TodoStatusIcon';
import { openTodo } from './todos/todosNavigation';
import { todoForSession } from './todos/page/todoSessionLink';
import { configuredAgent } from '../../../shared/agents';
import { useHotkey } from '../hooks/useHotkey';
import { readDraggedSessionId, startSessionDrag, useDraggedSessionId } from '../utils/sessionDrag';
import type { DropZone, LayoutDirection } from '../utils/layoutTree';
import { switchMark } from '../../../shared/switchMarks';
import { useCursorFollowEnabled } from '../services/sessionCursor';
import { useRemoteSessionView } from '../stores/remoteSessionView';
import { RemoteSessionTileBody } from './RemoteSessionView';
import { SessionShowContext, type SessionShow } from '../contexts/SessionShowContext';
import { QuietSkeletons } from './ui/Skeleton';
import { tileOpenOptions } from '../utils/tileOpenOptions';
import {
  cachedSessionView,
  isOpening,
  openSessionView,
  peekSessionView,
  updateCachedSession,
  useSessionViewCache,
  type SessionViewEntry,
} from '../stores/sessionViewCache';
import {
  closeSessionTile,
  dropSessionOnTile,
  findSessionTileInDirection,
  focusSessionTile,
  focusedSessionId,
  focusedSessionTile,
  resizeSessionSplit,
  showSessionInLayout,
  findTileForSession,
  toggleMaximizedTile,
} from '../utils/sessionWorkspaceLayout';

function responseError(response: { success: boolean; error?: string }, fallback: string): Error | null {
  return response.success ? null : new Error(response.error || fallback);
}

/** Every zone, for a tile being offered the Session it already shows. */
const NO_DROP_ZONES: readonly DropZone[] = ['center', 'left', 'right', 'top', 'bottom'];

export function PaneChatView() {
  const [legacyState, setLegacyState] = useState<PaneChatState<Session> | null>(null);
  const [legacyLoading, setLegacyLoading] = useState(true);
  const [legacyError, setLegacyError] = useState<string | null>(null);

  const availability = useOrchestrationSessionStore(state => state.availability);
  const storeError = useOrchestrationSessionStore(state => state.error);
  const hasActiveSessions = useOrchestrationSessionStore(state => state.sessions.some(
    session => !isArchivedOrchestrationSession(session),
  ));
  const loadSessions = useOrchestrationSessionStore(state => state.load);

  const loadLegacyPaneChat = useCallback(async () => {
    setLegacyLoading(true);
    setLegacyError(null);
    try {
      const response = await API.paneChat.getOrCreate();
      const responseFailure = responseError(response, 'Failed to open Pane Chat');
      if (responseFailure || !response.data) throw responseFailure ?? new Error('Failed to open Pane Chat');
      setLegacyState(response.data);
    } catch (cause) {
      setLegacyError(cause instanceof Error ? cause.message : 'Failed to open Pane Chat');
    } finally {
      setLegacyLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!window.electronAPI?.orchestrationSessions) {
      void loadLegacyPaneChat();
      return;
    }
    setLegacyLoading(false);
    void loadSessions();
  }, [loadLegacyPaneChat, loadSessions]);

  if (legacyState) {
    return (
      <LegacyPaneChatWorkspace
        state={legacyState}
        error={legacyError}
        onRetry={loadLegacyPaneChat}
      />
    );
  }

  const isOpening = legacyLoading || availability === 'idle' || (availability === 'loading' && !hasActiveSessions);
  if (isOpening) {
    return <OpeningSessionSkeleton />;
  }

  if (hasActiveSessions) return <SessionWorkspace />;

  const error = availability === 'error' ? storeError ?? 'Sessions could not be loaded' : legacyError;
  return (
    <div className="flex-1 flex items-center justify-center bg-bg-primary p-6">
      <div className="max-w-md text-center">
        <Terminal className="mx-auto mb-3 h-8 w-8 text-text-tertiary" />
        {error ? (
          <>
            <h2 className="text-base font-semibold text-text-primary">Sessions did not open</h2>
            <p role="alert" className="mt-2 text-sm text-text-secondary">{error}</p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-4"
              icon={<RefreshCw className="h-4 w-4" />}
              onClick={() => void loadSessions()}
            >
              Retry
            </Button>
          </>
        ) : (
          <>
            <h2 className="text-base font-semibold text-text-primary">Choose a Session</h2>
            <p className="mt-2 text-sm text-text-secondary">
              Create a new Session or restore one from the archive icon in the sidebar.
            </p>
            <Button
              type="button"
              variant="primary"
              size="sm"
              className="mt-4"
              onClick={() => window.dispatchEvent(new Event('open-create-orchestration-session'))}
            >
              New Session
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tiled Sessions
// ---------------------------------------------------------------------------

/**
 * The window divided between Sessions.
 *
 * Owns the outer layout tree and keeps it agreeing with the rest of the app in
 * both directions: the focused tile's Session is the selected one, and
 * selecting a Session elsewhere (a sidebar click, a restored host) focuses its
 * tile or, when it is not on screen, takes over the focused one. With a single
 * tile that is exactly the pre-tiling behaviour.
 */
function SessionWorkspace() {
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const selectedSessionId = useOrchestrationSessionStore(state => state.selectedSessionId);
  const selectionRevision = useOrchestrationSessionStore(state => state.selectionRevision);
  const hostRevision = useOrchestrationSessionStore(state => state.hostRevision);
  const select = useOrchestrationSessionStore(state => state.select);
  // The sidebar cursor's Session shows in the focused tile only, and is never saved into the layout (T-87).
  const cursorSessionId = useOrchestrationSessionStore(state => state.cursorSessionId);
  const layout = useSessionWorkspaceLayoutStore(state => state.layout);
  const applyLayout = useSessionWorkspaceLayoutStore(state => state.apply);
  const hydrateLayout = useSessionWorkspaceLayoutStore(state => state.hydrate);
  const reconcileLayout = useSessionWorkspaceLayoutStore(state => state.reconcile);
  const remoteHostId = useConfigStore(state => (
    state.config ? getActiveRemoteHostId(state.config.remoteDaemon) : undefined
  ));
  const draggedSessionId = useDraggedSessionId();

  const activeSessionIds = useMemo(
    () => sessions.flatMap(session => isArchivedOrchestrationSession(session) ? [] : [session.id]),
    [sessions],
  );

  const currentLayout = useCallback(() => useSessionWorkspaceLayoutStore.getState().layout, []);

  const selectSession = useCallback((sessionId: string) => {
    if (sessionId === useOrchestrationSessionStore.getState().selectedSessionId) return;
    void select({ sessionId }).catch(() => undefined);
  }, [select]);
  /** A select the layout makes on its own; it never replaces the Session a machine switch landed on. */
  const selectAutomatically = useCallback((sessionId: string) => {
    // A create or click can land before React cleans up the previous layout read.
    const current = useOrchestrationSessionStore.getState();
    if (current.hostRevision !== hostRevision || current.selectionRevision !== selectionRevision) return;
    if (sessionId === current.selectedSessionId) return;
    void select({ sessionId }, { automatic: true }).catch(() => undefined);
  }, [hostRevision, select, selectionRevision]);

  useReadWhileShown(sessions.find(session => session.id === selectedSessionId));

  // Something always has to be selected for the layout to have a starting tile;
  // what the layout already shows beats an arbitrary first Session.
  useEffect(() => {
    if (selectedSessionId || activeSessionIds.length === 0) return;
    const current = currentLayout();
    const focused = current ? focusedSessionId(current) : undefined;
    selectAutomatically(focused && activeSessionIds.includes(focused) ? focused : activeSessionIds[0]);
  }, [activeSessionIds, currentLayout, selectAutomatically, selectedSessionId]);

  // Read the host's remembered layout once its Sessions are known, then let the
  // selection adopt what it restored. The store hydrates once per host and only
  // that call resolves with a layout, so this runs exactly once per host —
  // never as a standing rule that could argue with the effect below.
  //
  // Deliberately not gated on the host being known: the store answers an unknown
  // host with a usable single-Session layout and stays unhydrated, so a slow or
  // failed config read cannot leave this view waiting forever. `remoteHostId` is
  // still a dependency, so learning the host re-runs the real hydrate.
  useEffect(() => {
    if (activeSessionIds.length === 0) return;
    let cancelled = false;
    void hydrateLayout(activeSessionIds, selectedSessionId, selectionRevision > 0).then(hydrated => {
      if (!hydrated || cancelled) return;
      const focused = focusedSessionId(hydrated);
      if (activeSessionIds.includes(focused)) selectAutomatically(focused);
    });
    return () => { cancelled = true; };
  }, [activeSessionIds, hydrateLayout, remoteHostId, selectAutomatically, selectedSessionId, selectionRevision]);

  // Archiving or deleting a Session retires its tile.
  useEffect(() => {
    reconcileLayout(activeSessionIds, selectedSessionId);
  }, [activeSessionIds, reconcileLayout, selectedSessionId]);

  // Selection moving is what drives the layout; the layout pushes back only
  // from a real gesture, through `commitLayout`. Edge-triggering on the
  // selection matters: a gesture's own `select` has not landed yet on the
  // render right after it, and reading the outgoing selection as an
  // instruction here would bounce focus straight back.
  const lastSelection = useRef(selectedSessionId);
  useEffect(() => {
    const previous = lastSelection.current;
    lastSelection.current = selectedSessionId;
    if (!layout || !selectedSessionId || previous === selectedSessionId) return;
    const next = showSessionInLayout(layout, selectedSessionId);
    if (next !== layout) applyLayout(next);
  }, [applyLayout, layout, selectedSessionId]);

  /** Apply a gesture's layout and let the Session selection follow its focus. */
  const commitLayout = useCallback((next: SessionWorkspaceLayout) => {
    applyLayout(next);
    selectSession(focusedSessionId(next));
  }, [applyLayout, selectSession]);

  const focusTile = useCallback((tileId: string) => {
    const current = currentLayout();
    if (!current) return;
    const next = focusSessionTile(current, tileId);
    if (next !== current) commitLayout(next);
  }, [commitLayout, currentLayout]);

  const dropSession = useCallback((tileId: string, sessionId: string, zone: DropZone) => {
    const current = currentLayout();
    if (!current) return;
    // Only a Session this host still has can be tiled.
    if (!activeSessionIds.includes(sessionId)) return;
    const next = dropSessionOnTile(current, tileId, sessionId, zone);
    if (next !== current) commitLayout(next);
  }, [activeSessionIds, commitLayout, currentLayout]);

  const closeTile = useCallback((tileId: string) => {
    const current = currentLayout();
    if (!current) return;
    const next = closeSessionTile(current, tileId);
    if (next !== current) commitLayout(next);
  }, [commitLayout, currentLayout]);

  const resizeTiles = useCallback((splitNodeId: string, sizes: number[]) => {
    const current = currentLayout();
    if (!current) return;
    applyLayout(resizeSessionSplit(current, splitNodeId, sizes));
  }, [applyLayout, currentLayout]);

  const focusDirection = useCallback((dir: LayoutDirection) => {
    const current = currentLayout();
    if (!current) return;
    const target = findSessionTileInDirection(current, dir);
    if (target) focusTile(target);
  }, [currentLayout, focusTile]);

  // Palette-only commands: tiling is a pointer gesture, and binding keys here
  // would collide with the in-Pane split shortcuts of the same shape.
  const isTiled = layout?.root.type === 'split';
  useHotkey({
    id: 'focus-session-tile-left',
    label: 'Focus Session Left',
    category: 'view',
    enabled: () => isTiled,
    action: () => focusDirection('left'),
    showInPalette: true,
  });
  useHotkey({
    id: 'focus-session-tile-right',
    label: 'Focus Session Right',
    category: 'view',
    enabled: () => isTiled,
    action: () => focusDirection('right'),
    showInPalette: true,
  });
  useHotkey({
    id: 'focus-session-tile-up',
    label: 'Focus Session Up',
    category: 'view',
    enabled: () => isTiled,
    action: () => focusDirection('up'),
    showInPalette: true,
  });
  useHotkey({
    id: 'focus-session-tile-down',
    label: 'Focus Session Down',
    category: 'view',
    enabled: () => isTiled,
    action: () => focusDirection('down'),
    showInPalette: true,
  });
  useHotkey({
    id: 'close-session-tile',
    label: 'Stop tiling this Session',
    category: 'view',
    enabled: () => isTiled,
    action: () => {
      const current = currentLayout();
      if (current) closeTile(focusedSessionTile(current).id);
    },
    showInPalette: true,
  });

  const toggleTileMaximize = useCallback((tileId: string) => {
    const current = currentLayout();
    if (!current) return;
    const next = toggleMaximizedTile(current, tileId);
    if (next !== current) commitLayout(next);
  }, [commitLayout, currentLayout]);

  const renderTile = useCallback((tile: SessionTileNode, context: SessionTileContext) => (
    <SessionTile
      tile={tile}
      isFocused={context.isFocused}
      tiled={context.tiled}
      maximized={context.maximized}
      hidden={context.hidden}
      onToggleMaximize={context.tiled ? toggleTileMaximize : undefined}
      draggedSessionId={draggedSessionId}
      onFocus={focusTile}
      onDropSession={dropSession}
      onClose={context.tiled ? closeTile : undefined}
    />
  ), [closeTile, dropSession, draggedSessionId, focusTile, toggleTileMaximize]);

  if (!layout) {
    return <OpeningSessionSkeleton />;
  }

  // The displayed tree follows intent in this commit. The passive effect above
  // only remembers it; it must never expose the outgoing focused workspace.
  // The cursor shows its Session in the focused tile only. One already on screen in another
  // tile is left where it is: the settled focus (and a maximized tile) stays until it settles.
  const settledLayout = selectedSessionId ? showSessionInLayout(layout, selectedSessionId) : layout;
  const displayedLayout = cursorSessionId && !findTileForSession(settledLayout.root, cursorSessionId)
    ? showSessionInLayout(settledLayout, cursorSessionId)
    : settledLayout;
  return (
    <div data-testid="session-tile-layout" className="relative flex min-h-0 flex-1 overflow-hidden bg-bg-primary">
      <SessionTileLayout
        layout={displayedLayout}
        focusedTileId={focusedSessionTile(displayedLayout).id}
        renderTile={renderTile}
        onSizesChange={resizeTiles}
      />
    </div>
  );
}

interface SessionTileProps {
  tile: SessionTileNode;
  isFocused: boolean;
  tiled: boolean;
  /** This tile is maximized over the others (P4). */
  maximized?: boolean;
  /** Another tile is maximized over this one. */
  hidden?: boolean;
  /** Maximize this tile over the others, or restore; absent while it is the only tile. */
  onToggleMaximize?: (tileId: string) => void;
  draggedSessionId: string | null;
  onFocus: (tileId: string) => void;
  onDropSession: (tileId: string, sessionId: string, zone: DropZone) => void;
  /** Absent while the window shows a single Session: the last tile never closes. */
  onClose?: (tileId: string) => void;
  inline?: boolean;
}

const ignoreTileEvent = () => undefined;
/** A Session shown live (not from the cursor's cache), as it always was. */
const NOT_PEEKING: SessionShow = { peeking: false, startsAgents: true };
/** The same, landed on by a rest on another machine: a paused chat stays paused (T-132). */
const QUIET_SHOW: SessionShow = { peeking: false, startsAgents: false };

/**
 * Reads a Session the person has settled on (the workspace's selected Session, or one beside its
 * approval): it counts as opened when it shows and each time the window comes back to it (a phone's
 * Recent lists Sessions by when they were opened), and a reply that lands while the window has focus
 * is read at once only while the person can see it: the window has native focus and the Session's
 * agent tab is in front (not the Overview, To-dos or another tab), so the sidebar never bolds the
 * Session on screen and never clears a reply nobody saw (review #1764 F-1). A hover preview never calls it.
 */
function useReadWhileShown(session: OrchestrationSessionSummary | undefined): void {
  const chatPaneId = session?.internalSessionId;
  // Each new unread reply, even one that lands before the last view has cleared the one before.
  const unreadReply = session && sessionIsUnread(session) ? session.readState?.replied : undefined;
  const agentPanelIds = useMemo(() => (session ? Object.values(session.panelIds) : []), [session]);
  const replyShown = usePanelStore(state => (chatPaneId ? sessionAgentTabShown(state.layouts[chatPaneId], agentPanelIds) : false));
  const windowFocused = useNativeWindowFocus();
  useEffect(() => {
    if (!chatPaneId) return;
    const markOpened = () => { void API.sessions.markViewed(chatPaneId).catch(() => undefined); };
    markOpened();
    return window.electronAPI?.events?.onWindowFocusChanged?.(focused => { if (focused) markOpened(); });
  }, [chatPaneId]);
  useEffect(() => {
    if (!chatPaneId || unreadReply === undefined || !replyShown || !windowFocused) return;
    void API.sessions.markViewed(chatPaneId).catch(() => undefined);
  }, [chatPaneId, unreadReply, replyShown, windowFocused]);
}

/**
 * Whether the BrowserWindow itself has focus, from the main process: document.hasFocus() can stay
 * true for a blurred Electron window. Outside Electron it falls back to the document's focus events.
 */
function useNativeWindowFocus(): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const electronWindow = window.electronAPI?.window;
    const onFocusChanged = window.electronAPI?.events?.onWindowFocusChanged;
    if (electronWindow?.isFocused && onFocusChanged) {
      let live = true;
      electronWindow.isFocused().then(value => { if (live) setFocused(value); }).catch(() => undefined);
      const unsubscribe = onFocusChanged(value => setFocused(value));
      return () => { live = false; unsubscribe?.(); };
    }
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('focus', onFocus); window.removeEventListener('blur', onBlur); };
  }, []);
  return focused;
}

/**
 * One Session shown live beside something else (Approvals' right side): the same workspace as
 * its tile, with its orchestrator tab, chat or terminal, and its tab controls kept inside it.
 */
export function SessionBeside({ sessionId }: { sessionId: string }) {
  const tile = useMemo((): SessionTileNode => ({ type: 'session', id: `beside-${sessionId}`, sessionId }), [sessionId]);
  // Shown here because the person settled on its approval: reading it here reads it.
  useReadWhileShown(useOrchestrationSessionStore(state => state.sessions.find(session => session.id === sessionId)));
  return <SessionTile tile={tile} isFocused tiled={false} inline draggedSessionId={null} onFocus={ignoreTileEvent} onDropSession={ignoreTileEvent} />;
}

/**
 * One Session filling its region of the window: its own live terminal, its own
 * tab splits, its own navigation. Tiles stay mounted whether focused or not.
 */
function SessionTile({
  tile,
  isFocused,
  tiled,
  draggedSessionId,
  onFocus,
  onDropSession,
  onClose,
  inline,
  maximized = false,
  hidden = false,
  onToggleMaximize,
}: SessionTileProps) {
  const sessionId = tile.sessionId;
  const hostId = useConfigStore(state => state.config ? getActiveRemoteHostId(state.config.remoteDaemon) : undefined);
  // Arrow keys open chat Sessions (T-87): the tile paints from the Session view cache.
  const cached = useCursorFollowEnabled() && !inline;
  // Another machine's Session under the cursor shows, read-only, in the focused tile (T-116 PR 6).
  // Deferred: drawing it never holds the next key press (D-6); a newer press interrupts the draw.
  const remoteTarget = useDeferredValue(useRemoteSessionView(state => state.target));
  const remote = cached && isFocused ? remoteTarget : undefined;
  // A Session a rest landed on (T-132): its chats' reads start no paused agent.
  const quiet = useOrchestrationSessionStore(state => state.quietSessionId === sessionId);
  const visit = useOrchestrationSessionStore(state => state.selectionVisits[sessionId] ?? 0);
  const [view, setView] = useState<OrchestrationSessionView<Session> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadingSessionId, setLoadingSessionId] = useState(sessionId);
  const [loadingHostId, setLoadingHostId] = useState(hostId);
  const [loadingVisit, setLoadingVisit] = useState(visit);
  const selectionError = useOrchestrationSessionStore(state => state.selectedSessionId === sessionId ? state.selectionError : null);
  const [dropZone, setDropZone] = useState<DropZone | null>(null);
  const requestGeneration = useRef(0);
  const agentReloadKey = useRef<string | null>(null);
  const record = useOrchestrationSessionStore(state => state.sessions.find(session => session.id === sessionId));

  const load = useCallback(async () => {
    const generation = ++requestGeneration.current;
    setLoadingSessionId(sessionId);
    setLoadingHostId(hostId);
    setLoadingVisit(visit);
    setIsLoading(true);
    setError(null);
    try {
      switchMark('session:get:start', { sessionId });
      // Landed on by a 1 s rest on another machine (T-132): opened as a rest settles, so its chat's
      // agent starts unless it is paused, which waits for typing, Enter or a click (#1777).
      const quiet = useOrchestrationSessionStore.getState().quietSessionId === sessionId;
      const response = quiet
        ? await API.orchestrationSessions.open({ sessionId }, { resume: false }).then(opened => ({ ...opened, data: opened.data?.view ?? undefined }))
        : await API.orchestrationSessions.get({ sessionId });
      switchMark('session:get:end', { sessionId });
      if (generation !== requestGeneration.current) return;
      const responseFailure = responseError(response, 'Failed to open Session');
      if (responseFailure || !response.data) throw responseFailure ?? new Error('Failed to open Session');
      setView(response.data);
    } catch (cause) {
      if (generation !== requestGeneration.current) return;
      setError(cause instanceof Error ? cause.message : 'Failed to open Session');
      setView(null);
    } finally {
      if (generation === requestGeneration.current) setIsLoading(false);
    }
  }, [sessionId, hostId, visit]);

  useEffect(() => {
    if (cached) return undefined;
    void load();
    return () => { requestGeneration.current += 1; };
  }, [cached, load]);

  // The view carries a snapshot of the record; a changed agent, or an agent tab
  // that moved (Switch to chat), needs a fresh panel, while any other edit only
  // needs the newer record folded in.
  useEffect(() => {
    if (cached || !view || !record || view.session.id !== record.id) return;
    if (view.agent !== record.agent || view.panel.id !== record.panelIds[record.agent]) {
      const reloadKey = `${record.id}:${record.agent}:${record.panelIds[record.agent]}`;
      if (agentReloadKey.current === reloadKey) return;
      agentReloadKey.current = reloadKey;
      void load().finally(() => {
        if (agentReloadKey.current === reloadKey) agentReloadKey.current = null;
      });
      return;
    }
    agentReloadKey.current = null;
    if (view.session.revision === record.revision) return;
    // The list sends summaries (T-127): keep the view's profile and activity log while folding the rest in.
    setView(current => current ? { ...current, session: withNewerSummary(current.session, record) } : current);
  }, [cached, load, record, view]);

  const handleOverviewUpdate = useCallback(async (input: OrchestrationSessionUpdateInput): Promise<OrchestrationSessionRecord> => {
    if (!view) throw new Error('This Session is not open');
    const next = await useOrchestrationSessionStore.getState().update(
      { sessionId },
      // A form filled from an older record sends that record's revision (settingsSave).
      { ...input, expectedRevision: input.expectedRevision ?? view.session.revision },
    );
    setView(current => current ? { ...current, session: next } : current);
    return next;
  }, [sessionId, view]);

  const handleDragStart = useCallback((event: React.DragEvent) => {
    startSessionDrag(event.dataTransfer, sessionId);
  }, [sessionId]);

  const handleDrop = useCallback((zone: DropZone, event: React.DragEvent) => {
    setDropZone(null);
    // The payload is authoritative; the tracked id covers a drag whose
    // dragstart this window never saw.
    const dragged = readDraggedSessionId(event.dataTransfer) ?? draggedSessionId;
    if (dragged) onDropSession(tile.id, dragged, zone);
  }, [draggedSessionId, onDropSession, tile.id]);

  const handleDropZoneChange = useCallback((zone: DropZone | null) => setDropZone(zone), []);

  // Focusing a tile selects its Session, which starts a fresh visit and reloads the tile. Its
  // close button must not focus it first: the reload swaps the header out between mousedown
  // and mouseup, so the click never lands and closing an unfocused tile took two clicks.
  const focusThisTile = useCallback((event: React.SyntheticEvent) => {
    if (event.target instanceof Element && event.target.closest('[data-tile-close]')) return;
    onFocus(tile.id);
  }, [onFocus, tile.id]);

  const chrome: SessionTileChrome = useMemo(() => ({
    tiled,
    inline,
    isFocused,
    maximized,
    hidden,
    onToggleMaximize: onToggleMaximize ? () => onToggleMaximize(tile.id) : undefined,
    onDragStart: handleDragStart,
    onClose: onClose ? () => onClose(tile.id) : undefined,
  }), [handleDragStart, hidden, inline, isFocused, maximized, onClose, onToggleMaximize, tile.id, tiled]);

  // A tile already showing the dragged Session has nothing to offer it.
  const isDragSource = draggedSessionId === sessionId;

  return (
    <div
      className={cn(
        // h-full/w-full fills an Allotment pane; flex-1 fills the plain flex
        // row a single tile sits in. A tile is never content-sized.
        'relative flex h-full w-full flex-1 min-w-0 min-h-0 flex-col overflow-hidden bg-bg-primary',
      )}
      data-session-tile={sessionId}
      // A Session shown beside something else (SessionBeside) is not a tile of the layout.
      data-session-inline={inline || undefined}
      data-session-focused={isFocused}
      onMouseDownCapture={focusThisTile}
      onFocusCapture={focusThisTile}
    >
      {remote ? (
        <RemoteSessionTileBody target={remote} />
      ) : cached ? (
        <CachedSessionTileBody sessionId={sessionId} record={record} hostId={hostId} chrome={chrome} />
      ) : view && view.session.id === sessionId && loadingSessionId === sessionId && loadingHostId === hostId && loadingVisit === visit && !isLoading && !selectionError && !error ? (
        <SessionShowContext.Provider value={quiet ? QUIET_SHOW : NOT_PEEKING}>
          <NamedSessionWorkspace
            // Changing which Session a tile shows starts that Session's workspace
            // fresh, exactly as switching Sessions always has: its inspector, its
            // terminal dock and its tab state belong to the Session, not the tile.
            key={view.session.id}
            view={view}
            error={error}
            chrome={chrome}
            onOverviewUpdate={handleOverviewUpdate}
            onRetry={() => void load()}
          />
        </SessionShowContext.Provider>
      ) : (
        <SessionTileFallback
          record={record}
          error={loadingSessionId === sessionId && loadingHostId === hostId && loadingVisit === visit ? selectionError ?? error : null}
          isLoading={!selectionError && (loadingSessionId !== sessionId || loadingHostId !== hostId || loadingVisit !== visit || isLoading)}
          chrome={chrome}
          onRetry={() => {
            if (selectionError) void useOrchestrationSessionStore.getState().select({ sessionId }).catch(() => undefined);
            void load();
          }}
        />
      )}

      {/* A drag shield: xterm and webviews swallow drag events otherwise. */}
      {draggedSessionId && <div className="absolute inset-0 z-30" style={{ background: 'transparent' }} />}
      {draggedSessionId && (
        <div className="absolute inset-0 z-40" data-pane-session-drop-target="true">
          <DropOverlay
            activeZone={dropZone}
            onZoneChange={handleDropZoneChange}
            onDrop={handleDrop}
            disabledZones={isDragSource ? NO_DROP_ZONES : undefined}
          />
        </div>
      )}
    </div>
  );
}

/**
 * A tile's Session painted from the Session view cache (T-87, with arrow keys opening
 * Sessions). A Session held is shown at once; one not held is read with one `peek` while
 * the sidebar cursor shows it (nothing saved, no agent started) or one `open` once
 * settled. Until it arrives the tile keeps what it showed, dimmed, under the new name:
 * no skeleton, so moving the cursor never flashes bones.
 */
function CachedSessionTileBody({ sessionId, record, hostId, chrome }: {
  sessionId: string;
  record?: OrchestrationSessionSummary;
  hostId: string | null | undefined;
  chrome: SessionTileChrome;
}) {
  const cursorSessionId = useOrchestrationSessionStore(state => state.cursorSessionId);
  const quietSessionId = useOrchestrationSessionStore(state => state.quietSessionId);
  const peeking = cursorSessionId === sessionId;
  const selectionError = useOrchestrationSessionStore(state => state.selectedSessionId === sessionId ? state.selectionError : null);
  const entry = useSessionViewCache(state => state.entries[sessionId]);
  const [failure, setFailure] = useState<{ sessionId: string; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  // What the tile showed last, kept on screen (dimmed) while the next Session is read.
  const [shown, setShown] = useState<SessionViewEntry | undefined>(entry);
  if (entry && entry !== shown) setShown(entry);

  const internalSessionId = record?.internalSessionId;
  // The agent changed, or its tab moved (Switch to chat): what the cache holds is another tab.
  const stale = !!entry && !!record && (entry.view.agent !== record.agent || entry.view.panel.id !== record.panelIds[record.agent]);
  const opened = entry?.opened === true;
  const held = entry !== undefined;
  useEffect(() => {
    if (!internalSessionId) return undefined;
    let cancelled = false;
    const target = { sessionId, internalSessionId, hostId };
    const fail = (cause: unknown) => {
      if (!cancelled) setFailure({ sessionId, message: cause instanceof Error ? cause.message : 'Failed to open Session' });
    };
    setFailure(current => (current?.sessionId === sessionId ? current : null));
    if (peeking) {
      if (!held) void peekSessionView(target).catch(fail);
    } else if ((!opened || stale) && !isOpening(sessionId)) {
      void openSessionView(target, tileOpenOptions(sessionId, quietSessionId)).catch(fail);
    }
    return () => { cancelled = true; };
  }, [sessionId, internalSessionId, hostId, peeking, held, opened, stale, retry, quietSessionId]);

  const display = entry ?? shown;
  const view = useMemo(() => {
    if (!display) return undefined;
    // A newer record (a rename, a pin) folds into the held view without a read.
    const current = record?.id === display.view.session.id ? record : undefined;
    return current && current.revision > display.view.session.revision ? { ...display.view, session: withNewerSummary(display.view.session, current) } : display.view;
  }, [display, record]);

  // The cursor's Session, and the one kept dimmed behind it while the next is read, are only
  // being looked at: nothing is saved for them, and no agent starts.
  const showsAnother = !!display && display.view.session.id !== sessionId;
  const show = useMemo(() => {
    const shownId = display?.view.session.id;
    const lookedAt = showsAnother || shownId === cursorSessionId;
    return { peeking: lookedAt, startsAgents: !lookedAt && shownId !== quietSessionId, entry: display };
  }, [cursorSessionId, display, quietSessionId, showsAnother]);

  const onOverviewUpdate = useCallback(async (input: OrchestrationSessionUpdateInput): Promise<OrchestrationSessionRecord> => {
    const base = cachedSessionView(sessionId)?.view;
    if (!base) throw new Error('This Session is not open');
    const next = await useOrchestrationSessionStore.getState().update({ sessionId }, { ...input, expectedRevision: Math.max(base.session.revision, record?.revision ?? 0) });
    updateCachedSession(sessionId, { view: { ...base, session: next } });
    return next;
  }, [record?.revision, sessionId]);

  const retryOpen = useCallback(() => {
    setFailure(null);
    if (selectionError) void useOrchestrationSessionStore.getState().select({ sessionId }).catch(() => undefined);
    setRetry(value => value + 1);
  }, [selectionError, sessionId]);

  const error = selectionError ?? (failure?.sessionId === sessionId ? failure.message : null);
  if (error && !entry) {
    return <SessionTileFallback record={record} error={error} isLoading={false} chrome={chrome} onRetry={retryOpen} />;
  }
  if (!display || !view) {
    // Nothing shown yet (the cursor came from another view): no bones while the cursor only passes over.
    return (
      <QuietSkeletons quiet={peeking}>
        <SessionTileFallback record={record} error={null} isLoading chrome={chrome} onRetry={retryOpen} />
      </QuietSkeletons>
    );
  }
  return (
    <SessionShowContext.Provider value={show}>
      <div
        className={cn('flex h-full min-h-0 flex-col', showsAnother && 'pointer-events-none opacity-50')}
        // The Session shown before, while this one is read: it takes no focus and no clicks.
        inert={showsAnother || undefined}
        data-session-shown-before={showsAnother ? display.view.session.id : undefined}
      >
        {/* No bones anywhere in a Session the cursor only passes over, nor in the one kept dimmed behind it (T-87, G). */}
        <QuietSkeletons quiet={show.peeking}>
          <NamedSessionWorkspace
            key={display.view.session.id}
            view={view}
            error={null}
            chrome={chrome}
            onOverviewUpdate={onOverviewUpdate}
            onRetry={retryOpen}
          />
        </QuietSkeletons>
      </div>
      {showsAnother && (
        <div className="absolute inset-x-0 top-0 z-20 bg-bg-primary" data-testid="session-tile-next-name">
          <SessionTileHeader name={record?.name ?? 'Session'} chrome={chrome} />
        </div>
      )}
    </SessionShowContext.Provider>
  );
}

function SessionTileFallback({ record, error, isLoading, chrome, onRetry }: {
  record?: OrchestrationSessionSummary;
  error: string | null;
  isLoading: boolean;
  chrome: SessionTileChrome;
  onRetry: () => void;
}) {
  const name = record?.name;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <SessionTileHeader name={name ?? 'Session'} chrome={chrome} />
      {isLoading ? (
        <SavedSessionSkeleton record={record} name={name ?? 'Session'} chromeInline={chrome.tiled || Boolean(chrome.inline)} />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-center">
          <div>
            <p role="alert" className="text-sm text-text-secondary">{error ?? 'This Session did not open.'}</p>
            <Button type="button" variant="secondary" size="sm" className="mt-3"
              icon={<RefreshCw className="h-4 w-4" />} onClick={onRetry}>Retry</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The agent tab's title, as the host names it, for a Session not open yet. */
function agentTabTitle(record: OrchestrationSessionSummary | undefined): string {
  return record ? `${record.name} · ${configuredAgent(record.agent).title}` : 'Session';
}

/** A Session's workspace skeleton, in the layout this window last showed it with. */
function SavedSessionSkeleton({ record, name, chromeInline }: { record?: OrchestrationSessionSummary; name: string; chromeInline: boolean }) {
  const internalId = record?.internalSessionId;
  const layout = usePanelStore(state => (internalId ? state.layouts[internalId] : undefined));
  const panels = usePanelStore(state => (internalId ? state.panels[internalId] : undefined));
  return <SessionWorkspaceSkeleton name={name} tabTitle={agentTabTitle(record)} agentPanelId={record?.panelIds[record.agent]}
    chain={internalId} layout={layout} panels={panels} chromeInline={chromeInline} />;
}

/** Before the Sessions list arrives: the selected Session's workspace, if it is known yet. */
function OpeningSessionSkeleton() {
  const record = useOrchestrationSessionStore(state => state.sessions.find(session => session.id === state.selectedSessionId));
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-primary">
      <SavedSessionSkeleton record={record} name={record?.name ?? 'Sessions'} chromeInline={false} />
    </div>
  );
}

interface SessionTileChrome {
  /** False while the window shows a single Session. */
  tiled: boolean;
  /** Shown beside something else (Approvals): its tab controls stay inside it, with no tile header. */
  inline?: boolean;
  isFocused: boolean;
  /** Maximized over the other tiles (P4). */
  maximized?: boolean;
  /** Hidden under a maximized tile: stays live, but its terminals deactivate. */
  hidden?: boolean;
  /** Maximize the tile or restore it; absent while it is the only tile. */
  onToggleMaximize?: () => void;
  onDragStart: (event: React.DragEvent) => void;
  /** Absent for the last tile. */
  onClose?: () => void;
}

/**
 * A tile's title row, and the handle it is dragged by: the same gesture as a
 * tab, one level up.
 */
function SessionTileHeader({ name, chrome, error, actions }: {
  name: string;
  chrome: SessionTileChrome;
  error?: string | null;
  actions?: React.ReactNode;
}) {
  // The window title already names a single Session, including native frames.
  if (!chrome.tiled) {
    return (
      <>
        <h1 className="sr-only">{name}</h1>
        {error && <p role="alert" className="px-4 py-1 text-xs text-status-error">{error}</p>}
      </>
    );
  }

  return (
    <div
      draggable
      onDragStart={chrome.onDragStart}
      data-testid="session-tile-header"
      title={`Drag ${name} beside another Session`}
      className="flex min-h-11 flex-shrink-0 cursor-grab items-center justify-between gap-3 border-b border-border-primary px-4 py-1.5 active:cursor-grabbing"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Terminal className="h-4 w-4 flex-shrink-0 text-text-tertiary" />
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold text-text-primary">{name}</h1>
        </div>
        {error && <span role="alert" className="truncate text-xs text-status-error">{error}</span>}
      </div>
      <div className="flex flex-shrink-0 items-center gap-1">
        {actions}
        {chrome.onClose && (
          <Tooltip content="Stop tiling this Session" side="bottom">
            <button
              type="button"
              aria-label={`Stop tiling ${name}`}
              data-tile-close
              onClick={chrome.onClose}
              className="inline-flex h-7 w-7 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

function PaneChatAgentBadge({ agent }: { agent: PaneChatAgent }) {
  return (
    <span
      data-testid="pane-chat-agent-badge"
      aria-label={`Session agent: ${PANE_CHAT_AGENT_LABELS[agent]}`}
      className="inline-flex h-7 items-center rounded-md border border-border-secondary bg-surface-secondary px-2.5 text-xs font-medium text-text-secondary"
    >
      {PANE_CHAT_AGENT_LABELS[agent]}
    </span>
  );
}

interface LegacyPaneChatWorkspaceProps {
  state: PaneChatState<Session>;
  error: string | null;
  onRetry: () => void;
}

function LegacyPaneChatWorkspace({ state, error, onRetry }: LegacyPaneChatWorkspaceProps) {
  return (
    <div className="pane-chat-shell flex-1 flex flex-col overflow-hidden bg-bg-primary">
      <div className="flex h-11 flex-shrink-0 items-center justify-between border-b border-border-primary px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Terminal className="h-4 w-4 flex-shrink-0 text-text-tertiary" />
          <h1 className="truncate text-sm font-semibold text-text-primary">{state.session.name || 'Pane Chat'}</h1>
          {error && <span role="alert" className="truncate text-xs text-status-error">{error}</span>}
        </div>
        <PaneChatAgentBadge agent={state.agent} />
      </div>
      <SessionProvider session={state.session}>
        <div className="min-h-0 flex-1 overflow-hidden">
          <PanelContainer panel={state.panel} isActive={true} autoFocus={true} />
        </div>
      </SessionProvider>
      {error && <button type="button" className="sr-only" onClick={onRetry}>Retry Pane Chat</button>}
    </div>
  );
}

interface NamedSessionWorkspaceProps {
  view: OrchestrationSessionView<Session>;
  error: string | null;
  chrome: SessionTileChrome;
  onOverviewUpdate: (input: OrchestrationSessionUpdateInput) => Promise<OrchestrationSessionRecord>;
  onRetry: () => void;
}

function NamedSessionWorkspace({ view, error, chrome, onOverviewUpdate, onRetry }: NamedSessionWorkspaceProps) {
  const [showSettings, setShowSettings] = useState(false);
  const [statusAnnouncement, setStatusAnnouncement] = useState('');
  const showsTrustPrompt = usePanelStore(state => state.agentStatus[view.panel.id] === 'blocked'
    && state.agentStatusReason[view.panel.id] === 'workspace_trust_prompt');
  const { overview, error: overviewError, refresh: refreshOverview } = useSessionOverview(view.session.id);
  useEffect(() => registerRemoteWorkspaceRestore(() => refreshOverview(true)), [refreshOverview]);

  const saveOverview = useCallback(async (input: OrchestrationSessionUpdateInput) => {
    const record = await onOverviewUpdate(input);
    setStatusAnnouncement(`${record.name} overview saved`);
    return record;
  }, [onOverviewUpdate]);

  const approvalOpen = useApprovalColumnStore(state => state.open[`session:${view.session.id}`] !== undefined);
  const todosWaiting = useSessionTodosWaiting(view.session.id);
  // A new approval opens beside the chat on its own; shown inside another approval's column, it doesn't (D-114).
  useEffect(() => (chrome.inline ? undefined : openNewSessionApprovals(view.session.id, view.panel.id)), [chrome.inline, view.session.id, view.panel.id]);
  const sessionControls = (<>
    {/* Shown inside another approval's column (its origin tab), the Session doesn't open approvals of its own. */}
    {!chrome.inline && <SessionApprovalsButton sessionId={view.session.id} />}
    {chrome.isFocused && <SwitchToChatPaletteEntry key={view.panel.id} panel={view.panel} view="session" />}
    <Tooltip content="Session settings" side="bottom">
      <button type="button" aria-label="Session settings" onClick={() => setShowSettings(true)}
        className="needs-full-access inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded text-text-secondary hover:bg-surface-hover hover:text-text-primary">
        <Settings className="h-4 w-4" aria-hidden="true" />
      </button>
    </Tooltip>
  </>);

  return (
    <div data-session-content-id={view.session.id} className="pane-chat-shell flex-1 flex min-h-0 flex-col overflow-hidden bg-bg-primary">
      <LiveRegion>{statusAnnouncement}</LiveRegion>
      <SessionTileHeader name={view.session.name} chrome={chrome} error={error} />
      <TodoBreadcrumb session={view.session} />
      {showSettings && <SessionSettingsDialog record={newestFullRecord(view.session, overview?.session)} onClose={() => setShowSettings(false)} onSave={saveOverview} />}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <SessionProvider session={view.internalSession}>
          <SessionWorkspacePanels agentPanel={view.panel} agentPanelIds={Object.values(view.session.panelIds)}
            toolbarActions={sessionControls}
            stageNotice={showsTrustPrompt && <FolderTrustNotice />}
            approval={chrome.inline ? undefined : {
              open: approvalOpen,
              onClose: () => useApprovalColumnStore.getState().close(`session:${view.session.id}`),
              render: (closeLabel, onClose, focused) => (
                <SessionApprovalColumn sessionId={view.session.id} sessionName={view.session.name} inChat={view.panel.id} closeLabel={closeLabel} onClose={onClose} focused={focused} />
              ),
            }}
            chromeInline={chrome.tiled || chrome.inline}
            focusWithin={chrome.isFocused}
            hidden={chrome.hidden}
            tileMaximized={chrome.maximized}
            onToggleTileMaximize={chrome.onToggleMaximize}
            overviewContent={showStage => <SessionOverviewPanel
            record={view.session}
            folderSessionId={view.panel.sessionId}
            overview={overview}
            error={overviewError}
            onRefresh={refreshOverview}
            onUpdate={async input => {
              const record = await saveOverview(input);
              await refreshOverview();
              return record;
            }}
            onRetry={onRetry}
            onOpenApproval={id => { openSessionApproval(view.session.id, id); showStage(); }}
          />}
            todosContent={<SessionTodosTab sessionId={view.session.id} inChat={view.panel.id} />}
            todosWaiting={todosWaiting}
            sidebarTodosContent={showTodosTab => <SessionTodosSidebar sessionId={view.session.id} onOpen={number => { showSessionTodo(view.session.id, number); showTodosTab(); }} />}
            changesContent={<SessionChangesPanel overview={overview} error={overviewError} onRetry={onRetry} />} />
        </SessionProvider>
      </div>
    </div>
  );
}

/**
 * A to-do's Session names its to-do at the left of its header (round 8, T-4): `← T-12 · Invoice PDFs`,
 * one click back to that to-do's page, the one you opened the Session from when you did. No key is
 * bound for it here: Esc belongs to the agent's terminal.
 */
function TodoBreadcrumb({ session }: { session: OrchestrationSessionRecord }) {
  // The shown computer's to-dos, once read from it (a list from the computer shown before a switch is not).
  const shownHost = useShownHostId();
  const rows = useTodosStore(state => shownSnapshot(state, shownHost)?.rows);
  const origin = useNavigationStore(state => state.todoSessionOrigin);
  const link = useMemo(() => todoForSession(session, rows, shownHost, origin), [session, rows, shownHost, origin]);
  const enabled = useTodosEnabled();
  if (!link || !enabled) return null;
  const words = link.title ? `${link.ref} · ${link.title}` : link.ref;
  const action = link.cameFrom ? `Back to ${words}` : `Open ${words}`;
  return (
    <div className="flex h-8 flex-shrink-0 items-center border-b border-border-primary bg-bg-chrome px-2" data-testid="session-todo-crumb-bar">
      <button type="button" onClick={() => openTodo(link.number)} aria-label={action} title={action}
        className="inline-flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-md px-1.5 text-[12.5px] text-text-secondary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-border-focus"
        data-testid="session-todo-crumb" data-todo={link.number} data-came-from={link.cameFrom}>
        <ArrowLeft className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
        {link.status && <TodoStatusIcon status={link.status} />}
        <span className="flex-shrink-0 font-semibold text-text-primary">{link.ref}</span>
        {link.title && <span className="min-w-0 truncate">· {link.title}</span>}
      </button>
    </div>
  );
}

const FOLDER_TRUST_NOTICE = 'The agent is asking whether to trust this folder. It is Pane\'s own folder for this Session\'s notes, with no project code, so it is safe to trust.';

/** Overlays the top terminal row, which holds only the blank line and rule above the trust prompt, so the terminal keeps its size. */
function FolderTrustNotice() {
  return (
    <div role="status" title={FOLDER_TRUST_NOTICE}
      className="pointer-events-none absolute inset-x-0 top-0 z-20 flex h-7 items-center gap-2 border-b border-interactive/30 bg-surface-secondary px-3 text-xs text-text-primary">
      <Info className="h-3.5 w-3.5 flex-shrink-0 text-status-info" aria-hidden="true" />
      <span className="min-w-0 truncate">{FOLDER_TRUST_NOTICE}</span>
    </div>
  );
}

function SessionSettingsDialog({ record, onClose, onSave }: {
  record: OrchestrationSessionRecord;
  onClose: () => void;
  onSave: (input: OrchestrationSessionUpdateInput) => Promise<OrchestrationSessionRecord>;
}) {
  const config = useConfigStore(state => state.config);
  const fetchConfig = useConfigStore(state => state.fetchConfig);
  // Made once when the dialog opens: a save is checked against the record the form was filled from (review F-3).
  const [form, setForm] = useState(() => new SessionSettingsForm(record));
  const [command, setCommand] = useState(form.values.launchCommand);
  const [customResume, setCustomResume] = useState<CustomCommandResume | null>(form.values.customResume);
  const [profile, setProfile] = useState(form.values.profile);
  const [instructionMode, setInstructionMode] = useState(form.values.instructionMode);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!config) void fetchConfig().catch(() => undefined);
  }, [config, fetchConfig]);

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(form.saveInput({ launchCommand: command, profile, instructionMode, customResume }));
      onClose();
    } catch (cause) {
      // Save stays disabled while the current settings load.
      const next = await form.afterFailure(cause instanceof Error ? cause.message : 'Failed to save Session settings', async () => {
        const response = await API.orchestrationSessions.get({ sessionId: record.id });
        if (!response.success || !response.data) throw new Error(response.error ?? 'The host did not send the Session.');
        return response.data.session;
      });
      if (next.form !== form) {
        setForm(next.form);
        setCommand(next.form.values.launchCommand);
        setCustomResume(next.form.values.customResume);
        setProfile(next.form.values.profile);
        setInstructionMode(next.form.values.instructionMode);
      }
      setSaveError(next.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} size="md" ariaLabel="Session settings">
      <form onSubmit={save} className="flex min-h-0 flex-col">
        <ModalHeader title="Session settings" />
        <ModalBody className="min-h-0 space-y-4">
          <p className="text-sm text-text-secondary">Saved changes apply the next time this Session terminal starts. Saving keeps the current conversation running.</p>
          {/* Remounted when a refusal refills the form, so its own profile draft starts from the refill. */}
          <SessionLaunchFields key={form.revision} resume={customResume} onResumeChange={setCustomResume} command={command} profile={profile} customCommands={config?.customCommands} onCommandChange={setCommand} instructionMode={instructionMode}
            onProfileChange={values => { setProfile(values.profile); setInstructionMode(values.instructionMode); }} />
          {saveError && <p role="alert" className="text-sm text-status-error">{saveError}</p>}
        </ModalBody>
        <ModalFooter className="shrink-0">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={saving} loadingText="Saving…">Save for next launch</Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

