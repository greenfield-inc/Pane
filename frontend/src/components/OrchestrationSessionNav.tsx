import { isReadOnlyHost, useReadOnlyHost } from '../stores/readOnlyHostStore';
import { CreateOrchestrationSessionDialog, type SessionCreateRequest } from './CreateOrchestrationSessionDialog';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { isProfilesEnabled, useConfigStore } from '../stores/configStore';
import { Archive, ArrowRightLeft, ChevronDown, ChevronRight, LayoutDashboard, MoreHorizontal, Pause, Pin, PinOff, Play, Plus, Pencil, RefreshCw, Terminal } from 'lucide-react';
import { SessionApprovalsCount } from './approvals/ApprovalsCount';
import { SessionApprovalsCountButton } from './approvals/SessionApprovals';
import { openApprovalsFromCount } from './approvals/useSessionApprovals';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { useLoopsStore } from '../stores/loopsStore';
import { useSessionMachineScope, useTodoSessionIds } from '../stores/todosStore';
import { visibleOrchestrationSessions } from './orchestrationSessionVisibility';
import { sessionWaitingCount, useNotifyStore } from '../stores/notifyStore';
import { LoopLabel, LoopMark } from './loops/LoopMark';
import {
  useOrchestrationSessionStore,
  type OrchestrationSessionAvailability,
} from '../stores/orchestrationSessionStore';
import type { OrchestrationSessionProfileSwitchRequest, OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { isConfiguredAgent } from '../../../shared/agents';
import type { OrchestrationSessionArchivedPanes, OrchestrationSessionUpdateInput } from '../../../shared/types/orchestrationSession';
import { LEGACY_ORCHESTRATION_SESSION_ID, nextOrchestrationSessionName } from '../../../shared/types/orchestrationSession';
import { requestOpenNewSession } from '../utils/openNewSession';
import { ProfileAvatar } from './profiles/ProfileAvatar';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { LoadingStatus } from './ui/Skeleton';
import { Tooltip } from './ui/Tooltip';
import { UndoToast } from './ui/UndoToast';
import { PopoverButton, TerminalPopover } from './terminal/TerminalPopover';
import { cn } from '../utils/cn';
import { SessionName } from './SessionName';
import { SessionActivityDot, SessionActivitySummary, SessionWorkingSpinner } from './SessionActivity';
import { readDraggedSessionId, startSessionDrag, useDraggedSessionId } from '../utils/sessionDrag';
import { dropOrder, stepOrder, type SessionDropTarget } from '../utils/sessionReorder';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import { MoveSessionToHostDialog } from './MoveSessionToHostDialog';
import { SessionSwitchMenuItem, SessionSwitchToChatDialog, useSessionSwitchPreview } from './SessionSwitchToChat';
import type { SessionChatSwitchPreview } from '../../../shared/types/chatTab';
import { archiveOrchestrationSession, clearArchivedToast, restoreArchivedPanes, setArchivedToast, setOrchestrationSessionPinned, useArchivedSessionToastStore } from './orchestrationSessionActions';
import { useMoveToHostBlockedReason } from '../hooks/useMoveToHostBlockedReason';
import { PausedGlyph } from './ui/AgentStatusDot';
import { PausedTooltipLines } from './SessionDetailTooltip';
import { resumeIfOpenResumes, runPauseAction } from '../utils/pause';
import { usePanelStore } from '../stores/panelStore';
import { panePausedMark } from '../../../shared/types/panels';
import { moveMarkLabel } from '../utils/sessionMoveView';
import { openBesideChat, useSessionStatusPage } from '../hooks/useSessionStatusPage';
import { ProfileChangedDot, ProfileSwitchConfirm, SessionProfileMenuItems } from './SessionProfileMenu';
import { profileSwitchText, type ProfileSwitchChoice } from '../utils/sessionProfileSwitch';
import { plainProfileRef } from '../../../shared/agentProfiles';
import { cursorFollowEnabled, sessionCursorAttributes, settleOnSession, useRowShowsInstantly, useWindowMachineId } from '../services/sessionCursor';
import { switchMark } from '../../../shared/switchMarks';

interface OrchestrationSessionNavProps {
  compact?: boolean;
  /** Pane IDs that are still present in the normal Pane list. */
  availablePaneIds?: ReadonlySet<string>;
  /** Renders an associated Pane with the existing Pane row experience. */
  renderPane?: (paneId: string, parentSessionId: string, index: number) => ReactNode | null;
  /** Existing pinned Pane rows, rendered alongside pinned orchestration Sessions. */
  pinnedPaneRows?: ReactNode;
  pinnedSectionExpanded?: boolean;
  onPinnedSectionExpandedChange?: (expanded: boolean) => void;
  sessionsSectionExpanded?: boolean;
  onSessionsSectionExpandedChange?: (expanded: boolean) => void;
}

interface SessionContextMenuState {
  sessionId: string;
  sessionName: string;
  isPinned: boolean;
  isPaused: boolean;
  /** A loop's Session is never pinned, so its menu has no Pin. */
  loopOwned: boolean;
  x: number;
  y: number;
  /** The ⋯ button that opened the menu; focus moves into the menu and returns here on Escape. */
  trigger?: HTMLElement;
  /** Where a dialog opened from the menu returns focus: the trigger, or the row right-clicked. */
  returnFocusTo?: HTMLElement;
}

type SessionRowPlacement = 'pinned' | 'sessions';
/** The lists a Session can be reordered in. A drag reorders only the list it started in. */
type SessionOrderList = SessionRowPlacement | 'rail';

interface SessionListDrop extends SessionDropTarget {
  list: SessionOrderList;
}

/** What a failed reorder tells the person: what happened, what changed, why, and the next step. */
function sessionOrderError(cause: unknown): string {
  const reason = ipcErrorMessage(cause, 'The host did not answer.').trim();
  const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`;
  const next = /\bNext:/.test(reason) ? '' : ' Try the move again.';
  return `The Session order was not saved, so the list is back in its previous order. ${sentence}${next}`;
}

function sessionTestId(session: OrchestrationSessionSummary, list: SessionOrderList): string {
  const isLegacy = session.id === LEGACY_ORCHESTRATION_SESSION_ID;
  if (list === 'rail') return isLegacy ? 'compact-pane-chat' : `compact-orchestration-session-${session.id}`;
  if (isLegacy) return list === 'pinned' ? 'orchestration-pinned-pane-chat' : 'orchestration-pane-chat';
  return `${list === 'pinned' ? 'orchestration-pinned-session' : 'orchestration-session'}-${session.id}`;
}

/** A drop in the top half of a Session (its row and Panes together) lands before it, else after. */
function dropEdge(event: { clientY: number; currentTarget: Element }): SessionDropTarget['edge'] {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
}

function statusLabel(session: OrchestrationSessionSummary): string {
  if (session.blockers.length > 0) return 'Blocked';
  if (session.report) return 'Report available';
  return 'No report yet';
}

function availabilityIsVisible(availability: OrchestrationSessionAvailability): boolean {
  return availability === 'ready' || availability === 'loading' || availability === 'error';
}

export function OrchestrationSessionNav({
  compact = false,
  availablePaneIds,
  renderPane,
  pinnedPaneRows = null,
  pinnedSectionExpanded,
  onPinnedSectionExpandedChange,
  sessionsSectionExpanded,
  onSessionsSectionExpandedChange,
}: OrchestrationSessionNavProps) {
  const selectedSessionIdForList = useOrchestrationSessionStore(state => state.selectedSessionId);
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const loopsBySessionTarget = useLoopsStore(state => state.loopsBySessionTarget);
  const notifySnapshot = useNotifyStore(state => state.snapshot);
  const openSessionId = useNavigationStore(state => state.activeView === 'pane-chat') ? selectedSessionIdForList : undefined;
  const todoSessionIds = useTodoSessionIds();
  // Only the cards of the computer this window shows, whose Sessions these are (T-51).
  const machineScope = useSessionMachineScope();
  // A loop's Session lives under Loops and joins the list only while a card from it waits on you, or while
  // it is open. A to-do's own Session lives under To-dos (D-409) and never joins it (T-7).
  const activeSessions = useMemo(
    () => visibleOrchestrationSessions(sessions, {
      todoSessionIds, openSessionId, loopSessionIds: loopsBySessionTarget,
      waitingCount: sessionId => sessionWaitingCount(notifySnapshot, sessionId, machineScope),
    }),
    [sessions, loopsBySessionTarget, todoSessionIds, notifySnapshot, openSessionId, machineScope],
  );
  const pinnedSessions = useMemo(
    () => activeSessions.filter(session => session.isPinned === true && !loopsBySessionTarget.has(session.id)),
    [activeSessions, loopsBySessionTarget],
  );
  const selectedSessionId = useOrchestrationSessionStore(state => state.selectedSessionId);
  const availability = useOrchestrationSessionStore(state => state.availability);
  const error = useOrchestrationSessionStore(state => state.error);
  const selectionError = useOrchestrationSessionStore(state => state.selectionError);
  const sessionError = selectionError ?? error;
  const load = useOrchestrationSessionStore(state => state.load);
  const refresh = useOrchestrationSessionStore(state => state.refresh);
  const select = useOrchestrationSessionStore(state => state.select);
  const create = useOrchestrationSessionStore(state => state.create);
  const update = useOrchestrationSessionStore(state => state.update);
  const reorder = useOrchestrationSessionStore(state => state.reorder);
  const navigateToPaneChat = useNavigationStore(state => state.navigateToPaneChat);
  const activeView = useNavigationStore(state => state.activeView);
  // This sidebar lists the window's own machine; its rows follow the cursor when it is this computer (T-116).
  // This sidebar lists the Sessions of the machine the window shows (D-20).
  const windowMachine = useWindowMachineId();
  const rowsShowInstantly = useRowShowsInstantly(windowMachine);
  const setActiveSession = useSessionStore(state => state.setActiveSession);
  // Profiles on (T-63): avatar rows, and New Session opens Create New. Off: as before.
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));
  const [showCreate, setShowCreate] = useState(false);
  const expandedSessions = useNavigationStore(state => state.expandedSessions);
  const toggleStoredSessionExpanded = useNavigationStore(state => state.toggleSessionExpanded);
  const [localSectionExpanded, setLocalSectionExpanded] = useState(true);
  const [localPinnedSectionExpanded, setLocalPinnedSectionExpanded] = useState(true);
  const [sessionMenu, setSessionMenu] = useState<SessionContextMenuState | null>(null);
  const [movingSessionId, setMovingSessionId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmSwitch, setConfirmSwitch] = useState<{ session: OrchestrationSessionSummary; choice: ProfileSwitchChoice } | null>(null);
  const [switchToast, setSwitchToast] = useState<{ key: number; sessionId: string; message: string; avatar: { ref?: string; agent: string }; undo?: OrchestrationSessionProfileSwitchRequest } | null>(null);
  // Profiles turned off (here or in another window): a waiting confirmation or Undo goes with it (review F-10).
  useEffect(() => {
    if (profiles) return;
    setConfirmSwitch(null);
    setSwitchToast(null);
  }, [profiles]);
  const draggedSessionId = useDraggedSessionId();
  // The list a Session drag started in; the drag reorders only that list. A ref, not state:
  // the window's drop listener ends the in-flight drag (and re-renders) before the row's own
  // drop handler runs, so only the drag's own drop or dragend may clear it.
  const dragOrigin = useRef<{ sessionId: string; list: SessionOrderList } | null>(null);
  const [drop, setDrop] = useState<SessionListDrop | null>(null);
  const [orderAnnouncement, setOrderAnnouncement] = useState('');
  // The row Alt+Up/Down moved, refocused after the list renders in its new order.
  const focusAfterMove = useRef<string | null>(null);
  const hostRevision = useOrchestrationSessionStore(state => state.hostRevision);
  const pendingToast = useArchivedSessionToastStore(state => state.toast);
  const archivedToast = pendingToast?.hostRevision === hostRevision ? pendingToast : null;
  const compactError = actionError ?? sessionError;
  const isPinnedSectionExpanded = pinnedSectionExpanded ?? localPinnedSectionExpanded;
  const setPinnedSectionExpanded = onPinnedSectionExpandedChange ?? setLocalPinnedSectionExpanded;
  const sectionExpanded = sessionsSectionExpanded ?? localSectionExpanded;
  const setSectionExpanded = onSessionsSectionExpandedChange ?? setLocalSectionExpanded;

  const createSession = useCallback(async ({ name: requestedName, ...input }: SessionCreateRequest) => {
    await load();
    const name = requestedName || nextOrchestrationSessionName(useOrchestrationSessionStore.getState().sessions);
    await create({ ...input, name, nameFromFirstMessage: !requestedName });
    setShowCreate(false);
    setActiveSession(null);
    navigateToPaneChat();
  }, [create, load, navigateToPaneChat, setActiveSession]);

  useEffect(() => {
    void load();
  }, [load]);

  // Search's New Session command. Sidebar mounts exactly one nav (rail or tree), so one dialog opens.
  // With Profiles on, the Sidebar's Create New answers it instead.
  useEffect(() => {
    const openCreate = () => { if (!isProfilesEnabled(useConfigStore.getState().config)) setShowCreate(true); };
    window.addEventListener('open-create-orchestration-session', openCreate);
    return () => window.removeEventListener('open-create-orchestration-session', openCreate);
  }, []);

  useEffect(() => {
    const handleSessionsChanged = (event: Event) => {
      // SAFETY: Pane's orchestration event contract supplies this detail shape.
      const detail = event instanceof CustomEvent
        ? event.detail as { kind?: string; selectionChanged?: boolean }
        : undefined;
      // Another client's selection never moves this desktop. Only a resync
      // adopts one, and only when this desktop has none of its own for the host.
      // Reconnection snapshots can still contain the selection preceding a failed
      // click; a new host clears selectionError during invalidation.
      const retainFailedIntent = useOrchestrationSessionStore.getState().selectionError !== null;
      const adoptServerSelection = !retainFailedIntent && detail?.kind === 'runtime-resync';
      void refresh({ adoptServerSelection });
    };
    window.addEventListener('orchestration-sessions-changed', handleSessionsChanged);
    return () => window.removeEventListener('orchestration-sessions-changed', handleSessionsChanged);
  }, [refresh]);

  /** A person clicked this Session row: resume only its chat when Settings asks. */
  const resumeChatOnOpen = useCallback((session: OrchestrationSessionSummary) => {
    const chatPanels = usePanelStore.getState().getSessionPanels(session.internalSessionId);
    // Unloaded chat tabs may be paused; resuming a chat that is running changes nothing.
    const chatPaused = Boolean(session.paused) || chatPanels.length === 0 || panePausedMark(chatPanels) !== undefined;
    resumeIfOpenResumes({ kind: 'pane', id: session.internalSessionId }, chatPaused);
  }, []);

  const openSession = useCallback(async (sessionId: string) => {
    switchMark('open', { sessionId });
    // Navigation belongs to the click, never to the order of remote replies.
    void setActiveSession(null);
    navigateToPaneChat();
    try {
      // With arrow keys opening Sessions (T-87), a click, Enter or Space settles: one open call.
      if (cursorFollowEnabled()) await settleOnSession(sessionId);
      else await select({ sessionId });
    } catch {
      // The store owns selection errors, including retries from the content view.
      // Keeping a second local copy would leave the sidebar error after recovery.
    }
  }, [navigateToPaneChat, select, setActiveSession]);

  /** Opens the Session, then its status page as a browser tab beside the chat. */
  const openStatusPage = useCallback(async (session: OrchestrationSessionSummary, url: string) => {
    setActionError(null);
    try {
      await openSession(session.id);
      await openBesideChat(session.internalSessionId, url);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Could not open the status page');
    }
  }, [openSession]);

  const toggleSessionExpanded = useCallback((sessionId: string) => {
    const expandedSessionIds = toggleStoredSessionExpanded(sessionId);
    void window.electronAPI.uiState.saveExpandedSessions(expandedSessionIds).catch(error => {
      console.error('Failed to save opened Sessions:', error);
    });
  }, [toggleStoredSessionExpanded]);

  const openSessionMenu = useCallback((
    session: OrchestrationSessionSummary,
    x: number,
    y: number,
    trigger?: HTMLElement,
    returnFocusTo = trigger,
  ) => {
    setSessionMenu({
      sessionId: session.id,
      sessionName: session.name || 'Pane Chat',
      isPinned: session.isPinned === true,
      isPaused: Boolean(session.paused),
      loopOwned: useLoopsStore.getState().loopsBySessionTarget.has(session.id),
      x,
      y,
      trigger,
      returnFocusTo,
    });
  }, []);

  const handleSessionContextMenu = useCallback((event: ReactMouseEvent<HTMLElement>, session: OrchestrationSessionSummary) => {
    event.preventDefault();
    event.stopPropagation();
    // Not a trigger: a right-click leaves focus where it was, but a dialog closes back to this row.
    openSessionMenu(session, event.clientX, event.clientY, undefined, event.currentTarget);
  }, [openSessionMenu]);

  const listSessions = useCallback((list: SessionOrderList) => (
    list === 'pinned' ? pinnedSessions : activeSessions
  ), [activeSessions, pinnedSessions]);

  const moveSession = useCallback(async (session: OrchestrationSessionSummary, order: string[]) => {
    setActionError(null);
    setOrderAnnouncement(`Moved ${session.name || 'Pane Chat'} to position ${order.indexOf(session.id) + 1} of ${order.length}`);
    try {
      await reorder(order);
    } catch (cause) {
      setOrderAnnouncement('');
      setActionError(sessionOrderError(cause));
      void refresh();
    }
  }, [refresh, reorder]);

  const handleSessionKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>, session: OrchestrationSessionSummary, list: SessionOrderList) => {
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      if (isReadOnlyHost()) return;
      const order = stepOrder(listSessions(list).map(item => item.id), session.id, event.key === 'ArrowUp' ? -1 : 1);
      if (!order) return;
      focusAfterMove.current = sessionTestId(session, list);
      void moveSession(session, order);
      return;
    }
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    // The row is the trigger: focus moves into the menu for arrow keys and returns here on Escape.
    openSessionMenu(session, bounds.left, bounds.bottom, event.currentTarget);
  }, [listSessions, moveSession, openSessionMenu]);

  // Moving a row in the DOM can drop its focus; put it back on the row that moved.
  useEffect(() => {
    const testId = focusAfterMove.current;
    if (!testId) return;
    focusAfterMove.current = null;
    const row = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    if (row && document.activeElement !== row) row.focus();
  }, [sessions]);

  // A drag that ends anywhere, dropped or cancelled, takes its drop line with it.
  useEffect(() => {
    if (draggedSessionId === null) setDrop(null);
  }, [draggedSessionId]);

  /** Drag handlers for one Session in one list: the row starts the drag, the whole Session takes drops. */
  const sessionDragProps = (session: OrchestrationSessionSummary, list: SessionOrderList) => {
    // Only a drag that started in this list, over a Session other than the dragged one.
    const fromThisList = () => {
      const origin = dragOrigin.current;
      return origin !== null && origin.list === list && origin.sessionId !== session.id ? origin : null;
    };
    return {
      source: {
        draggable: true,
        onDragStart: (event: DragEvent<HTMLElement>) => {
          startSessionDrag(event.dataTransfer, session.id);
          dragOrigin.current = { sessionId: session.id, list };
        },
        onDragEnd: () => {
          dragOrigin.current = null;
          setDrop(null);
        },
      },
      target: {
        onDragOver: (event: DragEvent<HTMLElement>) => {
          if (!fromThisList()) {
            if (drop?.list === list) setDrop(null);
            return;
          }
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          const edge = dropEdge(event);
          if (drop?.list !== list || drop.targetId !== session.id || drop.edge !== edge) setDrop({ list, targetId: session.id, edge });
        },
        onDragLeave: (event: DragEvent<HTMLElement>) => {
          const into = event.relatedTarget;
          if (into instanceof Node && event.currentTarget.contains(into)) return;
          if (drop?.list === list && drop.targetId === session.id) setDrop(null);
        },
        onDrop: (event: DragEvent<HTMLElement>) => {
          const origin = fromThisList();
          if (!origin) return;
          event.preventDefault();
          const movedId = readDraggedSessionId(event.dataTransfer) ?? origin.sessionId;
          const moved = listSessions(list).find(item => item.id === movedId);
          const order = moved && dropOrder(listSessions(list).map(item => item.id), movedId, { targetId: session.id, edge: dropEdge(event) });
          dragOrigin.current = null;
          setDrop(null);
          if (moved && order) void moveSession(moved, order);
        },
      },
      indicator: drop?.list === list && drop.targetId === session.id ? drop.edge : null,
    };
  };

  const orderAnnouncer = (
    <p role="status" aria-live="polite" className="sr-only">{orderAnnouncement}</p>
  );

  const archiveSession = useCallback(async () => {
    if (!sessionMenu) return;
    const { sessionId, sessionName } = sessionMenu;
    setSessionMenu(null);
    setActionError(null);
    try {
      await archiveOrchestrationSession(sessionId, sessionName);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Failed to archive Session');
    }
  }, [sessionMenu]);

  const undoArchive = useCallback(async () => {
    if (!archivedToast) return;
    const { sessionId, wasOpen, hostRevision, panes, pausedLoops } = archivedToast;
    // Every await can outlive the host; nothing may act on a host that never archived this Session.
    const hostChanged = () => useOrchestrationSessionStore.getState().hostRevision !== hostRevision;
    setArchivedToast(null);
    setActionError(null);
    try {
      await update({ sessionId }, { archived: false } satisfies OrchestrationSessionUpdateInput);
      if (hostChanged()) return;
      // The Session is back either way; a Pane that fails to restore is reported after the refresh.
      const paneRestore = await restoreArchivedPanes(panes.archivedPaneIds).then(() => null, (cause: unknown) => cause);
      if (hostChanged()) return;
      for (const loop of pausedLoops) await useLoopsStore.getState().setEnabled(loop.id, true);
      await refresh();
      // Reopen only if the person is still on Home where the archive left them.
      const stillHome = useNavigationStore.getState().activeView === 'sessions' && !useSessionStore.getState().activeSessionId;
      if (wasOpen && stillHome && !hostChanged()) await openSession(sessionId);
      if (paneRestore) throw paneRestore;
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Failed to restore Session');
    }
  }, [archivedToast, openSession, refresh, update]);

  const moveDialogElement = (
    <MoveSessionToHostDialog target={movingSessionId === null ? null : { kind: 'here', sessionId: movingSessionId }} onClose={() => setMovingSessionId(null)} onMoved={sessionId => void openSession(sessionId)} />
  );

  const archivedToastElement = archivedToast && (
    <UndoToast
      key={archivedToast.sessionId}
      message={describeArchive(archivedToast.sessionName, archivedToast.panes, archivedToast.pausedLoops)}
      onUndo={() => void undoArchive()}
      onDismiss={clearArchivedToast}
    />
  );

  const pinSession = useCallback(async () => {
    if (!sessionMenu) return;
    const { sessionId, isPinned } = sessionMenu;
    setSessionMenu(null);
    setActionError(null);
    try {
      await setOrchestrationSessionPinned(sessionId, !isPinned);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Failed to update Session pin');
    }
  }, [sessionMenu]);

  /** Switch profile (T-63): at once with Undo, unless the conversation can't go on, which asks first. */
  const runSwitch = useCallback(async (session: OrchestrationSessionSummary, choice: ProfileSwitchChoice, undoable: boolean) => {
    // Already running it: nothing to switch.
    if (choice.effect === 'current') return;
    setActionError(null);
    try {
      // The host switches only if the Session and the switch's effect are still what the person saw (review F-1).
      const result = await useOrchestrationSessionStore.getState().switchProfile(session.id, {
        ref: choice.ref, agent: isConfiguredAgent(choice.agent) ? choice.agent : undefined,
        expect: { agent: session.agent, ref: session.agentProfile?.ref, effect: choice.effect },
      });
      if (!undoable || result.effect !== 'kept') { setSwitchToast(null); return; }
      const undoRef = result.previous.ref ?? plainProfileRef(result.previous.agent);
      setSwitchToast({
        key: Date.now(), sessionId: session.id, message: profileSwitchText(session, choice).done,
        avatar: { ref: choice.avatarRef, agent: choice.agent },
        // Back to the agent the host ran before, so a profile variant it can't tell on its own comes back too (review F-9).
        undo: undoRef ? { ref: undoRef, agent: result.previous.agent, expect: { agent: result.session.agent, ref: result.session.agentProfile?.ref, effect: 'kept' } } : undefined,
      });
    } catch (cause) {
      setActionError(`${session.name} did not switch to ${choice.label}. ${ipcErrorMessage(cause, 'The host did not answer.')}`);
    }
  }, []);

  const requestSwitch = useCallback((session: OrchestrationSessionSummary, choice: ProfileSwitchChoice) => {
    if (choice.effect === 'new-conversation') setConfirmSwitch({ session, choice });
    else void runSwitch(session, choice, true);
  }, [runSwitch]);

  const undoSwitch = useCallback(async () => {
    const toast = switchToast;
    setSwitchToast(null);
    if (!toast?.undo) return;
    setActionError(null);
    try { await useOrchestrationSessionStore.getState().switchProfile(toast.sessionId, toast.undo); }
    catch (cause) { setActionError(`The switch was not undone. ${ipcErrorMessage(cause, 'The host did not answer.')}`); }
  }, [switchToast]);

  const reloadProfile = useCallback(async (session: OrchestrationSessionSummary) => {
    setActionError(null);
    try { await useOrchestrationSessionStore.getState().reloadProfile(session.id); }
    catch (cause) { setActionError(`${session.name}'s profile was not reloaded. ${ipcErrorMessage(cause, 'The host did not answer.')}`); }
  }, []);

  const profileSwitchElements = profiles && (<>
    <ProfileSwitchConfirm
      pending={confirmSwitch}
      onCancel={() => setConfirmSwitch(null)}
      onConfirm={() => { const pending = confirmSwitch; setConfirmSwitch(null); if (pending) void runSwitch(pending.session, pending.choice, false); }}
    />
    {switchToast && (
      <UndoToast
        key={switchToast.key}
        lead={<ProfileAvatar profileRef={switchToast.avatar.ref} agent={switchToast.avatar.agent} size={16} />}
        message={switchToast.message}
        onUndo={() => void undoSwitch()}
        onDismiss={() => setSwitchToast(null)}
      />
    )}
  </>);

  const sessionsVisible = availabilityIsVisible(availability);
  const hasPinnedContent = pinnedSessions.length > 0 || Boolean(pinnedPaneRows);

  const renderSessionRow = (session: OrchestrationSessionSummary, placement: SessionRowPlacement): ReactNode => {
    const visibleAssociations = session.associations.filter(association => (
      !availablePaneIds || availablePaneIds.has(association.paneId)
    ));
    const paneRows = renderPane
      ? visibleAssociations
        .map((association, index) => renderPane(association.paneId, session.id, index))
        .filter((row): row is ReactNode => row !== null && row !== undefined)
      : [];
    // Rows the attention inbox hides still count toward the Session's activity.
    const visiblePaneIds = renderPane ? visibleAssociations.map(association => association.paneId) : [];
    const expanded = paneRows.length > 0 && expandedSessions.has(session.id);
    const isLegacy = session.id === LEGACY_ORCHESTRATION_SESSION_ID;
    const label = session.name || 'Pane Chat';
    const rowId = sessionTestId(session, placement);
    const panesId = `orchestration-session-panes-${placement}-${session.id}`;
    const isOpen = activeView === 'pane-chat' && session.id === selectedSessionId;
    const drag = sessionDragProps(session, placement);
    // Moving and arriving Sessions say so in place of their activity; an arriving one opens once it has arrived.
    const moveLabel = session.move && session.move.state !== 'moved' ? moveMarkLabel(session.move) : null;
    const arriving = session.move?.state === 'arriving';
    const loopName = loopsBySessionTarget.get(session.id)?.name;
    // Profiles on (T-63): the row's first mark (avatar, loop or paused glyph) starts at its left padding,
    // in one 16px box, and a Session with Panes shows its expand chevron there on hover or keyboard
    // focus. Off: the mark as it was, after the chevron's own column.
    const leading = (mark: ReactNode) => !profiles ? mark : (
      <span className={cn(
        'flex h-4 w-4 flex-shrink-0 items-center justify-center',
        paneRows.length > 0 && 'group-hover/orchestration-row:invisible group-has-[[data-session-panes-toggle]:focus-visible]/orchestration-row:invisible',
      )}>{mark}</span>
    );
    const rowButton = (
      <button
        type="button"
        data-testid={rowId}
        data-sidebar-item
        data-sidebar-key={`session-${placement}-${session.id}`}
        // The sidebar cursor shows this Session as it passes (T-87); an arriving one opens only once it has arrived.
        {...sessionCursorAttributes(windowMachine, rowsShowInstantly && !arriving ? session.id : undefined)}
        aria-current={isOpen ? 'page' : undefined}
        aria-label={isLegacy ? label : `Open Session ${session.name}${moveLabel ? ` (${moveLabel})` : ''}`}
        aria-disabled={arriving || undefined}
        title={arriving ? `${moveLabel}: it opens here once it has arrived` : undefined}
        // Dragging a row tiles the Session beside another, the same gesture
        // as dragging a tab, or reorders it within its own list. Repository
        // rows carry only text/plain, so the drags never answer each other.
        {...drag.source}
        onClick={event => { if (arriving) return; openApprovalsFromCount(event.target, session.id); resumeChatOnOpen(session); void openSession(session.id); }}
        onContextMenu={event => handleSessionContextMenu(event, session)}
        onKeyDown={event => handleSessionKeyDown(event, session, placement)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded pl-2 pr-2 py-1 text-left focus:outline-none"
      >
        {moveLabel ? (
          <>
            {leading(<PausedGlyph size="sm" className="flex-shrink-0" />)}
            <span className="min-w-0 flex-1 truncate text-[13px] text-text-muted">{label}</span>
            <span data-testid="session-move-label" className="max-w-[55%] flex-shrink-0 truncate text-[11px] text-text-tertiary">{moveLabel}</span>
          </>
        ) : session.paused ? (
          <>
            {leading(<PausedGlyph size="sm" className="flex-shrink-0" />)}
            <span className="min-w-0 flex-1 truncate text-[13px] text-text-muted">{label}</span>
          </>
        ) : profiles ? (
          <>
            {leading(loopName !== undefined ? <LoopMark loopName={loopName} /> : <ProfileAvatar profileRef={session.agentProfile?.ref} agent={session.agent} size={16} />)}
            <SessionName name={label} session={session} />
            {loopName !== undefined && <LoopLabel loopName={loopName} />}
            {/* The right side reads the changed-profile dot, spinner, then the approvals badge (or Pane count) (T-63). */}
            <ProfileChangedDot session={session} />
            <SessionWorkingSpinner session={session} paneIds={visiblePaneIds} />
            <SessionApprovalsCount sessionId={session.id} opensApprovals collapseWhenEmpty otherwise={<SessionActivitySummary session={session} paneIds={visiblePaneIds} />} />
          </>
        ) : (
          <>
            {loopName !== undefined ? <LoopMark loopName={loopName} /> : <SessionActivityDot session={session} paneIds={visiblePaneIds} />}
            <SessionName name={label} session={session} />
            {loopName !== undefined && <LoopLabel loopName={loopName} />}
            <SessionApprovalsCount sessionId={session.id} opensApprovals otherwise={<SessionActivitySummary session={session} paneIds={visiblePaneIds} />} />
          </>
        )}
      </button>
    );

    return (
      <div key={`${placement}-${session.id}`} className="group/orchestration-session relative" {...drag.target}>
        {drag.indicator && (
          <div
            data-testid="session-drop-indicator"
            aria-hidden="true"
            className={cn('pointer-events-none absolute inset-x-3 z-20 h-0.5 rounded-full bg-interactive', drag.indicator === 'before' ? '-top-px' : '-bottom-px')}
          />
        )}
        <div data-sidebar-row data-sidebar-selected={isOpen || undefined} className={cn(
          'group/orchestration-row relative mx-2 flex h-7 w-[calc(100%-1rem)] items-center rounded-md text-[13px] transition-colors',
          isOpen ? 'bg-surface-selected text-text-primary' : 'text-text-secondary hover:bg-surface-hover',
        )}>
          {!profiles && (paneRows.length > 0 ? (
            <button type="button" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label} Panes`}
              aria-expanded={expanded} aria-controls={panesId}
              onClick={() => toggleSessionExpanded(session.id)}
              className="ml-1 flex h-6 w-4 flex-shrink-0 items-center justify-center rounded hover:bg-surface-hover focus:outline-none">
              {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            </button>
          ) : <span className="ml-1 h-6 w-4 flex-shrink-0" aria-hidden="true" />)}
          {session.paused && !moveLabel ? <Tooltip content={<PausedTooltipLines mark={session.paused} />} side="right">{rowButton}</Tooltip> : rowButton}
          {profiles && paneRows.length > 0 && (
            <button type="button" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label} Panes`}
              aria-expanded={expanded} aria-controls={panesId}
              data-session-panes-toggle
              onClick={() => toggleSessionExpanded(session.id)}
              className="absolute left-2 top-1/2 z-10 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-text-tertiary opacity-0 hover:text-text-primary focus:outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-interactive group-hover/orchestration-row:opacity-100">
              {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            </button>
          )}
          {/* Same masked hover slot as Pane rows; it covers the activity summary while shown. */}
          <div className={cn(
            'absolute inset-y-0.5 right-2 z-10 flex items-center bg-surface-secondary pr-0.5 opacity-0 transition-opacity group-hover/orchestration-row:opacity-100 group-focus-within/orchestration-row:opacity-100',
            isOpen
              ? 'bg-[linear-gradient(var(--color-surface-selected),var(--color-surface-selected))]'
              : 'group-hover/orchestration-row:bg-[linear-gradient(var(--color-surface-hover),var(--color-surface-hover))]',
          )}>
            {/* Profiles on: the row's trailing spinner sits under this slot, so the slot shows it again to hover.
                The row's own spinner already announces the status, so this copy is decorative (T-163). */}
            {profiles && <SessionWorkingSpinner session={session} paneIds={visiblePaneIds} className="mr-1.5" decorative />}
            <SessionApprovalsCountButton sessionId={session.id} onOpenSession={() => { resumeChatOnOpen(session); void openSession(session.id); }} />
            <button
              type="button"
              aria-label={`Actions for ${label}`}
              aria-haspopup="menu"
              title="Session actions"
              onClick={event => {
                event.stopPropagation();
                const bounds = event.currentTarget.getBoundingClientRect();
                openSessionMenu(session, bounds.left, bounds.bottom, event.currentTarget);
              }}
              className="needs-full-access inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-text-muted hover:bg-surface-hover hover:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-inset focus:ring-interactive"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        {paneRows.length > 0 && (
          <div id={panesId} className={cn('ml-6', !expanded && 'hidden')}>{paneRows}</div>
        )}
      </div>
    );
  };

  if (compact && !sessionsVisible) return null;
  if (!compact && !sessionsVisible && !hasPinnedContent) return null;

  if (compact) {
    return (
      <div role="group" aria-label="Sessions" className="contents">
        <div className="pane-sidebar-sessions-header sticky top-0 bottom-10 z-30 flex h-10 w-full shrink-0 items-center justify-center bg-surface-secondary">
          <Tooltip content="New Session" side="right">
            <button
              type="button"
              data-testid="compact-new-orchestration-session"
              data-compact-rail-item
              aria-label="New Session"
              onClick={() => { if (profiles) requestOpenNewSession(); else setShowCreate(true); }}
              className="needs-full-access flex h-9 min-h-9 w-9 min-w-9 shrink-0 items-center justify-center rounded text-text-tertiary transition-colors hover:bg-surface-hover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive"
            >
              <Plus className="h-4 w-4" />
            </button>
          </Tooltip>
        </div>
        {activeSessions.map(session => {
          const drag = sessionDragProps(session, 'rail');
          return (
          <Tooltip key={session.id} content={session.move && session.move.state !== 'moved' ? `${session.name} · ${moveMarkLabel(session.move)}` : session.paused ? <><p>{session.name}</p><PausedTooltipLines mark={session.paused} /></> : `${session.name} · ${statusLabel(session)}`} side="right">
            <button
              type="button"
              data-testid={sessionTestId(session, 'rail')}
              data-compact-rail-item
              aria-label={session.id === LEGACY_ORCHESTRATION_SESSION_ID ? session.name || 'Pane Chat' : `Open Session ${session.name}`}
              title={session.name}
              {...drag.source}
              {...drag.target}
              aria-disabled={session.move?.state === 'arriving' || undefined}
              onClick={event => { if (session.move?.state === 'arriving') return; openApprovalsFromCount(event.target, session.id); resumeChatOnOpen(session); void openSession(session.id); }}
              onContextMenu={event => handleSessionContextMenu(event, session)}
              onKeyDown={event => handleSessionKeyDown(event, session, 'rail')}
              className={cn(
                'flex h-9 min-h-9 w-9 min-w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-interactive',
                session.id === selectedSessionId ? 'bg-surface-selected text-text-primary' : 'text-text-tertiary hover:bg-surface-hover hover:text-text-primary',
                (session.paused || session.move) && 'text-text-disabled',
                // The drop line is drawn outside the item, so it takes no room and moves nothing.
                drag.indicator && 'relative before:pointer-events-none before:absolute before:inset-x-1 before:h-0.5 before:rounded-full before:bg-interactive before:content-[""]',
                drag.indicator === 'before' && 'before:-top-[3px]',
                drag.indicator === 'after' && 'before:-bottom-[3px]',
              )}
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-full border border-border-primary">
                {session.name.trim().charAt(0).toUpperCase() || <Terminal className="h-3.5 w-3.5" />}
              </span>
            </button>
          </Tooltip>
          );
        })}
        {sessionError && (
          <Tooltip content={sessionError} side="right">
            <button
              type="button"
              data-testid="compact-sessions-error"
              data-compact-rail-item
              aria-label={selectionError ? "Retry selected Session" : "Sessions unavailable"}
              onClick={() => {
                if (selectionError && selectedSessionId) void openSession(selectedSessionId);
                else void load();
              }}
              className="flex h-9 w-9 items-center justify-center rounded text-status-error hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-interactive"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </Tooltip>
        )}
        {compactError && (
          <Tooltip content={compactError} side="right">
            <span role="alert" aria-label={compactError} className="flex h-9 w-9 items-center justify-center rounded text-status-error">!</span>
          </Tooltip>
        )}
        <SessionContextMenu
          menu={sessionMenu}
          onClose={() => setSessionMenu(null)}
          onArchive={() => void archiveSession()}
          onPin={() => void pinSession()}
          onOpenStatusPage={(session, url) => void openStatusPage(session, url)}
          onMoveToHost={() => { setMovingSessionId(sessionMenu?.sessionId ?? null); setSessionMenu(null); }}
          onSwitchProfile={requestSwitch}
          onReloadProfile={session => void reloadProfile(session)}
        />
        {moveDialogElement}
        <CreateOrchestrationSessionDialog isOpen={showCreate} onClose={() => setShowCreate(false)} onCreate={createSession} />
        {archivedToastElement}
        {profileSwitchElements}
        {orderAnnouncer}
      </div>
    );
  }

  return (
    <>
      {hasPinnedContent && (
        <div className="mt-3" role="group" aria-label="Pinned">
          <div data-testid="orchestration-pinned-section-header" className="group/section flex items-center justify-between gap-2 pl-4 pr-3 py-1">
            <button
              type="button"
              data-sidebar-item
              aria-expanded={isPinnedSectionExpanded}
              aria-controls="orchestration-pinned-list"
              onClick={() => setPinnedSectionExpanded(!isPinnedSectionExpanded)}
              className="min-w-0 flex-1 flex items-center justify-between gap-2 text-left text-[10px] font-semibold uppercase tracking-wider leading-4 text-text-tertiary transition-colors hover:text-text-primary focus-visible:text-text-primary"
            >
              <span className="truncate">Pinned</span>
              <span className="flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center opacity-0 transition-opacity group-hover/section:opacity-100 group-focus-visible/section:opacity-100">
                {isPinnedSectionExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5 text-current" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-current" />
                )}
              </span>
            </button>
          </div>
          {isPinnedSectionExpanded && (
            <div id="orchestration-pinned-list">
              {pinnedSessions.map(session => renderSessionRow(session, 'pinned'))}
              {pinnedPaneRows}
            </div>
          )}
        </div>
      )}
      {sessionsVisible && <div className="contents" role="group" aria-label="Sessions">
        <div data-testid="sessions-section-header" className="pane-sidebar-sessions-header group/section sticky top-0 bottom-8 z-30 mt-3 flex h-8 shrink-0 items-center justify-between gap-2 bg-surface-secondary pl-4 pr-3 py-1">
          <button
            type="button"
            data-sidebar-item
            aria-expanded={sectionExpanded}
            aria-controls="orchestration-sessions-list"
            onClick={() => setSectionExpanded(!sectionExpanded)}
            className="min-w-0 flex-1 flex items-center justify-between gap-2 text-left text-[10px] font-semibold uppercase tracking-wider leading-4 text-text-tertiary transition-colors hover:text-text-primary focus-visible:text-text-primary"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate">Sessions</span>
              {availability === 'loading' && <LoadingStatus label="Loading Sessions" />}
            </span>
            <span className="flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center opacity-0 transition-opacity group-hover/section:opacity-100 group-focus-visible/section:opacity-100">
              {sectionExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-current" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-current" />
              )}
            </span>
          </button>
          <button
            type="button"
            data-testid="new-orchestration-session"
            aria-label="New Session"
            title="New Session"
            onClick={event => {
              event.stopPropagation();
              if (profiles) requestOpenNewSession();
              else setShowCreate(true);
            }}
            className="needs-full-access inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
        <div id="orchestration-sessions-list" hidden={!sectionExpanded}>
        {sessionError && (
          <div className="mx-3 mb-1 rounded border border-status-error/40 bg-status-error/10 px-2 py-1.5 text-[11px] text-text-primary" role="alert">
            <p>{sessionError}</p>
            <button type="button" className="mt-1 underline" onClick={() => {
              if (selectionError && selectedSessionId) void openSession(selectedSessionId);
              else void load();
            }}>Retry</button>
          </div>
        )}
        {actionError && (
          <div className="mx-3 mb-1 rounded border border-status-error/40 bg-status-error/10 px-2 py-1.5 text-[11px] text-text-primary" role="alert">
            {actionError}
          </div>
        )}
        {availability === 'ready' && activeSessions.length === 0 && (
          <p className="px-4 py-1 text-[11px] text-text-muted">Create a Session to keep intent and discussion together.</p>
        )}
        {activeSessions.map(session => renderSessionRow(session, 'sessions'))}
        </div>
      </div>}
      <SessionContextMenu
        menu={sessionMenu}
        onClose={() => setSessionMenu(null)}
        onArchive={() => void archiveSession()}
        onPin={() => void pinSession()}
        onOpenStatusPage={(session, url) => void openStatusPage(session, url)}
        onMoveToHost={() => { setMovingSessionId(sessionMenu?.sessionId ?? null); setSessionMenu(null); }}
        onSwitchProfile={requestSwitch}
        onReloadProfile={session => void reloadProfile(session)}
      />
      {moveDialogElement}
      <CreateOrchestrationSessionDialog isOpen={showCreate} onClose={() => setShowCreate(false)} onCreate={createSession} />
      {archivedToastElement}
      {profileSwitchElements}
      {orderAnnouncer}
    </>
  );
}

/** This sidebar lists the Sessions of the host the window shows. */
const HERE = { kind: 'here' } as const;

interface SessionContextMenuProps {
  menu: SessionContextMenuState | null;
  onClose: () => void;
  onArchive: () => void;
  onPin: () => void;
  onOpenStatusPage: (session: OrchestrationSessionSummary, url: string) => void;
  onMoveToHost: () => void;
  onSwitchProfile: (session: OrchestrationSessionSummary, choice: ProfileSwitchChoice) => void;
  onReloadProfile: (session: OrchestrationSessionSummary) => void;
}

function SessionContextMenu({ menu, onClose, onArchive, onPin, onOpenStatusPage, onMoveToHost, onSwitchProfile, onReloadProfile }: SessionContextMenuProps) {
  const readOnly = useReadOnlyHost();
  const moveBlockedReason = useMoveToHostBlockedReason();
  const [renaming, setRenaming] = useState<SessionContextMenuState | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Always shown: checking, ready, or why nothing in the Session can switch.
  const switchMenu = useSessionSwitchPreview(HERE, menu?.sessionId ?? null);
  const [switching, setSwitching] = useState<{ sessionName: string; preview: SessionChatSwitchPreview } | null>(null);
  const menuSession = useOrchestrationSessionStore(state => menu ? state.sessions.find(session => session.id === menu.sessionId) : undefined);
  const statusPage = useSessionStatusPage(menuSession?.internalSessionId, null);
  // Switch and Reload profile exist only with Profiles on (T-63); off, the menu is main's.
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));

  useEffect(() => {
    if (menu?.trigger) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [menu]);
  // Opening the menu reads the Sessions again, so the host re-checks their profiles and Reload shows a change (T-63).
  const menuSessionId = menu?.sessionId;
  useEffect(() => {
    if (profiles && menuSessionId) void useOrchestrationSessionStore.getState().refresh().catch(() => undefined);
  }, [profiles, menuSessionId]);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      // TerminalPopover's document listener closes the menu.
      menu?.trigger?.focus();
      return;
    }
    if (event.key === 'Tab') {
      // Like Dropdown: close and let Tab continue from the trigger, so focus never leaves an open menu behind.
      menu?.trigger?.focus();
      onClose();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const list = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const index = list.findIndex(item => item === document.activeElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    list[(index + step + list.length) % list.length]?.focus();
  };

  return (<>
    <TerminalPopover
      visible={menu !== null && !readOnly}
      x={menu?.x ?? 0}
      y={menu?.y ?? 0}
      onClose={onClose}
      // Wider with Profiles on, so Reload profile's note fits beside it.
      className={profiles ? 'w-60' : 'w-48'}
    >
      <div ref={menuRef} role="menu" aria-label={`Session actions for ${menu?.sessionName ?? 'Session'}`} onKeyDown={handleMenuKeyDown}>
        {!menu?.loopOwned && (
          <PopoverButton role="menuitem" onClick={onPin}>
            <span className="flex items-center gap-2">
              {menu?.isPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
              {menu?.isPinned ? 'Unpin Session' : 'Pin Session'}
            </span>
          </PopoverButton>
        )}
        <PopoverButton role="menuitem" onClick={() => {
          if (menu) void runPauseAction({ kind: 'session', id: menu.sessionId }, !menu.isPaused);
          onClose();
        }}>
          <span className="flex items-center gap-2">
            {menu?.isPaused ? <Play className="h-4 w-4 fill-current" /> : <Pause className="h-4 w-4" />}
            {menu?.isPaused ? 'Resume Session' : 'Pause Session'}
          </span>
        </PopoverButton>
        <PopoverButton role="menuitem" onClick={() => {
          if (!menu) return;
          setRenaming(menu); setName(menu.sessionName); setError(null); onClose();
        }}>
          <span className="flex items-center gap-2"><Pencil className="h-4 w-4" />Rename Session…</span>
        </PopoverButton>
        {menuSession && statusPage && (
          <PopoverButton role="menuitem" onClick={() => { onOpenStatusPage(menuSession, statusPage); onClose(); }}>
            <span className="flex items-center gap-2"><LayoutDashboard className="h-4 w-4" />Open status page</span>
          </PopoverButton>
        )}
        {/* The legacy Pane Chat has no profile of its own to switch. */}
        {profiles && menuSession && menuSession.id !== LEGACY_ORCHESTRATION_SESSION_ID && (
          <SessionProfileMenuItems session={menuSession} onSwitch={onSwitchProfile} onReload={onReloadProfile} onClose={onClose} />
        )}
        <SessionSwitchMenuItem menu={switchMenu} onOpen={preview => {
          if (!menu) return;
          menu.returnFocusTo?.focus();
          setSwitching({ sessionName: menu.sessionName, preview }); onClose();
        }} onClose={() => { menu?.returnFocusTo?.focus(); onClose(); }} />
        <PopoverButton
          role="menuitem"
          // Focusable while unavailable, so arrow keys reach it and its reason is announced.
          aria-disabled={moveBlockedReason !== null}
          title={moveBlockedReason ?? undefined}
          className={cn(moveBlockedReason && 'cursor-not-allowed opacity-50')}
          onClick={() => {
            if (moveBlockedReason) return;
            // The dialog returns focus to whatever had it when it opened; make that the row, not this closing item.
            menu?.returnFocusTo?.focus();
            onMoveToHost();
          }}
        >
          <span className="flex items-center gap-2"><ArrowRightLeft className="h-4 w-4" />Move to machine…</span>
        </PopoverButton>
        <PopoverButton role="menuitem" variant="danger" onClick={onArchive}>
          <span className="flex items-center gap-2">
            <Archive className="h-4 w-4" />
            Archive Session
          </span>
        </PopoverButton>
      </div>
    </TerminalPopover>
    {switching && <SessionSwitchToChatDialog where={HERE} sessionName={switching.sessionName} preview={switching.preview} onClose={() => setSwitching(null)} />}
    <Modal isOpen={renaming !== null} onClose={() => { if (!busy) setRenaming(null); }} ariaLabel="Rename Session">
      <form onSubmit={event => {
        event.preventDefault();
        if (!renaming || busy || !name.trim()) return;
        setBusy(true); setError(null);
        void useOrchestrationSessionStore.getState().update({ sessionId: renaming.sessionId }, { name: name.trim() })
          .then(() => setRenaming(null))
          .catch(failure => setError(failure instanceof Error ? failure.message : 'Could not rename Session'))
          .finally(() => setBusy(false));
      }}>
        <ModalHeader title="Rename Session" />
        <ModalBody>
          <Input label="Session name" autoFocus value={name} disabled={busy} onChange={event => setName(event.target.value)} fullWidth />
          {error && <p role="alert" className="mt-2 text-sm text-status-error">{error}</p>}
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setRenaming(null)}>Cancel</Button>
          <Button type="submit" disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save name'}</Button>
        </ModalFooter>
      </form>
    </Modal>
  </>);
}

/** "Archived Alpha and its 2 Panes · paused standup · kept auth-fix open", from what the host reports. */
function describeArchive(sessionName: string, panes: OrchestrationSessionArchivedPanes, pausedLoops: ReadonlyArray<{ name: string }>): string {
  const count = panes.archivedPaneIds.length;
  const parts = [`Archived ${sessionName}${count === 0 ? '' : count === 1 ? ' and its Pane' : ` and its ${count} Panes`}`];
  if (pausedLoops.length > 0) parts.push(`paused ${pausedLoops.map(loop => loop.name).join(', ')}`);
  if (panes.keptPanes.length > 0) parts.push(`kept ${panes.keptPanes.map(pane => pane.name).join(', ')} open`);
  if (panes.failedPanes.length > 0) parts.push(`could not archive ${panes.failedPanes.map(pane => pane.name).join(', ')}`);
  return parts.join(' · ');
}
