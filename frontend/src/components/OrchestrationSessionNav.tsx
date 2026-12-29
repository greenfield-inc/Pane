import { RemoteMemberRow } from './RemoteMemberRow';
import { isReadOnlyHost, useReadOnlyHost } from '../stores/readOnlyHostStore';
import { CreateOrchestrationSessionDialog, type SessionCreateRequest } from './CreateOrchestrationSessionDialog';
import { flushSync } from 'react-dom';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { shallow } from 'zustand/shallow';
import { isProfilesEnabled, shownHostId, useConfigStore } from '../stores/configStore';
import { Archive, ArrowRightLeft, ChevronDown, ChevronRight, Moon, MoreHorizontal, Pause, Pin, PinOff, Play, Plus, Pencil, RefreshCw, Sun, Terminal } from 'lucide-react';
import { SessionApprovalsCount, SessionRowCounts } from './approvals/ApprovalsCount';
import { SessionApprovalsCountButton } from './approvals/SessionApprovals';
import { openApprovalsFromCount } from './approvals/useSessionApprovals';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { snoozedOrchestrationSessions, visibleOrchestrationSessions } from './orchestrationSessionVisibility';
import { useChosenGroupId, useOffersGroups, useTileGroups } from '../stores/sessionGroupsStore';
import { moveSessionsToGroup } from '../stores/groupMoveStore';
import { tileOfSession, type SessionGroup } from '../../../shared/types/sessionGroups';
import { GroupMark } from './sessionGroups/GroupMark';
import { AllInGroupsNote, EmptyGroupNote } from './sessionGroups/EmptyGroupNote';
import { MoveToGroupItem, MoveToGroupList } from './sessionGroups/MoveToGroup';
import { TriggerMark, TriggerMenuItem } from './triggers/TriggerMark';
import { useSnoozeBox } from './sessionSnooze/SnoozeBox';
import { SnoozedSection } from './sessionSnooze/SnoozedSection';
import { SidebarSectionHeader } from './SidebarSectionHeader';
import { SIDEBAR_ROW } from './sidebarRow';
import { onOpenNewSessionRequest } from '../utils/openNewSession';
import {
  useOrchestrationSessionStore,
  type OrchestrationSessionAvailability,
} from '../stores/orchestrationSessionStore';
import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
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
import { SessionAccountMenuItem } from './SessionAccountMenu';
import { PopoverButton, TerminalPopover } from './terminal/TerminalPopover';
import { cn } from '../utils/cn';
import { SessionName } from './SessionName';
import { SessionActivityDot, SessionActivitySummary, SessionWorkingSpinner } from './SessionActivity';
import { usePaneRowState, usePanesAsk } from '../hooks/useAgentStatus';
import { useOpensResuming, useSessionRowNotes } from '../hooks/useRowNotes';
import { notesAreBold, spokenRow } from '../utils/rowNotes';
import { RowNoteIcons, RowNoteLines, RowNotesTooltip } from './RowNotes';
import { useSessionActivity } from '../services/sessionActivitySync';
import { readDraggedSessionIds, showDragCount, startSessionDrag, useDraggedSessionId } from '../utils/sessionDrag';
import { dropOrder, stepOrder, type SessionDropTarget } from '../utils/sessionReorder';
import { useRowSelection } from '../hooks/useRowSelection';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import { MoveSessionToHostDialog } from './MoveSessionToHostDialog';
import { SessionSwitchMenuItem, SessionSwitchToChatDialog, useSessionSwitchPreview } from './SessionSwitchToChat';
import type { SessionChatSwitchPreview } from '../../../shared/types/chatTab';
import { archiveOrchestrationSession, clearArchivedToast, restoreArchivedPanes, resumeArchivedTriggers, setArchivedToast, setOrchestrationSessionPinned, useArchivedSessionToastStore } from './orchestrationSessionActions';
import { useMoveToHostBlockedReason } from '../hooks/useMoveToHostBlockedReason';
import { useOnlyChatTabs } from '../hooks/useOnlyChatTabs';
import { showActionError } from '../stores/errorStore';
import { resumeIfOpenResumes, runPauseAction, setPaused, type PauseTarget } from '../utils/pause';
import { usePanelStore } from '../stores/panelStore';
import { panePausedMark } from '../../../shared/types/panels';
import { SessionProfileMenuItems } from './SessionProfileMenu';
import type { ProfileSwitchChoice } from '../utils/sessionProfileSwitch';
import { profileChangeBlockedReason, shownProfileHost, type SessionProfileHost } from '../utils/sessionProfileHost';
import { useMachineProfileChanges } from '../hooks/useMachineProfileChanges';
import { readProfiles } from '../utils/newOnMachine';
import { useSessionProfileChange } from '../hooks/useSessionProfileChange';
import { cursorFollowEnabled, sessionCursorAttributes, settleOnSession, useRowShowsInstantly, useWindowMachineId } from '../services/sessionCursor';
import { switchMark } from '../../../shared/switchMarks';

/** What a Session of the computer this window shows says on its row, from this window's stores. */
function useLocalSessionNotes(session: OrchestrationSessionSummary, paneIds: readonly string[], folded: boolean, profiles: boolean) {
  const asks = usePaneRowState(session.internalSessionId).activity === 'question';
  const paneAsks = usePanesAsk(paneIds) && folded;
  return useSessionRowNotes({ session, profiles, asks, paneAsks, opensResuming: useOpensResuming() });
}

/** A row's count, from this window's stores. */
function LocalSessionRowCounts({ session, paneIds }: { session: OrchestrationSessionSummary; paneIds: readonly string[] }) {
  const { workingPanes } = useSessionActivity(session.id);
  return <SessionRowCounts session={session} opensApprovals working={workingPanes} panes={paneIds.length + session.associations.filter(member => member.machine).length} />;
}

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
  /** The "In groups" section under No group; folded unless opened. */
  inGroupsSectionExpanded?: boolean;
  onInGroupsSectionExpandedChange?: (expanded: boolean) => void;
}

interface SessionContextMenuState {
  sessionId: string;
  sessionName: string;
  isPinned: boolean;
  isPaused: boolean;
  x: number;
  y: number;
  /** The ⋯ button that opened the menu; focus moves into the menu and returns here on Escape. */
  trigger?: HTMLElement;
  /** Where a dialog opened from the menu returns focus: the trigger, or the row right-clicked. */
  returnFocusTo?: HTMLElement;
}

const NO_PANE_IDS: readonly string[] = [];

type SessionRowPlacement = 'pinned' | 'sessions' | 'grouped';
/** The lists of Sessions. A drag reorders only the list it started in, and In groups ('grouped'), which follows the tiles, not at all. */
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

/** The id of the Pane list under a Session's row, which the row's chevron controls. */
function sessionPanesId(session: OrchestrationSessionSummary, placement: SessionRowPlacement): string {
  return `orchestration-session-panes-${placement}-${session.id}`;
}

/** A drop in the top half of a Session (its row and Panes together) lands before it, else after. */
function dropEdge(event: { clientY: number; currentTarget: Element }): SessionDropTarget['edge'] {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
}

function availabilityIsVisible(availability: OrchestrationSessionAvailability): boolean {
  return availability === 'ready' || availability === 'loading' || availability === 'error';
}

/** What a Session row's clicks, keys and drags do. */
interface SessionRowActions {
  click: (event: ReactMouseEvent, session: OrchestrationSessionSummary, placement: SessionRowPlacement) => void;
  keyDown: (event: ReactKeyboardEvent<HTMLElement>, session: OrchestrationSessionSummary, placement: SessionRowPlacement) => void;
  contextMenu: (event: ReactMouseEvent<HTMLElement>, session: OrchestrationSessionSummary) => void;
  dragStart: (event: DragEvent<HTMLElement>, session: OrchestrationSessionSummary, placement: SessionRowPlacement) => void;
  dragEnd: (event: DragEvent<HTMLElement>) => void;
  open: (session: OrchestrationSessionSummary) => void;
  toggleExpanded: (sessionId: string) => void;
  openMenu: (session: OrchestrationSessionSummary, x: number, y: number, trigger: HTMLElement) => void;
}

interface OrchestrationSessionRowProps {
  session: OrchestrationSessionSummary;
  placement: SessionRowPlacement;
  /** Its group, whose icon ends the row In groups. */
  group?: SessionGroup;
  /** Its Panes that are still listed, those the attention inbox hides too: they count toward its activity. */
  paneIds: readonly string[];
  hasPaneRows: boolean;
  expanded: boolean;
  isOpen: boolean;
  isSelected: boolean;
  profiles: boolean;
  readOnly: boolean;
  cursorMachine: ReturnType<typeof useWindowMachineId>;
  showsInstantly: boolean;
  /** The list's newest actions, in one ref for its whole life, so new actions don't render every row again. */
  actions: RefObject<SessionRowActions>;
}

/** What the row's end shows at rest hides for the "…" on hover and keyboard focus. */
const ROW_END_GIVES_WAY = 'group-hover/orchestration-row:invisible group-has-[[data-row-actions]:focus-visible]/orchestration-row:invisible';

/** One Session's own row. A Pane switch renders the list several times; a row renders again only when what it shows changed. */
const OrchestrationSessionRow = memo(function OrchestrationSessionRow({
  session, placement, group, paneIds, hasPaneRows, expanded, isOpen, isSelected, profiles, readOnly, cursorMachine, showsInstantly, actions,
}: OrchestrationSessionRowProps) {
  const isLegacy = session.id === LEGACY_ORCHESTRATION_SESSION_ID;
  const label = session.name || 'Pane Chat';
  const panesId = sessionPanesId(session, placement);
  const notes = useLocalSessionNotes(session, paneIds, !expanded, profiles);
  const moving = session.move !== undefined && session.move.state !== 'moved';
  // An arriving Session opens once it has arrived.
  const arriving = session.move?.state === 'arriving';
  // A group's icon takes the row's end, so the bolt goes before the counts.
  const inRowBolt = group && !moving && <TriggerMark session={session} />;
  // Profiles on (T-63): the row's first mark (the avatar) starts at its left padding,
  // in one 16px box, and a Session with Panes shows its expand chevron there on hover or keyboard
  // focus. Off: the mark as it was, after the chevron's own column.
  const leading = (mark: ReactNode) => !profiles ? mark : (
    <span className={cn(
      'flex h-4 w-4 flex-shrink-0 items-center justify-center',
      hasPaneRows && 'group-hover/orchestration-row:invisible group-has-[[data-session-panes-toggle]:focus-visible]/orchestration-row:invisible',
    )}>{mark}</span>
  );
  const rowButton = (
    <button
      type="button"
      data-testid={sessionTestId(session, placement)}
      data-sidebar-item
      data-sidebar-key={`session-${placement}-${session.id}`}
      // The sidebar cursor shows this Session as it passes (T-87); an arriving one opens only once it has arrived.
      {...sessionCursorAttributes(cursorMachine, showsInstantly && !arriving ? session.id : undefined)}
      aria-current={isOpen ? 'page' : undefined}
      aria-label={spokenRow(isLegacy ? label : `Open Session ${session.name}`, notes)}
      aria-disabled={arriving || undefined}
      // Dragging a row tiles the Session beside another, the same gesture
      // as dragging a tab, or reorders it within its own list. Repository
      // rows carry only text/plain, so the drags never answer each other.
      draggable
      onDragStart={event => actions.current.dragStart(event, session, placement)}
      onDragEnd={event => actions.current.dragEnd(event)}
      data-session-selected={isSelected || undefined}
      onClick={event => actions.current.click(event, session, placement)}
      onContextMenu={event => actions.current.contextMenu(event, session)}
      onKeyDown={event => actions.current.keyDown(event, session, placement)}
      className={cn('flex min-w-0 flex-1 items-center gap-1.5 rounded py-1 pr-1.5 text-left focus:outline-none', profiles ? 'pl-2' : 'pl-1.5')}
    >
      {profiles ? (
        <>
          {leading(<ProfileAvatar profileRef={session.agentProfile?.ref} agent={session.agent} size={16} />)}
          <SessionName name={label} session={session} asks={notesAreBold(notes)} />
          {/* The right side reads the spinner, the notes' icons, then the approvals badge (or Pane count) (T-63). */}
          <SessionWorkingSpinner session={session} paneIds={paneIds} />
          <RowNoteIcons notes={notes} />
          {inRowBolt}
          <LocalSessionRowCounts session={session} paneIds={paneIds} />
        </>
      ) : (
        <>
          <SessionActivityDot session={session} paneIds={paneIds} />
          <SessionName name={label} session={session} asks={notesAreBold(notes)} />
          <RowNoteIcons notes={notes} />
          {inRowBolt}
          <SessionApprovalsCount sessionId={session.id} opensApprovals otherwise={<SessionActivitySummary session={session} paneIds={paneIds} />} />
        </>
      )}
    </button>
  );

  return (
    <div data-sidebar-row data-sidebar-selected={isOpen || undefined} className={cn(
      SIDEBAR_ROW,
      'group/orchestration-row relative transition-colors',
      isSelected ? 'bg-surface-navigation-selected text-text-primary' : isOpen ? 'bg-surface-selected text-text-primary' : 'text-text-secondary hover:bg-surface-hover',
    )}>
      {!profiles && (hasPaneRows ? (
        <button type="button" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label} Panes`}
          aria-expanded={expanded} aria-controls={panesId}
          onClick={() => actions.current.toggleExpanded(session.id)}
          className="ml-1 flex h-6 w-5 flex-shrink-0 items-center justify-center rounded hover:bg-surface-hover focus:outline-none">
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </button>
      ) : <span className="ml-1 h-6 w-5 flex-shrink-0" aria-hidden="true" />)}
      <RowNotesTooltip name={label} notes={notes}>{rowButton}</RowNotesTooltip>
      {profiles && hasPaneRows && (
        <button type="button" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label} Panes`}
          aria-expanded={expanded} aria-controls={panesId}
          data-session-panes-toggle
          onClick={() => actions.current.toggleExpanded(session.id)}
          className="absolute left-2 top-1/2 z-10 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-text-tertiary opacity-0 hover:text-text-primary focus:outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-interactive group-hover/orchestration-row:opacity-100">
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </button>
      )}
      {/* Over the row's own count, which is part of its button: the same number, as a button for hover and Tab. */}
      <span className={cn('absolute right-8 top-1/2 z-10 flex -translate-y-1/2 justify-center opacity-0 focus-within:opacity-100 group-hover/orchestration-row:opacity-100', profiles && 'w-[18px]')}>
        <SessionApprovalsCountButton sessionId={session.id} onOpenSession={() => actions.current.open(session)} />
      </span>
      {/* The row's end holds the bolt, or its group's icon In groups, and on hover or keyboard focus the "…" in its place, so nothing else on the row moves. */}
      <span className="relative mr-2 flex h-[18px] w-[18px] flex-shrink-0">
        {group
          ? <GroupMark group={group} className={cn(!readOnly && ROW_END_GIVES_WAY)} />
          : !moving && <TriggerMark session={session} className={cn('relative z-10 h-[18px] w-[18px]', !readOnly && ROW_END_GIVES_WAY)} />}
        <button
          type="button"
          aria-label={`Actions for ${label}`}
          aria-haspopup="menu"
          title="Session actions"
          data-row-actions
          onClick={event => {
            event.stopPropagation();
            const bounds = event.currentTarget.getBoundingClientRect();
            actions.current.openMenu(session, bounds.left, bounds.bottom, event.currentTarget);
          }}
          className="needs-full-access absolute inset-0 inline-flex items-center justify-center rounded text-text-muted opacity-0 hover:bg-surface-hover hover:text-text-tertiary focus:outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive group-hover/orchestration-row:opacity-100"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      </span>
    </div>
  );
}, (previous, next) => {
  const { paneIds: previousPaneIds, ...previousRest } = previous;
  const { paneIds, ...rest } = next;
  return shallow(previousRest, rest) && shallow(previousPaneIds, paneIds);
});

/** A Session's letter in the collapsed sidebar says in its tooltip and accessible name what its row would. */
function RailSessionTooltip({ session, paneIds, profiles, children }: {
  session: OrchestrationSessionSummary;
  paneIds: readonly string[];
  profiles: boolean;
  children: (spoken: string) => ReactElement;
}) {
  const notes = useLocalSessionNotes(session, paneIds, true, profiles);
  const name = session.name || 'Pane Chat';
  return (
    <Tooltip side="right" describe={false} content={<span className="flex max-w-64 flex-col gap-0.5"><span className="truncate">{name}</span><RowNoteLines notes={notes} /></span>}>
      {children(spokenRow(session.id === LEGACY_ORCHESTRATION_SESSION_ID ? name : `Open Session ${session.name}`, notes))}
    </Tooltip>
  );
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
  inGroupsSectionExpanded = false,
  onInGroupsSectionExpandedChange,
}: OrchestrationSessionNavProps) {
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const readOnlyHost = useReadOnlyHost();
  // The window's chosen Session Group filters the list; snoozed Sessions wait under Snoozed.
  const chosenGroupId = useChosenGroupId();
  const groups = useTileGroups();
  const chosenGroupName = groups.find(group => group.id === chosenGroupId)?.name;
  // The rail has no tiles and no In groups section, so with no group chosen it lists every Session.
  const filter = useMemo(() => ({ groups: compact ? [] : groups, chosen: chosenGroupId }), [compact, groups, chosenGroupId]);
  const { own: activeSessions, grouped: groupedSessions } = useMemo(() => visibleOrchestrationSessions(sessions, filter), [sessions, filter]);
  const snoozedSessions = useMemo(() => snoozedOrchestrationSessions(sessions, filter), [sessions, filter]);
  const pinnedSessions = useMemo(
    () => activeSessions.filter(session => session.isPinned === true),
    [activeSessions],
  );
  // A pinned Session is listed once, under Pinned, as in All machines (D-641).
  const restSessions = useMemo(() => activeSessions.filter(session => session.isPinned !== true), [activeSessions]);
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
  // Profiles off, New Session asked for elsewhere (a group's New Session here) opens this nav's dialog.
  useEffect(() => profiles ? undefined : onOpenNewSessionRequest(() => setShowCreate(true)), [profiles]);
  const expandedSessions = useNavigationStore(state => state.expandedSessions);
  const toggleStoredSessionExpanded = useNavigationStore(state => state.toggleSessionExpanded);
  const [localSectionExpanded, setLocalSectionExpanded] = useState(true);
  const [localPinnedSectionExpanded, setLocalPinnedSectionExpanded] = useState(true);
  const [sessionMenu, setSessionMenu] = useState<SessionContextMenuState | null>(null);
  const [movingSessionId, setMovingSessionId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const draggedSessionId = useDraggedSessionId();
  // The list a Session drag started in; the drag reorders only that list. A ref, not state:
  // the window's drop listener ends the in-flight drag (and re-renders) before the row's own
  // drop handler runs, so only the drag's own drop or dragend may clear it.
  const dragOrigin = useRef<{ ids: string[]; list: SessionOrderList } | null>(null);
  const selection = useRowSelection<SessionOrderList>('sessions');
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

  /** A person opened this Session: its chat starts, unless Settings says otherwise. Its Panes stay paused. */
  const resumeChatOnOpen = useCallback((session: OrchestrationSessionSummary) => {
    // Only the move starts a Session it stopped again.
    if (session.move && session.move.state !== 'moved') return;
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
    list === 'pinned' ? pinnedSessions : list === 'sessions' ? restSessions : list === 'grouped' ? groupedSessions : activeSessions
  ), [activeSessions, groupedSessions, pinnedSessions, restSessions]);

  /** Saves a new order; `moved` are the Sessions that moved, in list order. */
  const moveSession = useCallback(async (moved: OrchestrationSessionSummary[], order: string[]) => {
    setActionError(null);
    const what = moved.length === 1 ? moved[0].name || 'Pane Chat' : `${moved.length} Sessions`;
    setOrderAnnouncement(`Moved ${what} to position ${order.indexOf(moved[0].id) + 1} of ${order.length}`);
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
      if (isReadOnlyHost() || list === 'grouped') return;
      const order = stepOrder(listSessions(list).map(item => item.id), session.id, event.key === 'ArrowUp' ? -1 : 1);
      if (!order) return;
      focusAfterMove.current = sessionTestId(session, list);
      void moveSession([session], order);
      return;
    }
    // H snoozes the focused Session.
    if ((event.key === 'h' || event.key === 'H') && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault();
      if (isReadOnlyHost()) return;
      useSnoozeBox.getState().open({ sessionId: session.id, sessionName: session.name || 'Pane Chat' });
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

  /** Takes a row click: true when Shift or ⌘ made it a selection, so it opens nothing. */
  const selectOnClick = (event: ReactMouseEvent, session: OrchestrationSessionSummary, list: SessionOrderList) => (
    selection.click(event, list, listSessions(list).map(item => item.id), session.id)
  );

  // A drag that ends anywhere, dropped or cancelled, takes its drop line with it.
  useEffect(() => {
    if (draggedSessionId === null) setDrop(null);
  }, [draggedSessionId]);

  const endSessionDrag = (event: DragEvent<HTMLElement>) => {
    dragOrigin.current = null;
    setDrop(null);
    selection.dragEnded(event.dataTransfer);
  };

  /** Drag handlers for one Session in one list: the row starts the drag, the whole Session takes drops. */
  const sessionDragProps = (session: OrchestrationSessionSummary, list: SessionOrderList) => {
    // Only a drag that started in this list, over a Session other than the dragged ones.
    const fromThisList = () => {
      const origin = dragOrigin.current;
      return origin !== null && list !== 'grouped' && origin.list === list && !origin.ids.includes(session.id) ? origin : null;
    };
    return {
      source: {
        draggable: true,
        onDragStart: (event: DragEvent<HTMLElement>) => {
          // Dragging a selected row drags the whole selection, in list order; any other row drags alone.
          const ids = selection.dragged(list, listSessions(list).map(item => item.id), session.id);
          startSessionDrag(event.dataTransfer, session.id, ids);
          if (ids.length > 1) showDragCount(event.dataTransfer, `${ids.length} Sessions`);
          dragOrigin.current = { ids, list };
        },
        onDragEnd: endSessionDrag,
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
          const dragged = readDraggedSessionIds(event.dataTransfer);
          const movedIds = dragged.length > 0 ? dragged : origin.ids;
          const moved = listSessions(list).filter(item => movedIds.includes(item.id));
          const order = dropOrder(listSessions(list).map(item => item.id), movedIds, { targetId: session.id, edge: dropEdge(event) });
          dragOrigin.current = null;
          setDrop(null);
          if (moved.length > 0 && order) void moveSession(moved, order);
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
    const { sessionId, wasOpen, pausedTriggerIds, hostRevision } = archivedToast;
    // Every await can outlive the host; nothing may act on a host that never archived this Session.
    const hostChanged = () => useOrchestrationSessionStore.getState().hostRevision !== hostRevision;
    setArchivedToast(null);
    setActionError(null);
    try {
      let paneRestore: Error | null = null;
      const restored = await update({ sessionId }, { archived: false } satisfies OrchestrationSessionUpdateInput);
      const stopped: PauseTarget = { kind: 'panel', id: restored.panelIds[restored.agent] };
      if (hostChanged()) return;
      const triggerResume = await resumeArchivedTriggers(sessionId, (restored.triggers ?? []).filter(trigger => pausedTriggerIds.includes(trigger.id))).then(() => null, asError);
      if (hostChanged()) return;
      // The Session is back either way; a Pane that fails to restore is reported after the refresh.
      paneRestore = await restoreArchivedPanes(archivedToast.panes.archivedPaneIds).then(() => null, asError);
      if (hostChanged()) return;
      // Start what stopped again, in its conversation.
      const agentStart = await setPaused(stopped, false).then(() => null, asError);
      if (hostChanged()) return;
      await refresh();
      // Reopen only if the person is still on Home where the archive left them.
      const stillHome = useNavigationStore.getState().activeView === 'sessions' && !useSessionStore.getState().activeSessionId;
      if (wasOpen && stillHome && !hostChanged()) await openSession(sessionId);
      const failures = [paneRestore ?? agentStart, triggerResume].flatMap(failure => failure ? [failure.message] : []);
      if (failures.length > 0) throw new Error(failures.join(' '));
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
      message={describeArchive(archivedToast.sessionName, archivedToast.panes)}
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

  const { requestSwitch, reloadProfile, elements: profileSwitchElements } = useSessionProfileChange(setActionError);

  const sessionsVisible = availabilityIsVisible(availability);
  const hasPinnedContent = pinnedSessions.length > 0 || Boolean(pinnedPaneRows);

  const openFromRow = (session: OrchestrationSessionSummary) => { resumeChatOnOpen(session); void openSession(session.id); };
  const newestRowActions: SessionRowActions = {
    open: openFromRow,
    click: (event, session, placement) => {
      if (selectOnClick(event, session, placement) || session.move?.state === 'arriving') return;
      openApprovalsFromCount(event.target, session.id);
      openFromRow(session);
    },
    keyDown: handleSessionKeyDown,
    contextMenu: handleSessionContextMenu,
    dragStart: (event, session, placement) => sessionDragProps(session, placement).source.onDragStart(event),
    dragEnd: endSessionDrag,
    toggleExpanded: toggleSessionExpanded,
    openMenu: openSessionMenu,
  };
  const rowActions = useRef(newestRowActions);
  useLayoutEffect(() => { rowActions.current = newestRowActions; });

  const renderSessionRow = (session: OrchestrationSessionSummary, placement: SessionRowPlacement): ReactNode => {
    const visibleAssociations = session.associations.filter(association => (
      association.machine || !availablePaneIds || availablePaneIds.has(association.paneId)
    ));
    const paneRows = renderPane
      ? visibleAssociations
        .map((association, index) => association.machine
          ? <RemoteMemberRow key={`${association.machine.id}:${association.paneId}`} association={association} machine={association.machine} readOnly={readOnlyHost} />
          : renderPane(association.paneId, session.id, index))
        .filter((row): row is ReactNode => row !== null && row !== undefined)
      : [];
    const expanded = paneRows.length > 0 && expandedSessions.has(session.id);
    const drag = sessionDragProps(session, placement);

    return (
      <div key={`${placement}-${session.id}`} className="group/orchestration-session relative flow-root" {...drag.target}>
        {drag.indicator && (
          <div
            data-testid="session-drop-indicator"
            aria-hidden="true"
            className={cn('pointer-events-none absolute inset-x-3 z-20 h-0.5 rounded-full bg-interactive', drag.indicator === 'before' ? '-top-px' : '-bottom-px')}
          />
        )}
        <OrchestrationSessionRow
          session={session}
          placement={placement}
          group={placement === 'grouped' ? groups.find(group => group.id === tileOfSession(session, groups)) : undefined}
          paneIds={renderPane ? visibleAssociations.flatMap(association => association.machine ? [] : [association.paneId]) : NO_PANE_IDS}
          hasPaneRows={paneRows.length > 0}
          expanded={expanded}
          isOpen={activeView === 'pane-chat' && session.id === selectedSessionId}
          isSelected={selection.isSelected(placement, session.id)}
          profiles={profiles}
          readOnly={readOnlyHost}
          cursorMachine={windowMachine}
          showsInstantly={rowsShowInstantly}
          actions={rowActions}
        />
        {paneRows.length > 0 && (
          <div id={sessionPanesId(session, placement)} className={cn('ml-4', !expanded && 'hidden')}>{paneRows}</div>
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
          const isSelected = selection.isSelected('rail', session.id);
          return (
          <RailSessionTooltip key={session.id} session={session} paneIds={session.associations.flatMap(association => association.machine ? [] : [association.paneId])} profiles={profiles}>{spoken => (
            <button
              type="button"
              data-testid={sessionTestId(session, 'rail')}
              data-compact-rail-item
              aria-label={spoken}
              {...drag.source}
              {...drag.target}
              aria-disabled={session.move?.state === 'arriving' || undefined}
              data-session-selected={isSelected || undefined}
              onClick={event => { if (selectOnClick(event, session, 'rail') || session.move?.state === 'arriving') return; openApprovalsFromCount(event.target, session.id); resumeChatOnOpen(session); void openSession(session.id); }}
              onContextMenu={event => handleSessionContextMenu(event, session)}
              onKeyDown={event => handleSessionKeyDown(event, session, 'rail')}
              className={cn(
                'flex h-9 min-h-9 w-9 min-w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-interactive',
                isSelected ? 'bg-surface-navigation-selected text-text-primary' : session.id === selectedSessionId ? 'bg-surface-selected text-text-primary' : 'text-text-tertiary hover:bg-surface-hover hover:text-text-primary',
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
          )}</RailSessionTooltip>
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
          onMoveToHost={() => { setMovingSessionId(sessionMenu?.sessionId ?? null); setSessionMenu(null); }}
          onSwitchProfile={requestSwitch}
          onReloadProfile={reloadProfile}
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
        <div role="group" aria-label="Pinned">
          <SidebarSectionHeader
            label="Pinned"
            expanded={isPinnedSectionExpanded}
            onToggle={() => setPinnedSectionExpanded(!isPinnedSectionExpanded)}
            controls="orchestration-pinned-list"
            testId="orchestration-pinned-section-header"
          />
          {isPinnedSectionExpanded && (
            <div id="orchestration-pinned-list">
              {pinnedSessions.map(session => renderSessionRow(session, 'pinned'))}
              {pinnedPaneRows}
            </div>
          )}
        </div>
      )}
      {sessionsVisible && <div className="contents" role="group" aria-label="Sessions">
        <SidebarSectionHeader
          label="Sessions"
          status={availability === 'loading' && <LoadingStatus label="Loading Sessions" />}
          expanded={sectionExpanded}
          onToggle={() => setSectionExpanded(!sectionExpanded)}
          controls="orchestration-sessions-list"
          add={{ label: 'New Session', testId: 'new-orchestration-session', onClick: () => { if (profiles) requestOpenNewSession(); else setShowCreate(true); } }}
          className="pane-sidebar-sessions-header sticky top-0 bottom-9 z-30"
          testId="sessions-section-header"
        />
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
        {availability === 'ready' && activeSessions.length === 0 && !chosenGroupId && (groupedSessions.length > 0 ? snoozedSessions.length === 0 && <AllInGroupsNote /> : (
          <p className="px-4 py-1 text-[11px] text-text-muted">Create a Session to keep intent and discussion together.</p>
        ))}
        {availability === 'ready' && activeSessions.length === 0 && chosenGroupName && <EmptyGroupNote name={chosenGroupName} />}
        {restSessions.map(session => renderSessionRow(session, 'sessions'))}
        </div>
      </div>}
      {sessionsVisible && groupedSessions.length > 0 && (
        <div role="group" aria-label="In groups" data-testid="in-groups-section">
          <SidebarSectionHeader
            label="In groups"
            count={groupedSessions.length}
            caretWhenFolded
            expanded={inGroupsSectionExpanded}
            onToggle={() => onInGroupsSectionExpandedChange?.(!inGroupsSectionExpanded)}
            controls="orchestration-in-groups-list"
          />
          <div id="orchestration-in-groups-list" hidden={!inGroupsSectionExpanded}>
            {inGroupsSectionExpanded && groupedSessions.map(session => renderSessionRow(session, 'grouped'))}
          </div>
        </div>
      )}
      {sessionsVisible && <SnoozedSection sessions={snoozedSessions} profiles={profiles} onOpen={sessionId => void openSession(sessionId)} onContextMenu={handleSessionContextMenu} />}
      <SessionContextMenu
        menu={sessionMenu}
        onClose={() => setSessionMenu(null)}
        onArchive={() => void archiveSession()}
        onPin={() => void pinSession()}
        onMoveToHost={() => { setMovingSessionId(sessionMenu?.sessionId ?? null); setSessionMenu(null); }}
        onSwitchProfile={requestSwitch}
        onReloadProfile={reloadProfile}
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
  onMoveToHost: () => void;
  onSwitchProfile: (host: SessionProfileHost, session: OrchestrationSessionSummary, choice: ProfileSwitchChoice) => void;
  onReloadProfile: (host: SessionProfileHost, session: OrchestrationSessionSummary) => void;
}

function SessionContextMenu({ menu, onClose: closeMenu, onArchive, onPin, onMoveToHost, onSwitchProfile, onReloadProfile }: SessionContextMenuProps) {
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
  const onlyChatTabs = useOnlyChatTabs(menuSession);
  const offersGroups = useOffersGroups();
  /** Move to group's list shows in place of the menu's items. */
  const [choosingGroup, setChoosingGroup] = useState(false);
  const onClose = () => { setChoosingGroup(false); closeMenu(); };
  const moveToGroup = (groupId: string | null) => {
    if (!menu) return;
    menu.returnFocusTo?.focus();
    onClose();
    void moveSessionsToGroup([{ sessionId: menu.sessionId, name: menu.sessionName }], groupId)
      .then(failure => { if (failure) showActionError('Could not move the Session', failure); });
  };
  // Switch and Reload profile exist only with Profiles on (T-63); off, the menu is main's.
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));
  // Switched to another computer, this sidebar lists that computer's Sessions: their profiles change there, if it lets this one.
  const hostId = useConfigStore(state => shownHostId(state.config));
  const hostName = useConfigStore(state => state.config?.remoteDaemon?.client.computers.find(computer => computer.id === hostId)?.label ?? 'another computer');
  const profileHost = useMemo(() => shownProfileHost(hostId, hostName), [hostId, hostName]);
  const readHostProfiles = useCallback(() => readProfiles({ id: hostId, name: hostName }), [hostId, hostName]);
  const profileBlocked = profileChangeBlockedReason(hostId, hostName, useMachineProfileChanges(hostId));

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
    const list = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
    const index = list.findIndex(item => item === document.activeElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    list[(index + step + list.length) % list.length]?.focus();
  };

  return (<>
    <TerminalPopover
      // Remounting on the swap re-measures the menu, so a long list of groups fits the window.
      key={choosingGroup ? 'groups' : 'actions'}
      visible={menu !== null && !readOnly}
      x={menu?.x ?? 0}
      y={menu?.y ?? 0}
      onClose={onClose}
      // Wider with Profiles on, so Reload profile's note fits beside it, and wide enough for Pause's note when it shows.
      className={profiles ? 'w-60' : onlyChatTabs ? undefined : 'w-48'}
    >
      <div ref={menuRef} role="menu" aria-label={`${choosingGroup ? 'Groups' : 'Session actions'} for ${menu?.sessionName ?? 'Session'}`} onKeyDown={handleMenuKeyDown}>
        {choosingGroup ? <MoveToGroupList groupId={menuSession?.groupId} onPick={moveToGroup} onBack={() => {
          flushSync(() => setChoosingGroup(false));
          menuRef.current?.querySelector<HTMLElement>('[data-move-to-group]')?.focus();
        }} /> : <>
        <PopoverButton role="menuitem" onClick={onPin}>
          <span className="flex items-center gap-2">
            {menu?.isPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
            {menu?.isPinned ? 'Unpin Session' : 'Pin Session'}
          </span>
        </PopoverButton>
        <PopoverButton role="menuitem" aria-disabled={onlyChatTabs} title={onlyChatTabs ? 'Pause leaves chat tabs running' : undefined} className={cn(onlyChatTabs && 'cursor-not-allowed')} onClick={() => {
          if (onlyChatTabs) return;
          menu?.returnFocusTo?.focus();
          if (menu) void runPauseAction({ kind: 'session', id: menu.sessionId }, !menu.isPaused);
          onClose();
        }}>
          <span className={cn('flex items-center gap-2', onlyChatTabs && 'opacity-50')}>
            {menu?.isPaused ? <Play className="h-4 w-4 fill-current" /> : <Pause className="h-4 w-4" />}
            {menu?.isPaused ? 'Resume Session' : 'Pause Session'}
            {onlyChatTabs && <span className="ml-auto text-[11px] text-text-tertiary">only chat tabs</span>}
          </span>
        </PopoverButton>
        {menuSession?.snooze ? (
          <PopoverButton role="menuitem" onClick={() => {
            if (menu) void window.electronAPI?.orchestrationSessions.wake?.({ sessionId: menu.sessionId });
            onClose();
          }}>
            <span className="flex items-center gap-2"><Sun className="h-4 w-4" />Wake now</span>
          </PopoverButton>
        ) : (
          <PopoverButton role="menuitem" onClick={() => {
            if (menu) useSnoozeBox.getState().open({ sessionId: menu.sessionId, sessionName: menu.sessionName });
            onClose();
          }}>
            <span className="flex w-full items-center gap-2"><Moon className="h-4 w-4" />Snooze…<kbd className="ml-auto text-[11px] text-text-tertiary">H</kbd></span>
          </PopoverButton>
        )}
        {menuSession && <TriggerMenuItem session={menuSession} onClose={() => { menu?.returnFocusTo?.focus(); onClose(); }} />}
        <PopoverButton role="menuitem" onClick={() => {
          if (!menu) return;
          setRenaming(menu); setName(menu.sessionName); setError(null); onClose();
        }}>
          <span className="flex items-center gap-2"><Pencil className="h-4 w-4" />Rename Session…</span>
        </PopoverButton>
        {offersGroups && <MoveToGroupItem onOpen={() => setChoosingGroup(true)} />}
        {/* The legacy Pane Chat has no profile of its own to switch. */}
        {profiles && menuSession && menuSession.id !== LEGACY_ORCHESTRATION_SESSION_ID && (
          <SessionProfileMenuItems session={menuSession} blocked={profileBlocked} computer={profileHost.computer} readProfiles={profileHost.computer ? readHostProfiles : undefined}
            onSwitch={(session, choice) => onSwitchProfile(profileHost, session, choice)} onReload={session => onReloadProfile(profileHost, session)} onClose={onClose} />
        )}
        <SessionSwitchMenuItem menu={switchMenu} onOpen={preview => {
          if (!menu) return;
          menu.returnFocusTo?.focus();
          setSwitching({ sessionName: menu.sessionName, preview }); onClose();
        }} onClose={() => { menu?.returnFocusTo?.focus(); onClose(); }} />
        {menuSession && <SessionAccountMenuItem session={menuSession} onClose={onClose} />}
        <PopoverButton
          role="menuitem"
          // Focusable while unavailable, so arrow keys reach it and its reason is announced.
          aria-disabled={moveBlockedReason !== null}
          className={cn(moveBlockedReason && 'cursor-not-allowed')}
          onClick={() => {
            if (moveBlockedReason) return;
            // The dialog returns focus to whatever had it when it opened; make that the row, not this closing item.
            menu?.returnFocusTo?.focus();
            onMoveToHost();
          }}
        >
          <span className={cn('flex items-center gap-2', moveBlockedReason && 'opacity-50')}><ArrowRightLeft className="h-4 w-4" />Move to machine…</span>
          {moveBlockedReason && <span className="mt-0.5 block whitespace-normal pl-6 text-[11px] leading-tight text-text-tertiary">{moveBlockedReason}</span>}
        </PopoverButton>
        <PopoverButton role="menuitem" variant="danger" onClick={onArchive}>
          <span className="flex items-center gap-2">
            <Archive className="h-4 w-4" />
            Archive Session
          </span>
        </PopoverButton>
        </>}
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

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

/** "Archived Alpha and its 2 Panes · kept auth-fix open", from what the host reports. */
function describeArchive(sessionName: string, panes: OrchestrationSessionArchivedPanes): string {
  const count = panes.archivedPaneIds.length;
  const parts = [`Archived ${sessionName}${count === 0 ? '' : count === 1 ? ' and its Pane' : ` and its ${count} Panes`}`];
  if (panes.keptPanes.length > 0) parts.push(`kept ${panes.keptPanes.map(pane => pane.name).join(', ')} open`);
  if (panes.failedPanes.length > 0) parts.push(`could not archive ${panes.failedPanes.map(pane => pane.name).join(', ')}`);
  return parts.join(' · ');
}
