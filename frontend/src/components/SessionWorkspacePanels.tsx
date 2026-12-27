import { useCollapseWhenMaximized } from './expand/useExpandHotkeys';
import { isReadOnlyHost } from '../stores/readOnlyHostStore';
import { createPortal } from 'react-dom';
import { useTitleBarSlotStore } from '../stores/titleBarSlotStore';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, Columns2, ListTodo, PanelRight, Terminal } from 'lucide-react';
import { commandOf, type PanelLayoutNode, type SessionPanelLayout, type TerminalPanelState, type ToolPanel } from '../../../shared/types/panels';
import { panelApi } from '../services/panelApi';
import { computerOf, computerScreens, isMinimized, rememberComputer, useComputerScreens } from '../stores/computerScreens';
import { confirmTerminalClose } from './terminalClose';
import { isArchivedOrchestrationSession, useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { isProfilesEnabled, isTodosEnabled, useConfigStore } from '../stores/configStore';
import { readPaneLayout, rememberPaneLayout } from '../utils/paneLayoutMemory';
import { getActiveRemoteHostId } from '../../../shared/types/remoteDaemon';
import { usePanelStore } from '../stores/panelStore';
import { PanelContainer } from './panels/PanelContainer';
import { PanelTabStrip } from './panels/PanelTabStrip';
import { SplitLayout } from './panels/SplitLayout';
import type { PanelTabPresentationResolver } from '../types/panelComponents';
import { SessionAddToolMenu, type SessionToolSpec } from './SessionAddToolMenu';
import { SessionEmptySide } from './SessionEmptySide';
import type { OrchestrationSessionRecord } from '../../../shared/types/orchestrationSession';
import { SessionStageSkeleton, SessionWorkspaceSkeleton } from './SessionWorkspaceSkeleton';
import { useOuterPanelResize } from '../hooks/useOuterPanelResize';
import { OuterResizeSeparator } from './ui/OuterResizeSeparator';
import { OUTER_PANEL_CONFIGS } from '../utils/outerPanelSizing';
import { cn } from '../utils/cn';
import { cycleIndex } from '../utils/arrayUtils';
import { RestoreRegionButton } from './RestoreRegionButton';
import { useRegionActions } from '../hooks/useRegionNavigation';
import {
  approvalColumnTabCount,
  focusChatSoon,
  focusedApprovalColumn,
  leaveApprovalColumn,
  showApprovalColumnTab,
  useFocusRegionStore,
} from '../services/regionFocus';
import { SplitApprovalOverlay } from './approvals/SplitApprovalOverlay';
import { INSPECTOR_TAB_ROW, inspectorTabClass } from './inspectorTabStyle';
import { escapeApprovalColumn, useLeaveOnClose } from './approvals/useSplitOverlay';
import { useProjectViewActionsStore, type ProjectViewActions } from '../stores/projectViewActionsStore';
import { announceTerminalReflow } from '../utils/terminalReflow';
import { switchMark } from '../../../shared/switchMarks';
import { isAgentTypedIntoShell } from '../../../shared/utils/terminalDock';
import { useSessionShow } from '../contexts/SessionShowContext';
import { rememberCachedLayout, rememberCachedPanels } from '../stores/sessionViewCache';
import { HELD_SPLIT_ID, heldPlaceholderId, rightSplit, rightSplitShare, showHeldSplit, useHeldSplitStore } from '../stores/heldSplitStore';
import {
  activatePanelInLayout,
  addPanelToGroup,
  createSingleGroupLayout,
  findGroup,
  findGroupContainingPanel,
  movePanel,
  primaryGroup,
  applyPanelReplacements,
  placeCreatedPanel,
  placeLeadingSideTab,
  sessionOverviewTabId,
  sessionTodosTabId,
  reconcile,
  removePanelFromLayout,
  restorePanelToLayout,
  showPageBeside,
  showPanelInSplit,
  showWaitingPages,
  splitGroup,
  subsetInsertIndex,
  updateSizes,
  type DropZone,
} from '../utils/panelLayout';

const EMPTY_PANELS: ToolPanel[] = [];
const SESSION_INSPECTOR_TABS = ['overview', 'files', 'changes', 'todos'] as const;
const TERMINAL_OPEN_KEY = 'pane-session-terminal-open';
const SIDEBAR_OPEN_KEY = 'pane-session-sidebar-open';
const SIDEBAR_TAB_KEY = 'pane-session-sidebar-tab';
const SESSION_INSPECTOR_LABELS = { overview: 'Overview', files: 'Files', changes: 'Changes', todos: 'To-dos' } as const satisfies Record<SessionInspectorTab, string>;
type SessionInspectorTab = typeof SESSION_INSPECTOR_TABS[number];

/** The To-dos tab (T-23) as the tab strip sees it: a permanent tab named To-dos, its list drawn by the Session. */
function sessionTodosTab(sessionId: string): ToolPanel {
  return {
    id: sessionTodosTabId(sessionId),
    sessionId,
    type: 'dashboard',
    title: 'To-dos',
    state: { isActive: false },
    metadata: { createdAt: '', lastActiveAt: '', position: 1, permanent: true },
  };
}

/**
 * A layout with the To-dos tab in it: first in the right split, opening one beside the conversation when
 * there is none. Wherever the person moved it, it stays. With To-dos off (`todosId` null, T-39) there is none.
 */
function withTodosTab(layout: SessionPanelLayout, todosId: string | null, chatId: string): SessionPanelLayout {
  const root = todosId ? placeLeadingSideTab(layout.root, todosId, chatId) : layout.root;
  return root === layout.root ? layout : { ...layout, root };
}

const TODOS_TAB_ICON = <ListTodo className="h-4 w-4 flex-shrink-0" aria-hidden="true" />;
/** Panels that always live on the Session stage as tabs; Files docks in the inspector. */
const STAGE_PANEL_TYPES = new Set<ToolPanel['type']>(['editor', 'browser', 'notes', 'device', 'computer']);

/** A terminal started with a command (an agent or a custom command) is always a tab; one the person typed an agent into is not. */
function launchesCommand(panel: ToolPanel): boolean {
  // SAFETY: The terminal discriminator determines the custom-state shape.
  const state = panel.state.customState as TerminalPanelState | undefined;
  if (isAgentTypedIntoShell(state)) return false;
  return !!commandOf(panel) || !!state?.initialCommand?.trim() || !!state?.isCliPanel || !!state?.agentType;
}

/** The narrowest an approval gets in a split of its own beside the chat. */
const APPROVAL_SPLIT_MIN_PX = 360;

/** Every group in a layout subtree, in order. */
function groupsIn(node: PanelLayoutNode): Array<Extract<PanelLayoutNode, { type: 'group' }>> {
  return node.type === 'group' ? [node] : node.children.flatMap(groupsIn);
}

/** The group whose strip ends at the top right of a layout subtree: the split's toggle sits there. */
function topRightGroup(node: PanelLayoutNode): Extract<PanelLayoutNode, { type: 'group' }> {
  return node.type === 'group' ? node : topRightGroup(node.children[node.direction === 'row' ? node.children.length - 1 : 0]);
}

/** Focus on the chat's side, for a layout whose right split isn't drawn. */
function withoutRightFocus(layout: SessionPanelLayout): SessionPanelLayout {
  const right = rightSplit(layout);
  return right && groupsIn(right).some(group => group.id === layout.focusedGroupId) ? { ...layout, focusedGroupId: primaryGroup(layout.root).id } : layout;
}

/** Whether `next` brings something to the right side: a tab, a split, or focus. */
function opensRight(previous: SessionPanelLayout | undefined, next: SessionPanelLayout): boolean {
  const right = rightSplit(next);
  if (!right) return false;
  const before = rightSplit(previous);
  const had = new Set(before ? groupsIn(before).flatMap(group => group.panelIds) : []);
  const columns = before && previous?.root.type === 'split' ? previous.root.children.length : 1;
  return groupsIn(right).some(group => group.id === next.focusedGroupId || group.panelIds.some(id => !had.has(id)))
    || (next.root.type === 'split' && next.root.children.length > columns);
}

/**
 * The approval column for a Session's stage (D-261): it lays over the right split view, or opens
 * a split of its own when there is none. ✕ shows the split again, or collapses the one it opened.
 */
export interface StageApproval {
  open: boolean;
  /** `focused`: keyboard focus is in the column, so its active tab carries the accent (D-335). */
  render: (closeLabel: string, onClose: () => void, focused: boolean) => ReactNode;
  onClose: () => void;
}

function layoutPanelIds(layout: SessionPanelLayout | null | undefined): Set<string> {
  const ids = new Set<string>();
  const walk = (node: SessionPanelLayout['root']) => {
    if (node.type === 'group') node.panelIds.forEach(id => ids.add(id));
    else node.children.forEach(walk);
  };
  if (layout) walk(layout.root);
  return ids;
}

/**
 * Whether a Session panel is a tab on the stage. Terminals opened from the "+"
 * menu are tabs (they sit in the layout, or launch a command); the one plain
 * shell outside the layout is the bottom terminal dock.
 */
function isStagePanel(panel: ToolPanel, agentPanelIds: ReadonlySet<string>, inLayout: ReadonlySet<string>): boolean {
  // A computer's tab made a small picture leaves the stage until it is clicked.
  if (STAGE_PANEL_TYPES.has(panel.type)) return !isMinimized(panel);
  // A chat taking over a terminal tab (Switch to chat) holds its slot until it becomes the agent tab.
  const replaced = panel.metadata?.replacesPanelId;
  if (replaced && !agentPanelIds.has(panel.id) && (inLayout.has(panel.id) || inLayout.has(replaced))) return true;
  if (panel.type !== 'terminal' || agentPanelIds.has(panel.id)) return false;
  return inLayout.has(panel.id) || launchesCommand(panel);
}

export function SessionWorkspacePanels({
  session,
  agentPanel,
  agentPanelIds,
  overviewContent,
  todosContent,
  todosWaiting = 0,
  changesContent,
  sidebarTodosContent,
  toolbarActions,
  stageNotice,
  chromeInline = false,
  focusWithin = true,
  approval,
  hidden = false,
  tileMaximized = false,
  onToggleTileMaximize,
}: {
  session: Pick<OrchestrationSessionRecord, 'id'>;
  agentPanel: ToolPanel; agentPanelIds: string[];
  /**
   * The sidebar's Overview: the Session's live board. Given the call that brings the stage back from
   * under a maximized sidebar, for what the board opens there without a tab request (an approval).
   */
  overviewContent: (showStage: () => void) => ReactNode; changesContent: ReactNode; toolbarActions?: ReactNode;
  /**
   * The sidebar's To-dos (T-37): the to-dos the Session requested. Given the opener that shows the
   * split's To-dos tab, which the Session calls after pointing that tab at the to-do.
   */
  sidebarTodosContent?: (showTodosTab: () => void) => ReactNode;
  /** The To-dos tab's list (T-23), drawn by the Session. */
  todosContent: ReactNode;
  /** The Session's to-dos' approvals waiting on you: the To-dos tab's amber count. */
  todosWaiting?: number;
  /** Absolutely positioned over the top of the stage, so showing it never resizes a terminal. */
  stageNotice?: ReactNode;
  /**
   * Keep this Session's toolbar in its own tile instead of the window title
   * bar. The title bar has one trailing slot, so tiled Sessions would otherwise
   * all portal their controls into the same strip.
   */
  chromeInline?: boolean;
  /**
   * Whether this Session owns window focus. A tile that does not must not
   * autofocus its panels, or the last tile to mount would steal the caret.
   */
  focusWithin?: boolean;
  /** An approval open on this Session (P4). */
  approval?: StageApproval;
  /** Another tile is maximized over this one: everything stays mounted, terminals deactivate. */
  hidden?: boolean;
  /** This Session's tile is maximized over the other tiles (P4). */
  tileMaximized?: boolean;
  /** Maximize this Session's tile, or restore; absent while it is the only tile. */
  onToggleTileMaximize?: () => void;
}) {
  const titleBarSlot = useTitleBarSlotStore(state => state.trailingSlot);
  const trailingSlot = chromeInline ? null : titleBarSlot;
  const sessionId = agentPanel.sessionId;
  const panels = usePanelStore(state => state.panels[sessionId] ?? EMPTY_PANELS);
  const layout = usePanelStore(state => state.layouts[sessionId]);
  // Open or closed is one choice for every Session (tiles keep their own), see heldSplitStore.
  const holdsSplit = !chromeInline;
  const heldOpen = useHeldSplitStore(state => state.open);
  const heldShare = useHeldSplitStore(state => state.share);
  const placeholderId = heldPlaceholderId(sessionId);
  // What the person has open around the chat is the same in every Session, as a Pane's is (tiles keep their own).
  const [terminalOpen, setTerminalOpen] = useState(() => holdsSplit && localStorage.getItem(TERMINAL_OPEN_KEY) === 'true');
  const [sidebarVisible, setSidebarVisible] = useState(() => holdsSplit && localStorage.getItem(SIDEBAR_OPEN_KEY) === 'true');
  const [sidebarTab, setSidebarTab] = useState<SessionInspectorTab>(() => (holdsSplit && SESSION_INSPECTOR_TABS.find(tab => tab === localStorage.getItem(SIDEBAR_TAB_KEY))) || 'overview');
  const hold = (key: string, value: string | boolean) => { if (holdsSplit) localStorage.setItem(key, String(value)); };
  const keepTerminalOpen = (open: boolean) => { setTerminalOpen(open); hold(TERMINAL_OPEN_KEY, open); };
  const keepSidebarOpen = (open: boolean) => {
    if (open) openSidebar();
    else {
      setAsideMaximized(false);
      setSidebarVisible(false);
    }
    hold(SIDEBAR_OPEN_KEY, open);
  };
  const keepSidebarTab = (tab: SessionInspectorTab) => { setSidebarTab(tab); hold(SIDEBAR_TAB_KEY, tab); };
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(960);
  const [asideMaximized, setAsideMaximized] = useState(false);
  // Set while the sidebar is maximized only because it had no room beside the chat, not by the person.
  const [maximizedForRoom, setMaximizedForRoom] = useState(false);
  const showStage = useCallback(() => setAsideMaximized(false), []);
  // Too narrow for the chat, an approval and the sidebar, the one opened last shows: asking for the
  // sidebar closes the approval it gave way to, and opens it maximized where it has no room beside
  // the chat either. Set once the approval's place is known, below.
  const makeRoomForSidebar = useRef<(() => void) | null>(null);
  const openSidebar = useCallback(() => {
    makeRoomForSidebar.current?.();
    setSidebarVisible(true);
  }, []);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  const [loaded, setLoaded] = useState(false);
  // What the Session view cache holds for this Session (T-87): its tabs and layouts, read
  // in one call, so the layout is placed before the first paint instead of after three reads.
  const show = useSessionShow();
  const prefetched = show.entry?.view.internalSession.id === sessionId ? show.entry : undefined;
  const prefetchedRef = useRef(prefetched);
  // Shown by the sidebar cursor and not settled: nothing is saved (layout, active tab).
  const peekingRef = useRef(show.peeking);
  useLayoutEffect(() => {
    prefetchedRef.current = prefetched;
    peekingRef.current = show.peeking;
  }, [prefetched, show.peeking]);
  // The split layout measures itself before its panels paint: for those first
  // frames the stage keeps the skeleton the terminal's own mask then takes over.
  const [stageUnderlay, setStageUnderlay] = useState(true);
  useEffect(() => {
    if (!loaded) { setStageUnderlay(true); return; }
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setStageUnderlay(false)); });
    return () => cancelAnimationFrame(frame);
  }, [loaded]);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const creating = useRef(false);
  const inLayout = useMemo(() => layoutPanelIds(layout), [layout]);
  const agentPanelIdSet = useMemo(() => new Set(agentPanelIds), [agentPanelIds]);
  const terminal = panels.find(panel => panel.type === 'terminal' && !agentPanelIdSet.has(panel.id) && !isStagePanel(panel, agentPanelIdSet, inLayout));
  const explorer = panels.find(panel => panel.type === 'explorer');
  // Held open, it still waits for a terminal of this Session's own.
  const showTerminal = terminalOpen && Boolean(terminal);
  // Readiness may arrive while the initial layout is loading, before the
  // terminal subscribes. Use the live record after this visit's load finishes;
  // until then the store may still contain a previous visit or host's record.
  const currentAgentPanel = (loaded && panels.find(panel => panel.id === agentPanel.id)) || agentPanel;
  const todosTab = useMemo(() => sessionTodosTab(sessionId), [sessionId]);
  // To-dos is removed: no To-dos tab, and a saved layout that still has one opens without it.
  const todosOn = useConfigStore(state => isTodosEnabled(state.config));
  // T-39: the sidebar's To-dos tab (T-37) and its count wait for the switch itself, so it never flashes in before settings load.
  const sidebarTodosOn = useConfigStore(state => isTodosEnabled(state.config));
  const inspectorTabs: readonly SessionInspectorTab[] = sidebarTodosOn ? SESSION_INSPECTOR_TABS : SESSION_INSPECTOR_TABS.filter(tab => tab !== 'todos');
  // Files held from another Session shows once this one has its own.
  const shownSidebarTab: SessionInspectorTab = (sidebarTab === 'todos' && !sidebarTodosOn) || (sidebarTab === 'files' && loaded && !explorer) ? 'overview' : sidebarTab;
  const todosId = todosOn ? todosTab.id : null;
  const minimized = useComputerScreens(state => state.minimized);
  const tabs = useMemo(
    () => [currentAgentPanel, ...(todosOn ? [todosTab] : []), ...panels.filter(panel => isStagePanel(panel, agentPanelIdSet, inLayout))],
    // oxlint-disable-next-line react/exhaustive-deps -- isStagePanel reads which tabs are small pictures
    [currentAgentPanel, todosOn, todosTab, panels, agentPanelIdSet, inLayout, minimized],
  );
  const tabPresentation = useCallback<PanelTabPresentationResolver>((panel) => {
    if (panel.id !== todosId) return undefined;
    return {
      icon: TODOS_TAB_ICON,
      badge: todosWaiting > 0 ? { count: todosWaiting, label: `${todosWaiting} waiting on you` } : undefined,
    };
  }, [todosId, todosWaiting]);
  const agentPanelId = agentPanel.id;
  // With no tab left but the conversation, the layout still holds To-dos beside it.
  const freshLayout = useCallback(
    () => withTodosTab(createSingleGroupLayout([agentPanelId], agentPanelId), todosId, agentPanelId),
    [agentPanelId, todosId],
  );
  // The panel events below outlive the render that subscribed them, so they read
  // the agent ids through a ref that the commit keeps current.
  const agentPanelIdsRef = useRef(agentPanelIdSet);
  useEffect(() => {
    agentPanelIdsRef.current = agentPanelIdSet;
  }, [agentPanelIdSet]);
  const persistTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingLayout = useRef<{ sessionId: string; layout: SessionPanelLayout; hostId: string | null | undefined } | null>(null);
  // Writes a debounced layout now. Leaving the Session flushes it, so the last
  // tab or split shown is never lost; an archived Session stays forgotten.
  const flushLayout = useCallback(() => {
    clearTimeout(persistTimer.current);
    const pending = pendingLayout.current;
    pendingLayout.current = null;
    if (!pending) return;
    const record = useOrchestrationSessionStore.getState().sessions.find(session => session.internalSessionId === pending.sessionId);
    if (record && isArchivedOrchestrationSession(record)) return;
    // The host keeps it as the last-used layout; this desktop keeps its own.
    panelApi.setLayout(pending.sessionId, pending.layout).catch(() => {});
    rememberPaneLayout(pending.hostId, pending.sessionId, pending.layout);
    rememberCachedLayout(pending.sessionId, pending.layout);
  }, []);
  const hostId = useConfigStore(state => state.config ? getActiveRemoteHostId(state.config.remoteDaemon) : undefined);
  // The host this Session's layout was loaded from, so writes land in its memory.
  const hostIdRef = useRef(hostId);
  useEffect(() => {
    hostIdRef.current = hostId;
  }, [hostId]);

  // Every layout change funnels through here: store, focus mirror, and a
  // debounced save so sash drags do not write per frame.
  const commitLayout = useCallback((next: SessionPanelLayout) => {
    const focusedGroupId = next.focusedGroupId && findGroup(next.root, next.focusedGroupId)
      ? next.focusedGroupId
      : primaryGroup(next.root).id;
    // Maximize (P4) holds while its group exists, keeps focus, and the groups
    // stay the same; a split, a drop or a close restores, as in a worktree Pane.
    // With one group left there is nothing to maximize over.
    let zoomedGroupId = next.root.type === 'split' && next.zoomedGroupId && findGroup(next.root, next.zoomedGroupId) ? next.zoomedGroupId : null;
    if (zoomedGroupId) {
      const previous = usePanelStore.getState().layouts[sessionId];
      const groupIds = (layout: SessionPanelLayout['root']): string => {
        const ids: string[] = [];
        const walk = (node: SessionPanelLayout['root']) => {
          if (node.type === 'group') ids.push(node.id);
          else node.children.forEach(walk);
        };
        walk(layout);
        return ids.join('|');
      };
      if (previous && groupIds(previous.root) !== groupIds(next.root)) zoomedGroupId = null;
      if (zoomedGroupId !== focusedGroupId) zoomedGroupId = null;
    }
    const repaired: SessionPanelLayout = { ...next, focusedGroupId, zoomedGroupId };
    const store = usePanelStore.getState();
    store.setLayout(sessionId, repaired);
    store.setFocusedGroup(sessionId, focusedGroupId);
    // A Session the cursor only passes over is shown as it was left, and nothing of it is saved (T-87).
    if (peekingRef.current) return;
    const focusedPanelId = findGroup(repaired.root, focusedGroupId)?.activePanelId;
    // To-dos has no panel record, so the host keeps the last real tab as the active one.
    if (focusedPanelId && focusedPanelId !== sessionTodosTabId(sessionId) && store.activePanels[sessionId] !== focusedPanelId) {
      store.setActivePanel(sessionId, focusedPanelId);
      void panelApi.setActivePanel(sessionId, focusedPanelId).catch(() => {});
    }
    clearTimeout(persistTimer.current);
    pendingLayout.current = { sessionId, layout: repaired, hostId: hostIdRef.current };
    persistTimer.current = setTimeout(flushLayout, 300);
  }, [sessionId, flushLayout]);
  const applyLayout = useCallback((next: SessionPanelLayout) => {
    // Closed, something new on the right opens it again.
    if (holdsSplit && !peekingRef.current && useHeldSplitStore.getState().open === false
      && opensRight(usePanelStore.getState().layouts[sessionId], next)) useHeldSplitStore.getState().setOpen(true);
    commitLayout(next);
  }, [sessionId, holdsSplit, commitLayout]);
  useEffect(() => flushLayout, [sessionId, flushLayout]);
  // A tab opened in or dropped on the placeholder lands in the split it draws.
  const withPlaceholderFor = useCallback((groupId: string | undefined, current: SessionPanelLayout | undefined) => (
    current && groupId === placeholderId ? showHeldSplit(current, true, useHeldSplitStore.getState().share, placeholderId) : current
  ), [placeholderId]);
  // Nothing chosen yet: the first split shown opens it, at its width.
  useEffect(() => {
    if (!holdsSplit || !loaded || heldOpen !== null) return;
    const opened = rightSplitShare(layout);
    if (opened === null) return;
    useHeldSplitStore.getState().setShare(opened);
    useHeldSplitStore.getState().setOpen(true);
  }, [holdsSplit, loaded, heldOpen, layout]);
  // Leaving the Session hands its tabs to the Session view cache, as they are now (T-87).
  useEffect(() => () => rememberCachedPanels(sessionId, usePanelStore.getState().panels[sessionId]), [sessionId]);

  // A layout effect: with the tabs and layout already held (the Session view cache), the
  // layout is placed in this commit, before the first paint.
  useLayoutEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setError(null);
    switchMark('panels:start', { sessionId });
    const place = (saved: ToolPanel[], stored: SessionPanelLayout | null) => {
      const live = usePanelStore.getState().panels[sessionId] ?? saved;
      // The Session moves to its chat a moment before the terminal closes; that terminal's slot is already the chat's.
      const replaced = live.find(panel => panel.id === agentPanelId)?.metadata?.replacesPanelId;
      const base = stored?.version === 1
        ? { ...stored, root: applyPanelReplacements(stored.root, live.filter(panel => panel.id !== replaced)) }
        : createSingleGroupLayout([agentPanelId], agentPanelId);
      const withTodos = withTodosTab(base, todosId, agentPanelId);
      const storedIds = layoutPanelIds(withTodos);
      const stage = live
        .filter(panel => isStagePanel(panel, agentPanelIdsRef.current, storedIds));
      // Agent pages this desktop has never placed (opened while it showed
      // something else) go beside the conversation, inactive; the effect below
      // brings forward those the agent asked to show.
      const splitIds = new Set<string>();
      for (const panel of stage) if (panel.metadata?.openPlacement === 'split' || panel.type === 'computer') splitIds.add(panel.id);
      // A layout saved when the Overview was a tab here drops it, and its split with it when it was alone.
      const reconciled = reconcile(withTodos, [agentPanelId, ...(todosId ? [todosId] : []), ...stage.map(panel => panel.id)], splitIds, agentPanelId).layout;
      // With Profiles on, a Session whose agent changed (Switch profile to the other agent, T-63) opens on its
      // new agent's tab, not on whatever took the old agent's place. Off, the layout is main's.
      const agentNew = isProfilesEnabled(useConfigStore.getState().config) && stored?.version === 1 && !layoutPanelIds(base).has(agentPanelId);
      // Closed, a page that arrived on the right while this Session was away opens it; otherwise focus stays in view.
      const arrived = [...splitIds].some(id => !storedIds.has(id));
      if (holdsSplit && arrived && !peekingRef.current && useHeldSplitStore.getState().open === false) useHeldSplitStore.getState().setOpen(true);
      const placed = agentNew ? activatePanelInLayout(reconciled, agentPanelId) : reconciled;
      commitLayout(holdsSplit && useHeldSplitStore.getState().open === false ? withoutRightFocus(placed) : placed);
      setLoaded(true);
      switchMark('panels:loaded', { sessionId });
    };
    const held = prefetchedRef.current;
    if (held) {
      usePanelStore.getState().setPanels(sessionId, held.panels);
      place(held.panels, held.remembered ?? held.layout);
    } else {
      void panelApi.loadPanelsForSession(sessionId).then(async saved => {
        if (cancelled) return;
        usePanelStore.getState().setPanels(sessionId, saved);
        // applyLayout below remembers whatever this desktop shows first.
        const remembered = await readPaneLayout(hostIdRef.current, sessionId);
        const stored = remembered ?? await panelApi.getLayout(sessionId);
        if (cancelled) return;
        place(saved, stored);
      }).catch(error => {
        if (!cancelled) setError(error instanceof Error ? error.message : 'Could not load Session tools');
      });
    }
    const events = window.electronAPI.events;
    const created = events.onPanelCreated(panel => {
      if (panel.sessionId !== sessionId) return;
      usePanelStore.getState().addPanel(panel);
      const current = usePanelStore.getState().layouts[sessionId];
      // Plain shells are the terminal dock unless the "+" menu placed them.
      if (!current || !isStagePanel(panel, agentPanelIdsRef.current, layoutPanelIds(current))) return;
      const focused = findGroup(current.root, current.focusedGroupId ?? '') ?? primaryGroup(current.root);
      // Agents open pages and files beside the conversation by default.
      // Another client's new tab never moves this one; activation requests do.
      const root = placeCreatedPanel(current.root, focused.id, panel, agentPanelId);
      if (root !== current.root) applyLayout({ ...current, root });
    });
    const updated = events.onPanelUpdated(panel => {
      if (panel.sessionId === sessionId) usePanelStore.getState().updatePanelState(panel);
    });
    // Queued until this visit's layout has loaded (the effect below applies it).
    const activation = events.onPanelActivationRequested(request => {
      if (request.sessionId === sessionId) usePanelStore.getState().requestActivation(request);
    });
    const deleted = events.onPanelDeleted(event => {
      if (event.sessionId !== sessionId) return;
      usePanelStore.getState().removePanel(sessionId, event.panelId);
      const current = usePanelStore.getState().layouts[sessionId];
      if (!current) return;
      const root = removePanelFromLayout(current.root, event.panelId);
      applyLayout(root ? { ...current, root } : freshLayout());
    });
    return () => {
      cancelled = true;
      created();
      updated();
      deleted();
      activation();
    };
  }, [sessionId, agentPanelId, todosId, freshLayout, applyLayout, commitLayout, holdsSplit, retry]);

  // Puts an agent's page on the right side and opens that side, which `applyLayout` does only for a new or focused tab.
  const showPages = useCallback((next: SessionPanelLayout) => {
    if (holdsSplit && rightSplit(next) && useHeldSplitStore.getState().open === false) useHeldSplitStore.getState().setOpen(true);
    commitLayout(next);
  }, [holdsSplit, commitLayout]);
  // Pages agents opened while this desktop showed something else, once the person is here rather than passing by.
  useLayoutEffect(() => {
    const store = usePanelStore.getState();
    const current = store.layouts[sessionId];
    if (!loaded || show.peeking || !current) return;
    const placed = layoutPanelIds(current);
    const next = showWaitingPages(current, (store.panels[sessionId] ?? []).filter(panel => placed.has(panel.id)), agentPanelId);
    if (next !== current) showPages(next);
  }, [loaded, show.peeking, sessionId, agentPanelId, showPages]);

  const activationRequest = usePanelStore(state => state.activationRequests[sessionId]);
  const dockId = terminal?.id;
  useEffect(() => {
    if (!activationRequest || !loaded) return;
    const store = usePanelStore.getState();
    store.clearActivationRequest(sessionId);
    const current = store.layouts[sessionId];
    // A Session link asks for the Overview, which is in the sidebar.
    if (activationRequest.panelId === sessionOverviewTabId(sessionId)) {
      setSidebarTab('overview');
      openSidebar();
      return;
    }
    // What was asked for is on the stage, which a maximized sidebar covers.
    showStage();
    // To-dos has no panel record.
    if (current && activationRequest.panelId === todosId) {
      applyLayout(activatePanelInLayout(withTodosTab(current, todosId, agentPanelId), todosId));
      return;
    }
    const panel = store.panels[sessionId]?.find(saved => saved.id === activationRequest.panelId);
    if (!current || !panel) return;
    if (panel.id === dockId) {
      setTerminalOpen(true);
      return;
    }
    // A plain shell beside the dock's gets a tab when asked for; it shows nowhere until then.
    const shell = panel.type === 'terminal' && !agentPanelIdsRef.current.has(panel.id);
    if (panel.id !== agentPanelId && !shell && !isStagePanel(panel, agentPanelIdsRef.current, layoutPanelIds(current))) return;
    if (activationRequest.placement === 'split') {
      showPages(showPageBeside(current, panel, agentPanelId));
      return;
    }
    const focused = findGroup(current.root, current.focusedGroupId ?? '') ?? primaryGroup(current.root);
    applyLayout(activatePanelInLayout({ ...current, root: addPanelToGroup(current.root, focused.id, panel.id) }, panel.id));
  }, [activationRequest, loaded, sessionId, agentPanelId, dockId, todosId, applyLayout, showPages, openSidebar, showStage]);

  // A computer's tab made a small picture leaves its split; clicked, it goes back where it was.
  const returning = useComputerScreens(state => state.returning);
  useEffect(() => {
    const current = usePanelStore.getState().layouts[sessionId];
    if (!loaded || !current) return;
    const leaving = Object.values(minimized).map(({ panel }) => panel.id).filter(id => layoutPanelIds(current).has(id));
    if (leaving.length > 0) {
      const root = leaving.reduce<PanelLayoutNode | null>((rest, id) => rest && removePanelFromLayout(rest, id), current.root);
      applyLayout(root ? { ...current, root } : freshLayout());
      return;
    }
    const back = Object.values(returning).find(({ panel }) => panel.sessionId === sessionId);
    if (!back) return;
    computerScreens.returned(back.panel.id);
    applyLayout(restorePanelToLayout(current, back.panel.id, back.layout));
  }, [minimized, returning, loaded, sessionId, applyLayout, freshLayout]);

  async function toggleTool(type: 'terminal' | 'explorer') {
    if (!loaded || creating.current) return;
    // A read-only computer shows the tools it has and opens none.
    if (isReadOnlyHost() && !(type === 'terminal' ? terminal : explorer)) return;
    creating.current = true;
    setError(null);
    try {
      if (!(type === 'terminal' ? terminal : explorer)) {
        const panel = await panelApi.createPanel({ sessionId, type, title: type === 'terminal' ? 'Terminal' : 'Files' });
        usePanelStore.getState().addPanel(panel);
      }
      if (type === 'terminal') keepTerminalOpen(!showTerminal);
      else { keepSidebarTab('files'); keepSidebarOpen(true); }
    } catch {
      setError('Could not open Session tool. Please try again.');
    } finally {
      creating.current = false;
    }
  }

  // Opens a tool from the "+" menu as a tab in `groupId` (default: the focused group).
  const addTool = useCallback(async (tool: SessionToolSpec, groupId?: string) => {
    setError(null);
    try {
      if (tool.type === 'notes') {
        const state = usePanelStore.getState();
        const current = state.layouts[sessionId];
        const existing = state.panels[sessionId]?.find(panel => panel.type === 'notes');
        if (current && existing && layoutPanelIds(current).has(existing.id)) {
          applyLayout(activatePanelInLayout(current, existing.id));
          return;
        }
      }
      if (tool.type === 'computer' && tool.computer) {
        const { installId } = tool.computer;
        rememberComputer(installId);
        computerScreens.picked(installId);
        const state = usePanelStore.getState();
        const existing = state.panels[sessionId]?.find(panel => computerOf(panel)?.installId === installId);
        if (existing && isMinimized(existing)) {
          computerScreens.restore(installId);
          return;
        }
        const panel = existing ?? await panelApi.createPanel({ sessionId, type: 'computer', title: tool.title, initialState: { customState: tool.computer } });
        if (!existing) usePanelStore.getState().addPanel(panel);
        const current = usePanelStore.getState().layouts[sessionId];
        if (!current) return;
        // Beside the chat, or in the split whose "+" was pressed. The keys stay where the person was typing.
        const side = !existing && groupId && groupId !== primaryGroup(current.root).id && findGroup(current.root, groupId);
        const root = existing ? current.root
          : side ? movePanel(addPanelToGroup(current.root, side.id, panel.id), panel.id, { groupId: side.id, index: side.panelIds.length })
          : showPanelInSplit(current.root, panel.id, agentPanelId);
        const shown = activatePanelInLayout({ ...current, root }, panel.id);
        applyLayout(shown);
        commitLayout({ ...shown, focusedGroupId: current.focusedGroupId });
        focusChatSoon();
        return;
      }
      let initialState: { customState: Pick<TerminalPanelState, 'initialCommand' | 'customResume'> } | undefined;
      if (tool.initialCommand) {
        const customState: Pick<TerminalPanelState, 'initialCommand' | 'customResume'> = { initialCommand: tool.initialCommand };
        if (tool.customResume !== undefined) customState.customResume = tool.customResume;
        initialState = { customState };
      }
      const panel = await panelApi.createPanel({ sessionId, type: tool.type, title: tool.title, initialState });
      usePanelStore.getState().addPanel(panel);
      const stored = usePanelStore.getState().layouts[sessionId];
      // The panel:created event may have put it in the focused group already: the placeholder takes it.
      const unplaced = stored && groupId === placeholderId ? { ...stored, root: removePanelFromLayout(stored.root, panel.id) ?? stored.root } : stored;
      const current = withPlaceholderFor(groupId, unplaced);
      if (!current) return;
      const target = (groupId && findGroup(current.root, groupId))
        || (current.focusedGroupId && findGroup(current.root, current.focusedGroupId))
        || primaryGroup(current.root);
      // The panel:created event may have inserted it inactive already.
      applyLayout(activatePanelInLayout({ ...current, root: addPanelToGroup(current.root, target.id, panel.id, { activate: true }) }, panel.id));
    } catch {
      setError('Could not open the tool. Please try again.');
    }
  }, [sessionId, placeholderId, applyLayout, commitLayout, withPlaceholderFor]);

  // What the open split shows in a Session with nothing on its right.
  const emptySide = useMemo(
    () => <SessionEmptySide sessionId={session.id} onAdd={tool => addTool(tool, placeholderId)} />,
    [session.id, addTool, placeholderId],
  );

  // The sidebar's To-dos open in the split's To-dos tab, put back beside the conversation if it was moved away.
  const showTodosTab = useCallback(() => {
    const current = usePanelStore.getState().layouts[sessionId];
    if (current && todosId) applyLayout(activatePanelInLayout(withTodosTab(current, todosId, agentPanelId), todosId));
  }, [sessionId, todosId, agentPanelId, applyLayout]);

  const inspectorTabButtons = useRef<Partial<Record<SessionInspectorTab, HTMLButtonElement | null>>>({});
  const selectSidebarTab = (tab: SessionInspectorTab) => {
    if (tab === 'files') void toggleTool('explorer');
    else keepSidebarTab(tab);
  };

  const closePanel = useCallback(async (panel: ToolPanel) => {
    if (panel.id === agentPanelId || panel.id === todosId) return;
    if (panel.type === 'terminal' && !await confirmTerminalClose(panel)) return;
    try {
      await panelApi.deletePanel(panel.id);
      usePanelStore.getState().removePanel(sessionId, panel.id);
      const current = usePanelStore.getState().layouts[sessionId];
      const root = current && removePanelFromLayout(current.root, panel.id);
      if (current) applyLayout(root ? { ...current, root } : freshLayout());
    } catch {
      setError('Could not close tab. Please try again.');
    }
  }, [sessionId, agentPanelId, todosId, freshLayout, applyLayout]);

  const approvalOpen = approval?.open ?? false;
  // An approval opens on the stage, which a maximized sidebar covers: the sidebar gives way in the same render.
  const [approvalWasOpen, setApprovalWasOpen] = useState(approvalOpen);
  if (approvalWasOpen !== approvalOpen) {
    setApprovalWasOpen(approvalOpen);
    if (approvalOpen) setAsideMaximized(false);
  }
  // A tile's approval is decided when it opens: over the split there was, or in a split of its own that ✕ collapses.
  const ownRight = rightSplit(layout);
  const [approvalMode, setApprovalMode] = useState<'over' | 'split' | null>(null);
  // Only once this visit's saved layout has loaded: opened from the sidebar count, the approval can
  // arrive before the Session's split does, and deciding then would open a third column (F-8).
  useLayoutEffect(() => {
    setApprovalMode(mode => (!approvalOpen ? null : !loaded ? mode : mode ?? (ownRight ? 'over' : 'split')));
  }, [approvalOpen, ownRight, loaded]);
  // The person closed the split under it: the column keeps its own.
  const tilePlacement = approvalMode === 'over' && !ownRight ? 'split' : approvalMode;
  // Elsewhere it lies over the shared split. Closed, the split opens for it, and ✕ closes it again.
  const placement = holdsSplit && approvalMode ? 'over' : tilePlacement;
  const borrowsSplit = holdsSplit && placement === 'over' && !heldOpen;
  // An approval in a split of its own comes out of the sidebar's room first, so the chat keeps its width.
  // When even the narrowest sidebar doesn't fit beside both, it waits, mounted, until the approval closes.
  // Beside the chat alone it waits only when no column fits at all.
  const { bounds: sidebarBounds, legacyMin: sidebarMin } = OUTER_PANEL_CONFIGS.worktreeInspector;
  const makesRoom = placement === 'split' || borrowsSplit;
  const sidebarRoom = makesRoom ? width - APPROVAL_SPLIT_MIN_PX : width;
  const sidebarWaits = !asideMaximized && sidebarBounds(sidebarRoom).cap < (makesRoom ? sidebarMin : 1);
  const showSidebar = sidebarVisible && !sidebarWaits;
  const filesResize = useOuterPanelResize({ config: OUTER_PANEL_CONFIGS.worktreeInspector, containerPx: sidebarRoom, enabled: showSidebar });
  if (maximizedForRoom && sidebarBounds(width).cap > 0) {
    setMaximizedForRoom(false);
    setAsideMaximized(false);
  }
  const sideOpen = holdsSplit ? borrowsSplit || heldOpen : null;
  const stageWidth = width - filesResize.renderedPx;
  // The divider takes a pixel of the approval's room.
  const share = borrowsSplit && stageWidth > 0 ? Math.min(0.9, Math.max(heldShare, (APPROVAL_SPLIT_MIN_PX + 1) / stageWidth)) : heldShare;
  const shownLayout = useMemo(() => layout && showHeldSplit(layout, sideOpen, share, placeholderId), [layout, sideOpen, share, placeholderId]);
  const right = rightSplit(shownLayout);
  const closeApproval = approval?.onClose;
  const toggleSplit = useCallback(() => {
    announceTerminalReflow();
    if (sideOpen) {
      useHeldSplitStore.getState().setOpen(false);
      if (approvalOpen) closeApproval?.();
      const current = usePanelStore.getState().layouts[sessionId];
      if (current) applyLayout({ ...withoutRightFocus(current), zoomedGroupId: null });
    } else {
      useHeldSplitStore.getState().setOpen(true);
    }
    // The toggle moves to another row as the split opens or closes; keyboard focus on it goes with it.
    if (document.activeElement?.closest('[data-split-toggle]')) {
      requestAnimationFrame(() => containerRef.current?.querySelector<HTMLElement>('[data-split-toggle]')?.focus());
    }
  }, [sideOpen, approvalOpen, closeApproval, sessionId, applyLayout]);
  // At the right end of the chat's tabs, so it is there open, closed and under an approval.
  const splitToggle = useMemo(() => (
    <button type="button" data-split-toggle aria-label={sideOpen ? 'Close split' : 'Open split'} title={sideOpen ? 'Close split' : 'Open split'} aria-expanded={Boolean(sideOpen)}
      className="ml-auto inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
      onClick={toggleSplit}><Columns2 className="h-4 w-4" aria-hidden="true" /></button>
  ), [sideOpen, toggleSplit]);
  const leftOfSplit = shownLayout?.root.type === 'split' && right ? shownLayout.root.children.at(sideOpen ? -2 : -1) : shownLayout?.root;
  const toggleGroupId = holdsSplit && leftOfSplit && !layout?.zoomedGroupId ? topRightGroup(leftOfSplit).id : null;
  const renderGroupAddTool = useCallback((groupId: string) => (
    <>
      <SessionAddToolMenu disabled={!loaded} onAdd={tool => { void addTool(tool, groupId); }} />
      {groupId === toggleGroupId && splitToggle}
    </>
  ), [loaded, addTool, toggleGroupId, splitToggle]);
  useEffect(() => {
    // A hidden Session measures 0 wide, which says nothing about its room.
    makeRoomForSidebar.current = sidebarWaits && width > 0 ? () => {
      closeApproval?.();
      if (sidebarBounds(width).cap > 0) return;
      setMaximizedForRoom(true);
      setAsideMaximized(true);
    } : null;
  }, [sidebarWaits, closeApproval, width, sidebarBounds]);
  const toggleSidebar = () => keepSidebarOpen(!showSidebar);

  const sidebarToggle = (
      <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded text-text-secondary hover:bg-surface-hover" disabled={!loaded}
        aria-label={showSidebar ? 'Hide details' : 'Show details'}
        title={showSidebar ? 'Hide details' : 'Show details'}
        aria-expanded={showSidebar}
        onClick={toggleSidebar}><PanelRight className="h-4 w-4" aria-hidden="true" /></button>
  );
  const selectPanel = useCallback((groupId: string, panel: ToolPanel) => {
    const current = usePanelStore.getState().layouts[sessionId];
    if (current) applyLayout({ ...activatePanelInLayout(current, panel.id), focusedGroupId: groupId });
  }, [sessionId, applyLayout]);
  const focusGroup = useCallback((groupId: string) => {
    const current = usePanelStore.getState().layouts[sessionId];
    if (current && groupId !== placeholderId && current.focusedGroupId !== groupId) applyLayout({ ...current, focusedGroupId: groupId });
  }, [sessionId, placeholderId, applyLayout]);
  const resizeSplit = useCallback((splitNodeId: string, sizes: number[]) => {
    const current = usePanelStore.getState().layouts[sessionId];
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const own = splitNodeId === HELD_SPLIT_ID || (rightSplit(current) && current?.root.id === splitNodeId);
    // The right split's sash sets the width every Session's split is held at.
    if (holdsSplit && sideOpen && total > 0 && own) useHeldSplitStore.getState().setShare((sizes.at(-1) ?? 0) / total);
    // Closed, the columns on screen are resized and the undrawn right split keeps its share.
    const undrawn = holdsSplit && sideOpen === false && own && total > 0 ? rightSplitShare(current) : null;
    const root = current && updateSizes(current.root, splitNodeId,
      undrawn === null ? sizes : [...sizes.map(size => (size / total) * (1 - undrawn)), undrawn]);
    if (current && root !== current.root) applyLayout({ ...current, root });
  }, [sessionId, holdsSplit, sideOpen, applyLayout]);
  const handleClose = useCallback((panel: ToolPanel) => { void closePanel(panel); }, [closePanel]);
  // The To-dos tab's content portals into a host its group draws, so a new list from
  // the parent repaints only the To-dos, never the split's terminals.
  const [todosHost, setTodosHost] = useState<HTMLDivElement | null>(null);
  const renderPanelContent = useCallback((panel: ToolPanel) => {
    if (panel.id === todosId) return <div ref={setTodosHost} className="h-full" />;
    return undefined;
  }, [todosId]);
  // A portal's events bubble through this component, not the group around it, so a click in To-dos focuses its group here.
  const focusGroupOf = useCallback((panelId: string) => {
    const current = usePanelStore.getState().layouts[sessionId];
    const group = current && findGroupContainingPanel(current.root, panelId);
    if (group) focusGroup(group.id);
  }, [sessionId, focusGroup]);
  const focusTodosGroup = useCallback(() => { if (todosId) focusGroupOf(todosId); }, [focusGroupOf, todosId]);

  // Maximize (P4): the split takes the Session's stage, and a tiled Session's
  // tile takes the window, so a chat fills the whole main area. Restoring
  // undoes both. A single, untiled Session has nothing to grow over.
  const zoomedGroupId = layout?.zoomedGroupId ?? null;
  const maximized = Boolean(zoomedGroupId) || tileMaximized;
  const canZoom = layout?.root.type === 'split' && shownLayout?.root.type === 'split';
  const toggleMaximize = useCallback((groupId?: string) => {
    const current = usePanelStore.getState().layouts[sessionId];
    if (!current) return;
    announceTerminalReflow();
    if (current.zoomedGroupId || tileMaximized) {
      if (current.zoomedGroupId) applyLayout({ ...current, zoomedGroupId: null });
      if (tileMaximized) onToggleTileMaximize?.();
      return;
    }
    const target = groupId ?? current.focusedGroupId ?? primaryGroup(current.root).id;
    if (canZoom) applyLayout({ ...current, focusedGroupId: target, zoomedGroupId: target });
    onToggleTileMaximize?.();
  }, [sessionId, canZoom, applyLayout, tileMaximized, onToggleTileMaximize]);
  const canMaximize = canZoom || Boolean(onToggleTileMaximize) || maximized;
  const stageRef = useRef<HTMLDivElement>(null);
  useRegionActions(stageRef, { toggleMaximize: canMaximize ? () => toggleMaximize() : undefined });
  // Maximized, the Session's sidebar spreads over the splits: an expanded tab collapses (K-1).
  useCollapseWhenMaximized(asideMaximized);
  const asideRef = useRef<HTMLElement>(null);
  useRegionActions(asideRef, {
    toggleMaximize: () => setAsideMaximized(value => !value),
    minimize: () => keepSidebarOpen(false),
  });
  const terminalRegionRef = useRef<HTMLDivElement>(null);
  useRegionActions(terminalRegionRef, { minimize: () => keepTerminalOpen(false) });

  // The focused tile answers the window's tab, split, terminal and right-panel
  // keys (SessionView routes them here while a Session is shown, P3).
  const latestTools = useRef({ toggleTool, addTool, tabs, toggleSidebar, toggleSplit });
  useEffect(() => { latestTools.current = { toggleTool, addTool, tabs, toggleSidebar, toggleSplit }; });
  useEffect(() => {
    if (!focusWithin || !loaded) return;
    const owner = Symbol(`session-${sessionId}`);
    const focusedGroup = () => {
      const current = usePanelStore.getState().layouts[sessionId];
      if (!current) return null;
      return { current, group: findGroup(current.root, current.focusedGroupId ?? '') ?? primaryGroup(current.root) };
    };
    const groupTabs = () => {
      const focused = focusedGroup();
      if (!focused) return [];
      const byId = new Map(latestTools.current.tabs.map(panel => [panel.id, panel]));
      return focused.group.panelIds.map(id => byId.get(id)).filter((panel): panel is ToolPanel => Boolean(panel));
    };
    const activePanel = () => {
      const focused = focusedGroup();
      return groupTabs().find(panel => panel.id === focused?.group.activePanelId) ?? null;
    };
    // While the approval column has focus, the tab keys walk its tabs instead of a split's (D-336).
    const column = () => focusedApprovalColumn(containerRef.current);
    const actions: ProjectViewActions = {
      toggleDetail: () => latestTools.current.toggleSidebar(),
      showInspector: () => { void latestTools.current.toggleTool('explorer'); },
      addTerminal: () => { void latestTools.current.addTool({ type: 'terminal', title: 'Terminal' }); },
      tabCount: () => {
        const approvals = column();
        return approvals ? approvalColumnTabCount(approvals) : groupTabs().length;
      },
      selectTab: (index) => {
        const approvals = column();
        if (approvals) { showApprovalColumnTab(approvals, () => index); return; }
        const focused = focusedGroup();
        const panel = groupTabs()[index];
        if (focused && panel) selectPanel(focused.group.id, panel);
      },
      cycleTab: (direction) => {
        const approvals = column();
        if (approvals) { showApprovalColumnTab(approvals, (current, count) => cycleIndex(current, count, direction)); return; }
        const focused = focusedGroup();
        const panels = groupTabs();
        const index = cycleIndex(panels.findIndex(panel => panel.id === focused?.group.activePanelId), panels.length, direction);
        if (focused && index !== -1) selectPanel(focused.group.id, panels[index]);
      },
      canCloseActiveTab: () => Boolean(activePanel()) && activePanel()?.id !== agentPanelId && activePanel()?.metadata.permanent !== true,
      closeActiveTab: () => { const panel = activePanel(); if (panel) handleClose(panel); },
      canSplit: () => {
        const focused = focusedGroup();
        return Boolean(focused && focused.group.panelIds.length >= 2 && focused.group.activePanelId);
      },
      split: (direction) => {
        const focused = focusedGroup();
        const moving = focused?.group.activePanelId;
        if (!focused || !moving || focused.group.panelIds.length < 2) return;
        const root = splitGroup(focused.current.root, focused.group.id, moving, direction, true);
        applyLayout({ ...focused.current, root, focusedGroupId: findGroupContainingPanel(root, moving)?.id ?? focused.current.focusedGroupId });
      },
      toggleTerminal: () => { void latestTools.current.toggleTool('terminal'); },
      toggleSplit: holdsSplit ? () => latestTools.current.toggleSplit() : undefined,
    };
    const bridge = useProjectViewActionsStore.getState();
    bridge.setSessionActions(owner, actions);
    return () => useProjectViewActionsStore.getState().setSessionActions(owner, null);
  }, [focusWithin, loaded, sessionId, agentPanelId, selectPanel, handleClose, applyLayout, holdsSplit]);

  // Tab drag and drop, the same gesture as a worktree Pane: a group's centre
  // takes the tab, an edge splits, a strip slot inserts. The state is local to
  // this mounted Session, so a tiled neighbour never offers itself as a target.
  const [draggedPanelId, setDraggedPanelId] = useState<string | null>(null);
  const [dropZones, setDropZones] = useState<Map<string, DropZone | null>>(new Map());
  const endTabDrag = useCallback(() => {
    setDraggedPanelId(null);
    setDropZones(new Map());
  }, []);
  const handleDropZoneChange = useCallback((groupId: string, zone: DropZone | null) => {
    setDropZones(prev => {
      const next = new Map(prev);
      if (zone === null) next.delete(groupId);
      else next.set(groupId, zone);
      return next;
    });
  }, []);
  const handleDropTab = useCallback((groupId: string, zone: DropZone) => {
    const current = withPlaceholderFor(groupId, usePanelStore.getState().layouts[sessionId]);
    endTabDrag();
    if (!current || !draggedPanelId) return;
    const source = findGroupContainingPanel(current.root, draggedPanelId);
    // Its own centre, or a group's only tab onto that group, changes nothing.
    if (source?.id === groupId && (zone === 'center' || source.panelIds.length === 1)) return;
    const root = zone === 'center'
      ? movePanel(current.root, draggedPanelId, { groupId, index: findGroup(current.root, groupId)?.panelIds.length ?? 0 })
      : movePanel(current.root, draggedPanelId, { groupId, edge: zone });
    applyLayout({ ...current, root });
  }, [sessionId, draggedPanelId, withPlaceholderFor, applyLayout, endTabDrag]);
  const handleStripDrop = useCallback((groupId: string, panelId: string, insertIndex: number) => {
    const current = withPlaceholderFor(groupId, usePanelStore.getState().layouts[sessionId]);
    endTabDrag();
    if (current) applyLayout({ ...current, root: movePanel(current.root, panelId, { groupId, index: insertIndex }) });
  }, [sessionId, withPlaceholderFor, applyLayout, endTabDrag]);
  // A single group keeps its tabs in the workspace toolbar, directly under the
  // title bar. Once split, every group owns a strip — the agent tab included —
  // so all tab strips sit on one row and the toolbar row goes away.
  const isSplit = shownLayout?.root.type === 'split';
  const primary = shownLayout ? primaryGroup(shownLayout.root) : null;
  const primaryTabs = primary
    ? primary.panelIds.map(id => tabs.find(panel => panel.id === id)).filter((panel): panel is ToolPanel => !!panel)
    : [currentAgentPanel];
  const tabStrip = (
    <div data-testid="session-workspace-tabs" className="flex min-w-0 items-center">
      <PanelTabStrip panels={primaryTabs} activePanelId={primary?.activePanelId ?? agentPanelId} idNamespace={`session-${sessionId}`}
        alwaysShowClose isFocused={focusWithin} quietFocus
        onPanelSelect={panel => { if (primary) selectPanel(primary.id, panel); }}
        onPanelClose={handleClose}
        onDragStart={setDraggedPanelId} onDragEnd={endTabDrag}
        onStripDrop={(panelId, index) => {
          if (primary) handleStripDrop(primary.id, panelId, subsetInsertIndex(primary.panelIds, primaryTabs.map(panel => panel.id), index));
        }}
        isTabDragging={draggedPanelId !== null} draggedPanelId={draggedPanelId} getPanelTabPresentation={tabPresentation} />
    </div>
  );
  const titleBarActions = (
    <>
      {toolbarActions}
      {sidebarToggle}
    </>
  );

  // The column is a focus stop of its own (data-focus-region="approvals"); while it has focus, its
  // active tab carries the accent and the chat's dims, as a split's would (D-249, D-335).
  const approvalFocused = useFocusRegionStore(state => state.region === 'approvals') && focusWithin;
  // The column going away (✕, Esc on ✕, an answer) with focus in it would leave focus on nothing: it goes to the chat.
  useLeaveOnClose(approvalOpen, focusWithin, leaveApprovalColumn);
  // It covers the right split's groups, found by id on the stage, and follows them as they resize.
  const rightGroupKey = useMemo(() => (right ? groupsIn(right).map(group => group.id).join('|') : ''), [right]);
  const rightGroups = useCallback((stage: HTMLElement) => (rightGroupKey ? rightGroupKey.split('|') : []).flatMap(id => {
    const element = stage.querySelector(`[data-panel-group-id="${CSS.escape(id)}"]`);
    return element ? [element] : [];
  }), [rightGroupKey]);
  // ✕ names what the split shows underneath.
  const underneath = useMemo(() => {
    if (!right) return undefined;
    const groups = groupsIn(right);
    const group = groups.find(candidate => candidate.id === layout?.focusedGroupId) ?? groups[0];
    return tabs.find(panel => panel.id === group?.activePanelId)?.title;
  }, [right, layout?.focusedGroupId, tabs]);

  if (!loaded) {
    return <div ref={containerRef} className="flex min-w-0 min-h-0 flex-1 flex-col overflow-hidden">
      {!error ? <SessionWorkspaceSkeleton name="Session tools" tabTitle={agentPanel.title} agentPanelId={agentPanel.id} chain={sessionId}
        layout={shownLayout ?? showHeldSplit(createSingleGroupLayout([agentPanel.id], agentPanel.id), sideOpen, share, placeholderId)}
        panels={panels} chromeInline={Boolean(chromeInline)} /> : <div className="p-6 text-text-secondary"><p role="alert">{error}</p>
        <button type="button" className="mt-3 rounded bg-surface-secondary px-3 py-2 text-text-primary" onClick={() => { setError(null); setRetry(value => value + 1); }}>Retry</button>
      </div>}
    </div>;
  }

  return (
    <div ref={containerRef} className="flex min-w-0 min-h-0 flex-1 flex-col overflow-hidden">
      {trailingSlot && createPortal(titleBarActions, trailingSlot)}
      {todosHost && createPortal(<div data-testid="session-todos" className="h-full" onMouseDownCapture={focusTodosGroup} onFocusCapture={focusTodosGroup}>{todosContent}</div>, todosHost)}
      {(!isSplit || !trailingSlot) && <div className="session-tab-bar flex min-h-[38px] items-center bg-column">
        <div className="flex min-w-0 flex-1 items-center overflow-hidden pr-2">
          {!isSplit && tabStrip}
          {!isSplit && <SessionAddToolMenu disabled={!loaded} onAdd={tool => { void addTool(tool); }} />}
          {!isSplit && toggleGroupId && splitToggle}
        </div>
        {!isSplit && maximized && <RestoreRegionButton className="mr-1" onRestore={() => toggleMaximize()} />}
        {!trailingSlot && titleBarActions}
      </div>}
      {error && <p role="alert" className="px-3 py-1 text-xs text-status-error">{error}</p>}
      <div className="relative flex min-h-0 flex-1 overflow-hidden" data-expand-stage>
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden" inert={asideMaximized ? true : undefined}>
          <div ref={stageRef} data-focus-region="main" className="relative min-h-0 flex-1">
            {stageUnderlay && (isSplit || primary?.activePanelId === agentPanelId) && <div className="absolute inset-0 flex">
              <SessionStageSkeleton layout={shownLayout} panels={panels} agentPanelId={agentPanelId} chain={sessionId} />
            </div>}
            {stageNotice}
            {approval && (
              <SplitApprovalOverlay open={placement === 'over' && rightGroupKey !== ''} baseRef={stageRef} targets={rightGroups} targetsKey={rightGroupKey}
                underneath={underneath} testId="session-approval-overlay">
                {closeLabel => approval.render(borrowsSplit ? 'Close split' : closeLabel, approval.onClose, approvalFocused)}
              </SplitApprovalOverlay>
            )}
            {shownLayout && <SplitLayout layout={shownLayout} panels={tabs} focusedGroupId={focusWithin ? shownLayout.focusedGroupId ?? primaryGroup(shownLayout.root).id : ''}
              hidden={hidden} onToggleMaximize={toggleMaximize}
              isMainRepo={false} onSizesChange={resizeSplit} onPanelSelect={selectPanel} onPanelClose={handleClose}
              onFocusGroup={focusGroup} alwaysShowClose keepPermanentTabsInGroups
              renderAddTool={renderGroupAddTool} emptyState={emptySide}
              isTabDragging={draggedPanelId !== null} draggedPanelId={draggedPanelId} dropZones={dropZones}
              onDropZoneChange={handleDropZoneChange} onDropTab={handleDropTab} onDragStart={setDraggedPanelId}
              onDragEnd={endTabDrag} onStripDrop={handleStripDrop}
              renderPanelContent={renderPanelContent} getPanelTabPresentation={tabPresentation} />}
          </div>
          <div ref={terminalRegionRef} data-focus-region="terminal" data-region-open={showTerminal && Boolean(terminal)} className="flex flex-shrink-0 flex-col border-t border-border-primary" style={{ height: showTerminal ? '35%' : 32 }}>
            <button type="button" disabled={!loaded} aria-label={showTerminal ? 'Collapse terminal' : 'Expand terminal'}
              aria-expanded={showTerminal} onClick={() => { void toggleTool('terminal'); }}
              className="flex h-8 flex-shrink-0 items-center gap-2 px-3 text-xs text-text-secondary hover:bg-surface-hover">
              {showTerminal ? <ChevronDown className="h-3.5 w-3.5 text-text-tertiary" /> : <ChevronUp className="h-3.5 w-3.5 text-text-tertiary" />}
              <Terminal className="h-3.5 w-3.5 text-text-tertiary" />
              <span className="text-[11px] font-medium uppercase tracking-wider">Terminal</span>
            </button>
            {terminal && <div className="relative min-h-0 flex-1" style={{ display: showTerminal ? 'block' : 'none' }}>
              <PanelContainer panel={terminal} isActive={showTerminal && !hidden} autoFocus={false} />
            </div>}
          </div>
        </div>
        {approval && placement === 'split' && (
          <div className="flex min-h-0 flex-shrink-0 flex-col border-l border-[var(--separator-border)]" data-testid="session-approval-split"
            // Half of what the sidebar leaves, so the chat keeps the other half.
            style={{ width: `calc((100% - ${filesResize.renderedPx}px) / 2)`, minWidth: APPROVAL_SPLIT_MIN_PX }} data-focus-region="approvals" onKeyDown={event => escapeApprovalColumn(event)}>
            {approval.render('Close split', approval.onClose, approvalFocused)}
          </div>
        )}
        {sidebarVisible && <aside ref={asideRef} data-focus-region="right-panel" data-expand-keep aria-label={`Session ${SESSION_INSPECTOR_LABELS[shownSidebarTab].toLowerCase()}`}
          // Maximized, it covers the stage and terminal, which keep their size underneath (P4).
          className={asideMaximized
            ? 'absolute inset-0 z-20 flex min-w-0 flex-col bg-column'
            : cn('relative min-w-0 flex-shrink-0 flex-col border-l border-border-primary bg-column', sidebarWaits ? 'hidden' : 'flex')}
          style={asideMaximized ? undefined : { width: filesResize.renderedPx }}>
          {!asideMaximized && <OuterResizeSeparator label="Resize Session sidebar" orientation="vertical" value={filesResize.effectivePx}
            minimum={filesResize.floor} maximum={filesResize.cap} {...filesResize.separatorHandlers} />}
          <div role="tablist" aria-label="Session inspector" className={INSPECTOR_TAB_ROW}>
            {inspectorTabs.map(tab => (
              <button key={tab} ref={button => { inspectorTabButtons.current[tab] = button; }} type="button" role="tab" aria-selected={shownSidebarTab === tab}
                aria-label={tab === 'todos' && todosWaiting > 0 ? `To-dos, ${todosWaiting} waiting on you` : SESSION_INSPECTOR_LABELS[tab]}
                onClick={() => selectSidebarTab(tab)}
                onKeyDown={event => {
                  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
                  event.preventDefault();
                  const index = inspectorTabs.indexOf(tab);
                  const offset = event.key === 'ArrowRight' ? 1 : inspectorTabs.length - 1;
                  const next = inspectorTabs[(index + offset) % inspectorTabs.length];
                  selectSidebarTab(next);
                  // Focus follows the selection, so the next press moves on from there.
                  inspectorTabButtons.current[next]?.focus();
                }}
                // By content, not equal shares: four names fit the narrowest sidebar.
                className={cn(inspectorTabClass(shownSidebarTab === tab), 'flex-auto px-1')}>
                <span className="truncate">{SESSION_INSPECTOR_LABELS[tab]}</span>
                {tab === 'todos' && todosWaiting > 0 && (
                  <span aria-hidden="true" className="inline-flex h-4 min-w-4 flex-shrink-0 items-center justify-center rounded-full bg-status-warning px-1 text-[10px] font-semibold tabular-nums text-text-on-status-warning">{todosWaiting}</span>
                )}
              </button>
            ))}
            {asideMaximized && <RestoreRegionButton className="my-0.5 ml-1 h-7" onRestore={() => setAsideMaximized(false)} />}
          </div>
          <div className="relative min-h-0 flex-1 overflow-y-auto">
            {/* Mounted while the sidebar is open, so another tab keeps a half-typed name and the status page as they were. */}
            <div data-testid="session-overview" className="h-full" hidden={shownSidebarTab !== 'overview'}>{overviewContent(showStage)}</div>
            {shownSidebarTab === 'files' && explorer && <PanelContainer panel={explorer} isActive />}
            {shownSidebarTab === 'changes' && changesContent}
            {shownSidebarTab === 'todos' && sidebarTodosContent?.(showTodosTab)}
          </div>
        </aside>}
      </div>
    </div>
  );
}
