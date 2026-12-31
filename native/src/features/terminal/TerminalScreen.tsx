import { useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { router, Stack, useIsFocused, useLocalSearchParams, useNavigation } from 'expo-router';
import { use, useEffect, useEffectEvent, useRef, useState, type Dispatch, type ReactElement, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { Alert, BackHandler, Keyboard, Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PaneError } from '@shared/paneError';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { OrchestrationSessionView } from '@shared/types/orchestrationSession';
import { pausedMarkOf, type BrowserPanelState, type EditorPanelState, type PanelActivationRequest, type SessionPanelLayout, type TerminalPanelState, type ToolPanel } from '@shared/types/panels';
import { offersViewLive, streamChoices, viewLive } from '@shared/utils/streamChoice';
import type { RemotePwaAffordances } from '@shared/types/remoteDaemon';
import { dictationForTerminal } from '@shared/voice/dictationMic';

import type { ReceivedContent } from '../../../modules/pane-content';

import { useDaemon, useInvokeMutation, useInvokeQuery, useReadOnlyHost } from '@/daemon';
import { useTheme } from '@/theme';
import { BottomGap, EmptyState, ErrorState, failureHaptic, Icon, KeyboardAvoider, LatestButton, pageStyle, SkeletonSwap, Text, toastFailure } from '@/ui';
import { KeepsSidebar, useSidebarInset } from '@/features/layout/BesideColumn';
import { FloatTop, SwitchSpace } from '@/features/layout/floating';
import { usePageFull } from '@/features/browser/pageFull';
import { DuoTabHead } from '@/features/duo/DuoTabHead';
import { DUO_LEFT } from '@/features/duo/duoLayout';
import { closeTabBeside, openTabBeside } from '@/features/duo/duoSteps';
import { useDuo, useRightTab } from '@/features/duo/duoStore';
import { LandingWidth, useAvoidsKeyboard, useWideLayout } from '@/features/layout/wideLayout';
import { columnWidth, RAIL_WIDTH } from '@/features/layout/windowRule';

import { AnsweringProvider } from '../approvals/Answering';
import { SessionApprovalMentions } from '../approvals/ApprovalMentions';
import { SessionApprovalsTab } from '../approvals/SessionApprovalsTab';
import { SessionApprovalsPill } from '../approvals/SessionApprovalsPill';
import { BrowserTab } from '../browser/BrowserTab';
import { DeviceTab } from '../device/DeviceTab';
import { DiffEditorTab, DiffTab } from '../diff/DiffTab';
import { ExplorerTab } from '../files/ExplorerTab';
import { FileViewer } from '../files/FileViewer';
import { isDemoProfile } from '../demo/demoHost';
import { explainDemoLimit } from '../demo/explainDemoLimit';
import { composerDraftStore, draftKey } from '../composer/composerDrafts';
import { useComposerDraft } from '../composer/useComposerDraft';
import { perfMark } from '../perf/perfMarks';
import { useJourneyMark, useLiveMarks, useScreenJourney } from '../perf/usePerfMarks';
import { Dimmed } from '../hosts/ConnectionStatus';
import { useAffordances } from '../hosts/hostSettings';
import { useConnectionPresence } from '../hosts/useConnectionPresence';
import { clearPaneNotifications } from '../notifications/device';
import { LogsTab } from '../runScript/LogsTab';
import { useOpenedOnPhone } from '../home/useOpenedOnPhone';
import { othersOwnBack, useOwnsBack } from '../app/backOwner';
import { waitingTabs } from '../panes/agentStatus';
import { useAgentStatuses, useMarkPaneSeen } from '../panes/hooks';
import { hasUnseenFinish } from '../panes/agentStatus';
import { SessionOverviewTab } from '../sessionBoard/SessionOverviewTab';
import { SessionFilesTab } from '../sessionFiles/SessionFilesTab';
import { useSessionFiles, useSessionFilesLive } from '../sessionFiles/hooks';
import { panelListArgs } from '../sessions/sessionAhead';
import type { SessionSegment } from '../sessions/sessionHeader';
import { pageToShow, sessionPages } from '../sessions/sessionPages';
import { SessionTopBar, useSessionTop } from '../sessions/SessionTopBar';
import { ShortcutsSheet } from '../shortcuts/ShortcutsSheet';
import { PlaceholderTab } from '../tabs/PlaceholderTab';
import { ChatTabBody } from '../chatTab/ChatTabBody';
import { copyLastReply } from '../chatTab/messageMenu';
import { chatTabViewerFor } from '../chatTab/useChatTab';
import { LinkPane, useOpenLink } from '../links/LinkPane';
import { ContentReceiver } from '../receive/ContentReceiver';
import { discardReceived, newReceivedFile } from '../receive/discard';
import { ANY_FILE, plainSharedText } from '../receive/received';
import { ShareDestination, useTakeShare } from '../receive/useTakeShare';
import { AttachSheet } from '../upload/AttachSheet';
import { toPickedFile } from '../upload/pickFiles';
import { UploadReceipts } from '../upload/UploadReceipts';
import { useUploads, type UploadTarget } from '../upload/useUploads';
import { dictationMaySend, joinDictation } from '../voice/dictationRules';
import { useVoiceDictation } from '../voice/useVoiceDictation';
import { VoiceAudio } from '../voice/VoiceAudio';
import { DictationSheets, useDictationSheets, VoiceSavedNotice } from '../voice/DictationSheets';
import { VoiceMessage } from '../voice/VoiceMessage';
import { ColumnActive } from '../controller/focusContext';
import { requestChatSettings } from '../chatTab/chatSettingsRequest';
import type { StripMenuItem } from '../layout/StripMenuLayer';
import { Focusable } from '../controller/Focusable';
import { KeyPad } from '../controller/KeyPad';
import { rumbleOnConfirm } from '../controller/rumble';
import { useControllerActions } from '../controller/useControllerActions';
import { CopySheet } from './CopySheet';
import { controllerLayout } from './controllerLayout';
import { useControllerShown } from './controllerPreference';
import { FloatingController } from './FloatingController';
import { KEYS } from './keys';
import { followsHost, isOwnTab, overviewSessionId, phoneTab, pickPanel, sessionApprovalsPanel, sessionFilesPanel, sessionFilesTabId, sessionWorkspacePanels, stripPanels, tabView } from './panels';
import { offerClose, PanelTabs, TAB_TYPES, type LeadingTab, type TabMenuAction } from './PanelTabs';
import { PausedTerminal } from './PausedTerminal';
import { RefitVeil } from './RefitVeil';
import { tabSwitchRefused } from './tabSwitchFailure';
import { ERR_TERMINAL_SIZE_UNANSWERED } from './terminalSession';
import { besideOwnTab, closeBeside, expandSide, focusedTab, followOpen, openBeside, pickLeft, selectTab, sidePanelFocus, sidePanelView, splitColumns, splitFits, splitFromLayout, type Column, type SplitState } from './sessionSplit';
import { useSidePanel } from './sidePanelPreference';
import { comeBackOn } from './lastTabs';
import { useLastTabs } from './useLastTabs';
import { TerminalInputBar } from './TerminalInputBar';
import { KeptScreen, PanelTabsSkeleton, TerminalSkeleton } from './TerminalSkeletons';
import { TerminalTopBar } from './TerminalTopBar';
import { TerminalTouchSurface } from './TerminalTouchSurface';
import { TerminalWebView } from './TerminalWebView';
import { useTerminal } from './useTerminal';

/** A terminal tab running an agent, not a plain shell. */
function isAgentTerminal(panel: ToolPanel): boolean {
  // SAFETY: a terminal tab's custom state is a TerminalPanelState.
  return (panel.state.customState as TerminalPanelState | undefined)?.isCliPanel === true;
}

const KEY_NOT_SENT = 'Key not sent: the computer did not answer. Press it again when connected.';

/** Room for the Duo's sidebar button (a 44 pt round button, 8 pt from the edge) at the top left. */
const DUO_SIDEBAR_BUTTON = 52;

const PANEL_EVENTS = ['panel:created', 'panel:updated', 'panel:deleted', 'panel:activeChanged', 'panel:layoutChanged'];

/**
 * A pane's tabs, laid out like the web app on a phone: the host bar and tabs
 * on top, then the open tab. A terminal shows xterm with the composer box
 * below; other tabs get a view for their type. With a `session`, it shows
 * that Session's workspace pane, its agent chat first: on a phone with no bar over it, under floating
 * controls (`SessionTopBar`: Chat, its pages, Approvals, Files and a menu with the rest), and beside
 * the docked Home in the strip, Files among its tabs, with its waiting approvals a tap away in the top
 * bar. The approval screen passes its own
 * `topBar` and its own tabs (`leading`), which open first; beside the docked
 * Home, where two columns fit, its tab shows on the right of the chat. On a
 * phone's width that tab shows alone.
 */
export function TerminalScreen({ paneId, session, topBar, leading }: {
  paneId: string;
  session?: OrchestrationSessionView;
  /** Replaces the host bar. */
  topBar?: ReactNode;
  leading?: OwnTab;
}) {
  // The split lives in the route, so a fold that recreates the app reopens it as it was: `beside` is
  // the right tab ('' for none), `focus` the focused side, `mirrored` the desktop split last shown.
  const route = useLocalSearchParams<{ panelId?: string; beside?: string; focus?: string; mirrored?: string }>();
  const { mirrored } = route;
  const avoidsKeyboard = useAvoidsKeyboard();
  // This screen's own params: effects below run before the navigator is ready, and while another screen has focus.
  const navigation = useNavigation<{ setParams(params: { panelId?: string; beside?: string; focus?: string; mirrored?: string }): void }>();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { client, profile } = useDaemon();
  // Opened with no tab named (a row on Home, say), it comes back on the tabs this phone last showed here.
  // One that is gone since shows what a first visit would: a Session's chat, or a Pane's tab in front on the desktop.
  const screenId = session?.session.id ?? paneId;
  const statuses = useAgentStatuses();
  const [lastTabs] = useState(() => comeBackOn(useLastTabs.getState().last[profile.id]?.[screenId], statuses.data ? waitingTabs(statuses.data, paneId) : []));
  const kept = leading || route.panelId ? undefined : lastTabs;
  const { panelId, beside, focus } = kept ? { panelId: kept.left, beside: kept.right ?? '', focus: kept.focus } : route;
  const readOnly = useReadOnlyHost();
  const [terminalPans, setTerminalPans] = useState(false);
  const { presence, live } = useConnectionPresence();
  const queryClient = useQueryClient();

  const pane = useInvokeQuery<{ name: string }>('sessions:get', [paneId], { enabled: !session });
  // Chat tabs are listed only for clients that say they understand them.
  const panelList = useInvokeQuery<ToolPanel[]>('panels:list', panelListArgs(paneId));
  // A Session's first visit opens on its agent chat, wherever the desktop left the workspace.
  const hostActive = useInvokeQuery<ToolPanel | null>('panels:getActive', [paneId], { enabled: !session });
  const affordances = useAffordances();
  const setActive = useInvokeMutation<[string, string]>('panels:set-active');
  const deletePanel = useInvokeMutation<[string]>('panels:delete', { invalidates: ['panels:list', 'panels:getActive'] });
  // The desktop's split, which a wide phone mirrors; the phone never writes it.
  const hostLayout = useInvokeQuery<SessionPanelLayout | null>('panels:get-layout', [paneId], { enabled: !leading });
  const wide = useWideLayout(state => state.wide);
  // On a phone's width a screen's own tab shows alone, with no tabs to pick: the same tree as beside
  // the docked Home, so a fold keeps what it holds (an approval's open part, question and typing).
  const ownOnly = leading !== undefined && !wide;
  const [contentWidth, setContentWidth] = useState(0);
  const resumePanel = useInvokeMutation<[{ panelId: string }]>('runpane:panels:resume', { invalidates: ['panels:list'] });
  const resume = (tab: ToolPanel) => resumePanel.mutate([{ panelId: tab.id }], {
    onError: error => toastFailure('Couldn’t resume the tab', error),
  });

  // Tabs opened, closed or switched on the desktop show up here too. When the
  // host or an agent brings a tab forward, the phone follows if it draws that tab;
  // a tab opened that moment is followed once the refreshed list holds it.
  const [follow, setFollow] = useState<PanelActivationRequest | null>(null);
  useEffect(() => client.onEvent(event => {
    if (event.type !== 'daemon-event' || !PANEL_EVENTS.includes(event.payload.channel)) return;
    const payload = event.payload.args[0] as Partial<PanelActivationRequest> | undefined;
    if (payload?.sessionId !== paneId) return;
    if (event.payload.channel === 'panel:layoutChanged') {
      void queryClient.invalidateQueries({ queryKey: [profile.id, 'panels:get-layout', paneId] });
      return;
    }
    void queryClient.invalidateQueries({ queryKey: [profile.id, 'panels:list', paneId] });
    void queryClient.invalidateQueries({ queryKey: [profile.id, 'panels:getActive', paneId] });
    if (event.payload.channel === 'panel:activeChanged' && payload.panelId) setFollow({ sessionId: paneId, panelId: payload.panelId, placement: payload.placement });
  }), [client, paneId, profile.id, queryClient]);

  // Watching a pane counts as seeing it: clear its Ready badge on the way in
  // and out, however the screen was opened (list, notification or link). An approval that shows
  // alone hides the Pane, so nothing there was seen.
  const markSeen = useMarkPaneSeen();
  // The host keeps when it was last opened, on any device: Home's Recent lists by it. A Session's
  // view is its chat Pane's, which the Sessions list reports as the Session's `openedAt`. The phone
  // keeps its own record too, for hosts that don't report it.
  const markViewed = useInvokeMutation<[string]>('sessions:mark-viewed', { invalidates: ['orchestration-sessions:list'] });
  const recordOpened = useOpenedOnPhone(state => state.record);
  const markThisPaneSeen = useEffectEvent(() => {
    markSeen(paneId);
    markViewed.mutate([paneId]);
    recordOpened(profile.id, paneId);
    void clearPaneNotifications(paneId);
  });
  useEffect(() => {
    if (ownOnly) return undefined;
    markThisPaneSeen();
    return () => markThisPaneSeen();
  }, [paneId, ownOnly]);
  // An agent that finishes while its Pane is on screen was seen finishing, so Home beside it never marks it Ready.
  const focused = useIsFocused();
  const finishedUnseen = focused && !ownOnly && statuses.data !== undefined && hasUnseenFinish(statuses.data, paneId);
  useEffect(() => {
    if (finishedUnseen) markSeen(paneId);
  }, [finishedUnseen, paneId]);

  const strip = stripPanels(panelList.data ?? [], readOnly);
  // A phone shows a Session as its chat, pages, approvals and files; its other tabs open from the ••• menu.
  // So does the unfolded Duo on its side, where the last three open beside the chat.
  const duo = useDuo(state => state.active);
  const phoneSession = leading || (wide && !duo) ? undefined : session;
  const approvalsTab = phoneSession && sessionApprovalsPanel(phoneSession);
  const viewOf = (tab: ToolPanel | null | undefined): SessionSegment | undefined => {
    if (!tab || !phoneSession) return undefined;
    if (tab.id === phoneSession.panel.id) return 'chat';
    const view = tabView(tab);
    return view === 'browser' ? 'page' : view === 'approvals' || view === 'files' ? view : undefined;
  };
  /** One of the views the unfolded Duo shows beside the chat. */
  const besideView = (tab: ToolPanel | null | undefined) => duo && viewOf(tab) !== undefined && viewOf(tab) !== 'chat';
  // Alone, nothing shows the Session's files, so their list isn't read.
  const filesOf = ownOnly ? undefined : session?.session.id;
  useSessionFilesLive(filesOf, focused);
  const files = useSessionFiles(filesOf);
  const filesTab = session && !leading && !files.hidden ? sessionFilesPanel(session) : undefined;
  const workspace = session ? sessionWorkspacePanels(session, strip) : strip;
  // Beside the docked Home, Files follows the chat and the Overview in the strip.
  const panels = approvalsTab ? [...workspace, ...(filesTab ? [filesTab] : []), approvalsTab] : filesTab ? workspace.toSpliced(2, 0, filesTab) : workspace;
  const leadingTab = leading && (ownOnly || (panelId ?? leading.tab.id) === leading.tab.id) ? leading.tab : undefined;
  // The tab to show can be missing only because the list that holds it is still being read. Nothing shows
  // until it is, rather than the chat first and that tab over it a moment later. Offline, the chat shows.
  const wanted = focusedTab({ left: panelId ?? null, right: beside || null, focus: focus === 'right' ? 'right' : 'left' });
  const missing = (id: string | null) => id !== null && !panels.some(candidate => candidate.id === id);
  const listOf = (id: string | null) => (session !== undefined && id === sessionFilesTabId(session.session.id) ? files : { ...panelList, unread: panelList.isPending });
  const unread = (id: string | null) => missing(id) && listOf(id).unread;
  const unlisted = !leading && live && unread(wanted);
  const panel = leadingTab || unlisted ? null : pickPanel(panels, panelId ?? null, hostActive.data?.id);
  // A second tab beside the route's one. Two columns show when the content is wide enough;
  // otherwise the focused side's tab shows alone, and the split comes back when there is room.
  const right = leadingTab || !beside ? undefined : panels.find(candidate => candidate.id === beside && candidate.id !== panel?.id);
  const split: SplitState = { left: panel?.id ?? null, right: right?.id ?? null, focus: right && focus === 'right' ? 'right' : 'left' };
  // Decide the split from the width this screen lands at, not the wider one it is laid out at while Home's column moves.
  const landing = use(LandingWidth);
  // On the unfolded Duo two fit once the sidebar is away, which a tab opened beside the left one sends away.
  const fitsTwo = splitFits(landing === null ? contentWidth : Math.min(contentWidth, landing));
  // The side panel expanded to full screen draws one column, as a folded phone does. The choice is the
  // panel's, not a tab's: it holds through other tabs, approvals and screens until the person shrinks it.
  // A view beside the Duo's chat has no button to shrink it, so there it never counts.
  const rightIsView = besideView(right);
  const expanded = useSidePanel(state => state.expanded) && !rightIsView;
  const setExpanded = useSidePanel(state => state.setExpanded);
  const tabsView = sidePanelView({ fits: fitsTwo, beside: right !== undefined, expanded });
  const twoColumns = tabsView.split;
  // Beside the docked Home a screen's own tab (an approval) takes the right column, and the Pane's
  // chat or terminal keeps the left one: the same rule as the Pane's own tabs (`phoneTab`).
  const ownBeside = leadingTab && wide ? besideOwnTab(panels, session?.panel.id) : null;
  const ownView = sidePanelView({ fits: fitsTwo, beside: ownBeside !== null, expanded });
  const ownSplit = ownView.split;
  const sidePanel = leadingTab ? ownView : tabsView;
  // The panel is expanded wherever a split fits, also before this Pane has a right tab to show.
  const sidePanelExpanded = expanded && fitsTwo;
  // The side whose page fills the window. The split holds still meanwhile: a page that changed sides would load again.
  const pageFull = usePageFull(state => state.panelId);
  const fullSide: Column | null = leadingTab || !pageFull ? null : pageFull === panel?.id ? 'left' : pageFull === right?.id ? 'right' : null;
  // On the Duo an approval or a file open beside the chat covers the right side: the left one is what shows.
  // An unfold passes through this too, before the new width is known: a page in full screen stays drawn.
  const rightCovered = duo && !fullSide && right !== undefined && !twoColumns && !sidePanel.expanded;
  const focusedPanel = right && !rightCovered && focusedTab(split) === right.id ? right : panel;
  // Beside the docked Home a tab opens in its own column: agents and terminals left, the rest right.
  // The Duo opens one of a Session's views beside its chat, and any other tab only when the person asks.
  const columnOf = (tab: ToolPanel | undefined): Column | undefined => (besideView(tab) ? 'right' : wide && !duo && tab ? phoneTab(tab).column : undefined);
  // The left tab this screen last put in the route; any other `panelId` came from outside (a link, a new tab, View diff).
  const ownLeft = useRef(panelId);
  // The tab the route named when the screen opened (an alert or a link), else the one last in use here: it wins over the desktop's split.
  const namedAtOpen = useRef(kept ? focusedTab(kept) : route.panelId);
  const keptAtOpen = useRef(kept !== undefined);
  // The side of a tab the person picked in the strip, or a link or alert named, since the panel was
  // expanded: while it is the left one, an expanded screen keeps showing it (`sidePanelFocus`).
  const pickedSide = useRef<Column | null>(kept && !duo ? kept.focus : null);
  // What shows for a kept tab whose list couldn't be read. That tab may still be there, so the next visit tries it again.
  const standIn = useRef<string | null>(null);
  const applySplit = (next: SplitState, extra?: { mirrored: string }) => {
    standIn.current = null;
    if (next.left) ownLeft.current = next.left;
    // Until the desktop's split is known, this is the tab to place in it.
    namedAtOpen.current = focusedTab(next) ?? undefined;
    navigation.setParams({ ...(next.left ? { panelId: next.left } : {}), beside: next.right ?? '', focus: next.focus, ...extra });
  };
  // The split as last shown: a screen that names a tab can replace the route's params (a new tab's `dismissTo`).
  const shownRoute = useRef({ beside, focus, mirrored });
  useEffect(() => {
    const previous = ownLeft.current;
    ownLeft.current = panelId;
    if (!panelId || !previous || panelId === previous || leading) return;
    // A tab named from outside shows in its column beside the docked Home, else on the focused side.
    // One the list doesn't hold yet was just made here, so it is a terminal or a chat.
    const was = shownRoute.current;
    const named = panels.find(candidate => candidate.id === panelId);
    const next = selectTab({ left: previous, right: was.beside || null, focus: was.focus === 'right' ? 'right' : 'left' }, panelId, named || !wide ? columnOf(named) : 'left');
    pickedSide.current = next.focus;
    applySplit(next, was.mirrored === undefined ? undefined : { mirrored: was.mirrored });
  }, [panelId]);
  useEffect(() => {
    shownRoute.current = { beside, focus, mirrored };
  });
  // The tab on screen stays put until the person or a host announcement moves it,
  // so the host's active tab changing to one the phone doesn't follow never jumps it.
  // This runs before the desktop's split is applied below, so that split has the last word.
  const shownId = panel?.id;
  const hasLeading = leading !== undefined;
  const keptUnread = kept !== undefined && (unread(kept.left) || unread(kept.right));
  useEffect(() => {
    // A kept tab goes in the route once it is known to be there; what stands in for one that is gone stays put as a first visit's does.
    if (route.panelId || hasLeading || !shownId || keptUnread) return;
    ownLeft.current = shownId;
    if (kept && missing(kept.left) && listOf(kept.left).isError) standIn.current = shownId;
    navigation.setParams({ panelId: shownId, ...(kept ? { beside: right?.id ?? '', focus: split.focus } : {}) });
  }, [route.panelId, shownId, hasLeading, keptUnread]);
  // Home folds to its rail when that makes room for both columns.
  const makeRoom = useEffectEvent(() => {
    const layout = useWideLayout.getState();
    if (!layout.wide || duo || layout.collapsed || sidePanel.offered || contentWidth === 0) return;
    if (splitFits(contentWidth + columnWidth(layout.window.width) - RAIL_WIDTH)) useWideLayout.setState({ collapsed: true });
  });
  // Also once the content's width is known: a reopened split can be set before the first layout.
  const widthKnown = contentWidth > 0;
  useEffect(() => {
    if (right || ownBeside) makeRoom();
  }, [right?.id, ownBeside?.id, widthKnown]);
  // Opening a Session shows the desktop's split with the tab last in use here, and follows it while open; rearranging here stays here.
  const mirror = splitFromLayout(hostLayout.data, new Set(panels.map(candidate => candidate.id)));
  const mirrorKey = mirror ? `${mirror.left}|${mirror.right}|${mirror.focus}` : null;
  const followMirror = useEffectEvent(() => {
    // A Session on a phone keeps its own tab, wherever the desktop's split has its focus. The Duo keeps its own split.
    if (leading || phoneSession || duo || unlisted || fullSide || mirrorKey === (mirrored || null)) return;
    const named = mirrored === undefined ? namedAtOpen.current : undefined;
    const namedTab = panels.find(candidate => candidate.id === named);
    // A tab the route names may not be listed yet; one kept from the last visit that isn't listed is gone.
    if (mirror && named && (namedTab || !keptAtOpen.current)) {
      const next = selectTab(mirror, named, columnOf(namedTab));
      pickedSide.current = next.focus;
      applySplit(next, { mirrored: mirrorKey ?? '' });
    // Expanded, a tab the person picked on the left stays in view through the desktop's change.
    } else if (mirror) applySplit(sidePanelFocus(mirror, sidePanelExpanded, pickedSide.current), { mirrored: mirrorKey ?? '' });
    else applySplit(closeBeside(split), { mirrored: '' });
  });
  useEffect(() => {
    followMirror();
  }, [mirrorKey, phoneSession !== undefined, unlisted, fullSide]);
  // The Duo unfolds through an upright window, which takes the desktop's split as a tablet does: on its side it lets that split go.
  const dropMirrored = useEffectEvent(() => {
    if (right && mirrored?.startsWith(`${split.left}|${right.id}|`)) applySplit(closeBeside(split), { mirrored: '' });
  });
  useEffect(() => {
    if (duo && !leading && !fullSide) dropMirrored();
  }, [duo, fullSide]);
  const followed = follow ? panels.find(candidate => candidate.id === follow.panelId) : undefined;
  useEffect(() => {
    if (!followed || !follow) return;
    // Reading the screen's own tab (an approval, a Session's files or approvals) or a file over it, the phone stays put:
    // Open on Mac must not move the place Back returns to, and nothing takes the place of a page in full screen.
    const reading = leadingTab || fullSide || (focusedPanel && (focusedPanel.id === approvalsTab?.id || focusedPanel.id === filesTab?.id)) || useWideLayout.getState().open?.pathname === '/viewer';
    if (followsHost(followed) && !reading) {
      const next = followOpen(split, followed.id, follow.placement, duo ? undefined : columnOf(followed));
      // Expanded, a tab opened beside the left one is shown: its column is the one drawn.
      if (next.right === followed.id) pickedSide.current = null;
      // The desktop saves this open with the new tab's side focused; that echo leaves the phone's focus on the left.
      const echo = next.right === followed.id && follow.placement === 'split' ? { mirrored: `${next.left}|${next.right}|right` } : undefined;
      applySplit(next, echo);
    }
    setFollow(null);
  }, [followed, leadingTab]);
  // Expanded always shows the side panel. A split can land focused left before the screen knows it is
  // expanded (a cached layout on the first frame, when the width is still unknown; a Pane opened folded
  // and then unfolded) or without the person picking it (the desktop's split, an agent's tab beside the
  // left one), so this follows the state, not the moment the split was applied.
  useEffect(() => {
    if (leading || fullSide) return;
    const shown = sidePanelFocus(split, sidePanelExpanded, pickedSide.current);
    if (shown.focus !== split.focus) navigation.setParams({ focus: shown.focus });
  }, [sidePanelExpanded, split.left, split.right, split.focus, fullSide]);
  // The page's side keeps the focus, so folding draws that side and the page stays.
  useEffect(() => {
    if (fullSide && split.focus !== fullSide) navigation.setParams({ focus: fullSide });
  }, [fullSide, split.focus]);
  const toggleSidePanel = () => {
    // Expanding from the left tab shows the right one: the side panel is what fills the screen.
    pickedSide.current = null;
    if (!sidePanel.expanded && twoColumns && split.focus !== 'right') applySplit(expandSide(split));
    setExpanded(!sidePanel.expanded);
  };
  // Android's Back shrinks the expanded panel first, as the button does.
  const backShrinks = focused && sidePanel.expanded;
  useOwnsBack(backShrinks);
  useEffect(() => {
    if (!backShrinks) return undefined;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      // Listeners run newest first, and this one is newer than anything already open when the panel
      // expanded (a chat's file viewer): that closes first, and the next Back shrinks the panel.
      if (othersOwnBack()) return false;
      setExpanded(false);
      return true;
    });
    return () => back.remove();
  }, [backShrinks, setExpanded]);
  const terminalActive = focusedPanel !== null && tabView(focusedPanel) === 'terminal' && !pausedMarkOf(focusedPanel);
  // A page in either column of a split counts: the first drag on it lands before it takes the focus.
  const pageActive = (twoColumns ? [panel, right] : [focusedPanel]).some(tab => tab && tabView(tab) === 'browser');
  const chatId = focusedPanel !== null && tabView(focusedPanel) === 'chat' ? focusedPanel.id : undefined;
  const onCopyReply = chatId ? () => void copyLastReply(chatTabViewerFor(profile.id, chatId, client)) : undefined;
  const title = session ? session.session.name || 'Untitled' : pane.data?.name ?? '';

  // Clear scrollback sits in the bar above the focused terminal, which owns it.
  const leftActions = useRef<TerminalActions | null>(null);
  const rightActions = useRef<TerminalActions | null>(null);
  const terminalActions = focusedPanel === right ? rightActions : leftActions;

  // With the host's resume-on-open setting, a paused tab the person opens resumes. Only the tab
  // shown when the screen opens, or one they pick, counts; a tab paused while on screen stays paused.
  const resumeOnOpen = !readOnly && affordances.data?.resumePausedOnOpen === true;
  const openChecked = useRef(false);
  useEffect(() => {
    if (openChecked.current || (!panel && !leadingTab) || affordances.isPending) return;
    openChecked.current = true;
    // Opening on the screen's own tab, only a picked tab resumes (selectPanel).
    if (panel && resumeOnOpen && pausedMarkOf(panel)) resume(panel);
  });

  // On the Duo a page, Approvals or Files from the thumb buttons or the switch shows beside the chat. A row in
  // the tab switcher or the ••• menu picks the left side's tab (`pickRow`), and opens on the right only from its split icon.
  const selectPanel = (next: ToolPanel, picked = duo && !besideView(next) ? pickLeft(split, next.id) : selectTab(split, next.id, columnOf(next))) => {
    pickedSide.current = picked.focus;
    applySplit(picked);
    // It takes the place of an approval or a file open over the right side.
    if (duo && picked.right === next.id) useDuo.getState().go(openTabBeside);
    // On the Duo, picking the left side's tab while the right one fills the window goes back to the split.
    if (duo && picked.focus === 'left' && sidePanel.expanded) setExpanded(false);
    // The Overview, Files and Approvals are drawn here: the host has no tab to bring forward.
    if (isOwnTab(next)) return;
    // The phone shows the tab either way; only the computer's own refusal is worth an alert.
    setActive.mutate([paneId, next.id], {
      onError: error => { if (tabSwitchRefused(error, client.getState().status)) toastFailure(`${profile.label} didn’t switch to “${next.title}”`, error); },
    });
    if (resumeOnOpen && next.id !== focusedPanel?.id && pausedMarkOf(next)) resume(next);
  };
  const pickRow = (next: ToolPanel) => selectPanel(next, duo ? pickLeft(split, next.id) : undefined);
  // A tab opened on the right. On the Duo it takes the place of an approval or a file open over the split.
  const openOnRight = (tab: ToolPanel) => {
    applySplit(openBeside(split, tab.id));
    if (duo) useDuo.getState().go(openTabBeside);
  };
  // Where two columns could fit, a tab's menu opens it beside the left one, or shows it alone again.
  const besideAction = (tab: ToolPanel): TabMenuAction | undefined => {
    if (!wide || leading) return undefined;
    if (tab.id === split.right) return { label: 'Show alone', onPress: () => applySplit({ left: tab.id, right: null, focus: 'left' }) };
    if (tab.id === split.left && !split.right) return undefined;
    return { label: 'Open beside', onPress: () => openOnRight(tab) };
  };
  // On the Duo the sidebar goes away while a tab shows beside the left one (`openTabBeside`).
  const duoSplitOn = duo && !leading;
  const hasRight = right !== undefined;
  // It follows the route, this screen coming back into view and unfolding, not the flag itself: leaving
  // the Session from the sidebar clears the flag a moment before this screen loses focus.
  useEffect(() => {
    // A right side about to reopen (`reopenRight`) leaves the sidebar where it is.
    const restoring = beside === undefined && Boolean(lastTabs?.right);
    const duoState = useDuo.getState();
    if (!duoSplitOn || !focused || panelList.isPending || restoring || hasRight === duoState.tabBeside) return;
    duoState.go(hasRight ? openTabBeside : closeTabBeside);
  }, [duoSplitOn, focused, panelList.isPending, hasRight, beside, paneId]);
  // A tab the route named (an alert or a link) takes the left side, with what last showed on the right beside it.
  const reopenRight = useEffectEvent(() => {
    if (panelId && lastTabs?.right) applySplit({ left: panelId, right: lastTabs.right, focus: 'left' });
  });
  useEffect(() => {
    if (duoSplitOn && beside === undefined) reopenRight();
  }, [duoSplitOn, paneId]);
  // What shows here is what the next visit opens on. What stands in for a tab that is gone, or not listed yet, isn't.
  const settled = !leading && panel?.id === panelId && (right?.id ?? '') === (beside ?? '');
  const recordTabs = useLastTabs(state => state.record);
  useEffect(() => {
    if (focused && settled && split.left && split.left !== standIn.current) recordTabs(profile.id, screenId, { left: split.left, right: split.right, focus: split.focus });
  }, [focused, settled, profile.id, screenId, split.left, split.right, split.focus]);
  // The right side's head on the Duo: X shows the left tab alone, ⇄ swaps the sides. ⤢, on the thumb rail, fills the window with the right one.
  const closeRight = () => {
    if (sidePanel.expanded) setExpanded(false);
    applySplit(closeBeside(split));
  };
  const swapSides = () => { if (split.left) applySplit(openBeside(split, split.left)); };
  const besideRows = duoSplitOn ? {
    left: split.left,
    right: split.right,
    onOpen: openOnRight,
    onClose: closeRight,
  } : undefined;
  // The left side's bar stops at its column, and the right side runs up beside it.
  const [barHeight, setBarHeight] = useState(0);
  const rightBesideBar = duoSplitOn && right !== undefined && (twoColumns || focusedPanel === right);
  const rightHead = rightBesideBar && !rightIsView && !fullSide;
  useEffect(() => {
    if (!rightHead || !focused) return undefined;
    const shown = { expanded: !twoColumns, toggleFull: toggleSidePanel };
    useRightTab.setState({ shown });
    return () => useRightTab.setState(state => (state.shown === shown ? { shown: null } : state));
  });


  // A long press on a tab offers Close (and View live on a page tab an agent used); a tab whose agent is still at work asks once more.
  const closePanel = (tab: ToolPanel) => {
    const close = () => deletePanel.mutate([tab.id], { onError: error => toastFailure('Couldn’t close the tab', error) });
    const state = statuses.data?.agentStatus[tab.id];
    const confirm = state === 'working' || state === 'blocked'
      ? () => Alert.alert(`Close “${tab.title}”?`, 'Its agent is still working. Closing the tab stops it.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Close', style: 'destructive', onPress: close },
      ])
      : close;
    // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
    const page = tab.type === 'browser' ? tab.state.customState as BrowserPanelState | undefined : undefined;
    const live = tab.type === 'browser' && offersViewLive(streamChoices.all().get(tab.id), page) ? () => { viewLive(tab.id, page); selectPanel(tab); } : undefined;
    offerClose(tab.title, confirm, live, besideAction(tab));
  };
  // L1 and R1 step through the strip in order, a screen's own tabs (an approval) first; L1+R1 moves to the other column.
  const stepTab = (by: 1 | -1) => {
    const ids = [...(leading ? [leading.tab.id] : []), ...panels.map(tab => tab.id)];
    const at = ids.indexOf(leadingTab?.id ?? focusedPanel?.id ?? '');
    const next = ids[(Math.max(at, 0) + by + ids.length) % ids.length];
    const nextPanel = panels.find(tab => tab.id === next);
    if (nextPanel) selectPanel(nextPanel);
    else if (next) navigation.setParams({ panelId: next });
  };
  useControllerActions('tab', {
    'cycle-tab-prev-a': () => stepTab(-1),
    'cycle-tab-next-d': () => stepTab(1),
    'controller-switch-column': () => {
      if (!twoColumns) return false;
      navigation.setParams({ focus: split.focus === 'left' ? 'right' : 'left' });
    },
  }, focused);
  // The Session's views on screen, for its switch; none while another of its tabs shows.
  const views = (twoColumns ? [panel, right] : [focusedPanel]).flatMap(tab => viewOf(tab) ?? []);
  const lastPage = useRef<string | undefined>(undefined);
  const pageOpen = [right, panel].find(tab => tab && tabView(tab) === 'browser')?.id;
  useEffect(() => {
    if (pageOpen) lastPage.current = pageOpen;
  }, [pageOpen]);
  const showView = (view: SessionSegment) => {
    if (!phoneSession) return;
    const id = view === 'chat' ? phoneSession.panel.id : view === 'files' ? filesTab?.id : view === 'approvals' ? approvalsTab?.id : pageToShow(sessionPages(workspace), lastPage.current)?.id;
    const next = panels.find(tab => tab.id === id);
    // On the unfolded Duo, Chat closes the view beside it.
    if (next) selectPanel(next, view === 'chat' && rightIsView ? { left: next.id, right: null, focus: 'left' } : undefined);
  };
  // A page made here opens once the tab list holds it.
  const createPage = useInvokeMutation<[{ sessionId: string; type: 'browser'; title: string }], ToolPanel>('panels:create', { invalidates: ['panels:list'] });
  const [newPage, setNewPage] = useState<string | null>(null);
  const newPagePanel = panels.find(tab => tab.id === newPage);
  useEffect(() => {
    if (!newPagePanel) return;
    selectPanel(newPagePanel);
    setNewPage(null);
  }, [newPagePanel]);
  const addPage = readOnly ? undefined : () => createPage.mutate([{ sessionId: paneId, type: 'browser', title: 'Browser' }], {
    onSuccess: tab => setNewPage(tab.id),
    onError: error => toastFailure('Couldn’t open a page', error),
  });
  // A tab that is none of the views has its name at the top; on the right of the Duo it has a head instead.
  const nameable = rightBesideBar && !twoColumns ? null : duo ? panel : focusedPanel;
  const named = nameable && !viewOf(nameable) ? nameable : null;
  const sessionTop = useSessionTop(views, named);
  const addTab = readOnly ? undefined : () => router.push({ pathname: '/pane/[paneId]/new-panel', params: session ? { paneId, sessionId: session.session.id } : { paneId } });
  // Above both columns, so a tab that moves between them keeps its files on their way.
  const uploads = useUploads();
  const columnProps = {
    uploads,
    paneId,
    title,
    panels,
    loading: panelList.isPending || unlisted,
    resuming: resumePanel.isPending,
    onResume: readOnly ? undefined : resume,
    shortcuts: affordances.data?.terminalShortcuts ?? [],
    shortcutsLoading: affordances.isPending,
    // Older hosts send no change events, so read the list fresh each time.
    onOpenShortcuts: () => void affordances.refetch(),
    onTerminalPans: setTerminalPans,
  };

  // What this screen adds to the top bar's "…" menu, and to the iPhone Duo's sidebar.
  const chatPanel = !leadingTab && focusedPanel && tabView(focusedPanel) === 'chat' ? focusedPanel : undefined;
  const openModel = chatPanel && !readOnly ? () => requestChatSettings(chatPanel.id) : undefined;
  const openNewTab = readOnly ? undefined : () => router.push({ pathname: '/pane/[paneId]/new-panel', params: session ? { paneId, sessionId: session.session.id } : { paneId } });
  const boxActions = terminalActive && !readOnly;
  const menu: StripMenuItem[] = [
    ...(openModel ? [{ id: 'model', title: 'Model and options', ios: 'slider.horizontal.3' as const, android: 'tune' as const, onPress: openModel }] : []),
    ...(openNewTab ? [{ id: 'new-tab', title: 'New tab', ios: 'plus' as const, android: 'add' as const, onPress: openNewTab }] : []),
    ...(sidePanel.offered ? [{ id: 'side-panel', title: sidePanel.expanded ? 'Hide side panel' : 'Show side panel', ios: 'sidebar.right' as const, android: 'side_navigation' as const, onPress: toggleSidePanel }] : []),
    ...(boxActions ? [
      { id: 'shortcuts', title: 'Shortcuts', ios: 'bolt' as const, android: 'bolt' as const, onPress: () => terminalActions.current?.shortcuts() },
      { id: 'copy', title: 'Copy from terminal', ios: 'doc.on.doc' as const, android: 'content_copy' as const, onPress: () => terminalActions.current?.copy() },
      { id: 'controller', title: 'Arrow keys and joystick', ios: 'gamecontroller' as const, android: 'sports_esports' as const, onPress: () => terminalActions.current?.toggleController() },
      { id: 'dictation', title: 'Dictation options', ios: 'mic' as const, android: 'mic' as const, onPress: () => terminalActions.current?.dictationOptions() },
    ] : []),
  ];
  // On the folded iPhone Duo a Pane and a Session keep the sidebar for their controls.
  const sidebar = useSidebarInset();
  // One column out of sight (an approval over the right side, or the right one filling the window) stays mounted: it owns its box's dictation.
  const columns = splitColumns({ right: right !== undefined, twoColumns, shownSide: right && focusedPanel === right ? 'right' : 'left' });
  // The menus mark the left side's tab on the Duo, where a list's rows change it.
  const barPanel = duo ? panel : focusedPanel;
  const bar = fullSide ? null : topBar ?? (phoneSession ? (
      <SessionTopBar
        sessionId={phoneSession.session.id}
        views={views}
        onSegment={showView}
        chatTab={phoneSession.panel}
        tabs={workspace.filter(tab => tab.id !== phoneSession.panel.id)}
        openTab={workspace.find(tab => tab.id === barPanel?.id && tab.id !== phoneSession.panel.id)}
        openPage={pageOpen}
        named={named}
        onOpenTab={pickRow}
        onOpenPage={selectPanel}
        beside={besideRows}
        onTabOptions={readOnly ? undefined : closePanel}
        onAdd={addTab}
        onNewPage={addPage}
        onCopyReply={onCopyReply}
        onClearScrollback={terminalActive && !readOnly ? () => terminalActions.current?.clearScrollback() : undefined}
      />
    ) : (
      <TerminalTopBar
        paneName={title}
        onCopyReply={onCopyReply}
        onClearScrollback={terminalActive && !readOnly ? () => terminalActions.current?.clearScrollback() : undefined}
        menu={menu}
        onNewTab={openNewTab}
        trailing={session ? barWidth => <SessionApprovalsPill sessionId={session.session.id} barWidth={barWidth} /> : undefined}
      />
    ));

  return (
    <ColumnActive value={focused}>
    <KeepsSidebar>
    <ShareDestination value={session?.session.id ?? paneId}>
    <AnsweringProvider>
    <SessionApprovalMentions sessionId={session?.session.id}>
    <KeyboardAvoider
      testID="pane-detail-screen"
      onLayout={({ nativeEvent: { layout } }) => setContentWidth(layout.width)}
      enabled={avoidsKeyboard}
      // The page and its wash: the header and the tabs sit on it, the terminal is a solid block. A Session on a phone is one flat page.
      style={[styles.fill, phoneSession ? { backgroundColor: theme.chat.background } : ownOnly ? { backgroundColor: theme.colors.background } : pageStyle(theme.colors, true), fullSide ? null : sidebar]}
    >
      {/* A web page and a terminal drawn at another screen's size take sideways drags, so swipe-back there starts from the left edge only, and in full screen nowhere. */}
      <Stack.Screen options={{ gestureEnabled: !fullSide, fullScreenGestureEnabled: !((terminalPans && terminalActive) || pageActive) }} />
      {duo && !phoneSession ? (
        <View
          onLayout={({ nativeEvent: { layout } }) => setBarHeight(layout.height)}
          style={twoColumns && rightBesideBar ? { width: DUO_LEFT } : null}
          // Under a right side that fills the window, the bar is out of sight.
          accessibilityElementsHidden={rightBesideBar && !twoColumns}
          importantForAccessibility={rightBesideBar && !twoColumns ? 'no-hide-descendants' : 'auto'}
        >
          {bar}
        </View>
      ) : bar}
      {/* An approval's layout is final once the tabs and the tab body stop moving (perf marks). */}
      {phoneSession || ownOnly ? null : <View style={fullSide ? styles.hidden : null} onLayout={({ nativeEvent: { layout } }) => perfMark('approval', `tabs=${Math.round(layout.y)}+${Math.round(layout.height)}`, { changes: true })}>
        {/* Tab lists of recent Panes are kept on the phone, so this skeleton shows only for a Pane never opened here. */}
        <SkeletonSwap loading={!leading && panelList.isPending && panels.length === 0} skeleton={<PanelTabsSkeleton />}>
        <PanelTabs
          panels={panels}
          chatId={session?.panel.id}
          selectedId={leadingTab?.id ?? focusedPanel?.id ?? null}
          leading={leading?.tab}
          onSelectLeading={() => navigation.setParams({ panelId: leading?.tab.id })}
          onSelect={tab => selectPanel(tab)}
          onAdd={addTab}
          onClose={readOnly ? undefined : closePanel}
          sidePanel={sidePanel.offered ? { expanded: sidePanel.expanded, onToggle: toggleSidePanel } : undefined}
        />
        </SkeletonSwap>
      </View>}
      <View style={styles.fill} onLayout={({ nativeEvent: { layout } }) => perfMark('approval', `body=${Math.round(layout.y)}+${Math.round(layout.height)}`, { changes: true })}>
      <FloatTop value={phoneSession ? sessionTop.top : 0}>
      <SwitchSpace value={phoneSession ? sessionTop.switchSpace : 0}>
      {/* One row whether or not the screen's own tab shares it, so its body keeps its state through a fold. */}
      <View style={styles.row}>
        {/* The left column keeps its place in the tree, so a tab opening beside it keeps its draft and keyboard. */}
        {leadingTab ? (ownSplit ? (
          <TabColumn
            key="left"
            {...columnProps}
            panel={ownBeside}
            actions={leftActions}
            focused={false}
            // The controller drives the screen's own tab (an approval's card), not the chat beside it.
            controllerActive={false}
            empty={null}
          />
        ) : null) : (
          <TabColumn
            key="left"
            {...columnProps}
            panel={panel}
            actions={leftActions}
            hidden={columns.left === 'hidden'}
            // On the Duo the left side keeps the width it has beside an approval.
            style={fullSide === 'left' ? styles.full : duo && twoColumns ? styles.duoLeft : undefined}
            covered={fullSide === 'right'}
            focused={twoColumns && split.focus === 'left' && !rightIsView}
            controllerActive={focused && (!twoColumns || split.focus === 'left')}
            onFocus={twoColumns && !fullSide ? () => { if (split.focus !== 'left') navigation.setParams({ focus: 'left' }); } : undefined}
            empty={(
              <View style={[styles.fill, { backgroundColor: theme.terminal.background }]}>
                {panelList.isError ? (
                  <ErrorState error={panelList.error} onRetry={() => void panelList.refetch()} />
                ) : (
                  <EmptyState
                    testID="terminal-empty"
                    title="No tabs"
                    message={readOnly ? 'This pane has no terminal or chat tabs open.' : 'This pane has no tabs open. Tap + to start a terminal.'}
                  />
                )}
              </View>
            )}
          />
        )}
        {right && columns.right ? (
          // What floats at the top is the left side's on the Duo.
          <FloatTop key="right" value={phoneSession && !duo ? sessionTop.top : 0}>
          <TabColumn
            key="right"
            {...columnProps}
            panel={right}
            actions={rightActions}
            hidden={columns.right === 'hidden'}
            focused={twoColumns && split.focus === 'right' && !rightIsView}
            controllerActive={focused && (!twoColumns || split.focus === 'right')}
            onFocus={twoColumns && !fullSide ? () => { if (split.focus !== 'right') navigation.setParams({ focus: 'right' }); } : undefined}
            beside={twoColumns}
            style={fullSide === 'right' ? styles.full : fullSide ? styles.hidden : rightBesideBar ? { marginTop: -barHeight, backgroundColor: theme.colors.background } : undefined}
            head={rightHead ? (
              <DuoTabHead
                title={right.title}
                icon={TAB_TYPES[right.type]}
                // Filling the window, the right side leaves room for the sidebar button at the top left; a Session's is on the rail.
                inset={twoColumns || phoneSession ? 0 : DUO_SIDEBAR_BUTTON}
                top={insets.top}
                onClose={closeRight}
                onSwap={swapSides}
              />
            ) : undefined}
            empty={null}
          />
          </FloatTop>
        ) : null}
        {leading ? (
          <View
            key="own"
            testID={ownSplit ? 'split-own-column' : undefined}
            style={leadingTab ? [styles.fill, ownSplit && styles.beside] : styles.hidden}
          >
            {leading.body}
          </View>
        ) : null}
      </View>
      </SwitchSpace>
      </FloatTop>
      </View>
      {/* The box sits on the bottom safe area (HIG: controls stay out of it), or a hair above the keyboard. */}
      {fullSide ? null : <BottomGap low={phoneSession !== undefined} />}
    </KeyboardAvoider>
    </SessionApprovalMentions>
    </AnsweringProvider>
    </ShareDestination>
    </KeepsSidebar>
    </ColumnActive>
  );
}

/**
 * A screen's own tab ahead of the Pane's (an approval), open until another is picked. Its body stays
 * mounted, hidden while another tab shows, so what was typed there survives a look at that tab.
 */
export interface OwnTab {
  tab: LeadingTab;
  body: ReactNode;
}

/**
 * One column of a Pane's tabs: the open tab's body, with a terminal's composer box under it.
 * The column owns its box, so each side of a split keeps its own draft and dictation.
 */
function TabColumn({ uploads, paneId, panel, title, panels, loading, empty, actions, resuming, onResume, focused, controllerActive, onFocus, beside = false, hidden = false, covered = false, style, head, shortcuts, shortcutsLoading, onOpenShortcuts, onTerminalPans }: {
  uploads: ReturnType<typeof useUploads>;
  paneId: string;
  panel: ToolPanel | null;
  title: string;
  panels: readonly ToolPanel[];
  loading: boolean;
  /** Shown when there is no tab. */
  empty: ReactNode;
  actions: RefObject<TerminalActions | null>;
  resuming: boolean;
  onResume?: (panel: ToolPanel) => void;
  /** Marked as the side the tab strip picks into, in a split. */
  focused: boolean;
  /** The controller drives this column: the only one, or the focused side of a split. */
  controllerActive: boolean;
  onFocus?: () => void;
  /** The right column of a split. */
  beside?: boolean;
  /** Out of sight for now: the tab isn't drawn, and a recording into its box carries on until it shows again. */
  hidden?: boolean;
  /** Under a page in full screen. It stays laid out, so a chat keeps its place, and unseen, or iOS scrolls it to its top on a tap at the window's top. */
  covered?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Drawn above the tab: the right side's own head on the Duo. */
  head?: ReactNode;
  shortcuts: RemotePwaAffordances['terminalShortcuts'];
  shortcutsLoading: boolean;
  onOpenShortcuts: () => void;
  /** The open terminal takes sideways drags, since it is drawn at another screen's size. */
  onTerminalPans: (pans: boolean) => void;
}) {
  const theme = useTheme();
  const readOnly = useReadOnlyHost();
  const { profile } = useDaemon();
  const composer = useComposerDraft(panel ? draftKey(profile.id, paneId, panel.id) : null);
  // The tab a recording started in: its words go to that tab's box even when another tab is open by the time
  // they arrive. While nothing records it follows the open tab.
  const dictatingIn = useRef<ToolPanel | null>(null);
  const openPanel = useRef<ToolPanel | null>(null);
  const voice = useVoiceDictation((text, send) => {
    const into = dictatingIn.current;
    // A terminal reads a line break as Enter, so dictated words arrive as one line.
    const words = dictationForTerminal(text);
    if (!into || !words) return;
    const stillOpen = openPanel.current?.id === into.id;
    if (stillOpen) composer.insert(words);
    else composerDraftStore.update(draftKey(profile.id, paneId, into.id), draft => joinDictation(draft, words));
    // "Send when I stop": the terminal sends its box as Send would, only while it is the open tab (the
    // open tab's Send is the one within reach) and only to an agent: a plain shell never gets Enter by itself.
    if (send && dictationMaySend({ stillOpen, agent: isAgentTerminal(into) })) actions.current?.submit();
  });
  useEffect(() => {
    openPanel.current = panel ?? null;
    if (voice.phase === 'idle') dictatingIn.current = panel ?? null;
  });
  const paused = panel ? pausedMarkOf(panel) : undefined;
  const top = use(FloatTop);
  const view = panel ? tabView(panel) : undefined;
  // The chat and the two lists scroll under what floats at the top; every other tab starts below it.
  const under = view === 'chat' || view === 'approvals' || view === 'files';
  return (
    <View
      testID={beside ? 'split-right-column' : 'split-left-column'}
      // The right side of a split stands apart by a strip of the page, not a line.
      style={hidden ? styles.hidden : [styles.fill, beside && styles.beside, { paddingTop: under ? 0 : top }, style, covered && styles.unseen]}
      // A touch anywhere in a column (finger or mouse) makes it the focused side; it doesn't take the touch.
      onTouchStart={onFocus}
      accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
      // Always a view of its own: one that came and went with these props would move the page's web view.
      collapsable={false}
    >
      {/* The focused side of a split: a fixed 2 dp line in both columns, so focus moving never shifts the tabs. */}
      {/* The right side's own head on the Duo sits above it, level with the left side's bar. */}
      {head}
      {onFocus ? <View testID={focused ? 'split-focused-mark' : undefined} style={[styles.focusMark, { backgroundColor: focused ? theme.colors.accent : 'transparent' }]} /> : null}
      {/* Dictation's audio, here so a recording survives switching tabs; mounted on first use. */}
      {voice.audio ? <VoiceAudio {...voice.audio} /> : null}
      {hidden ? null : <ColumnActive value={controllerActive}>
      <SkeletonSwap loading={loading && !panel} skeleton={!readOnly ? (
        // Reserve the composer while the Pane loads, so the terminal doesn't jump up when it arrives.
        <View style={styles.fill}>
          <TerminalSkeleton testID="pane-skeleton" label="Loading the Pane" style={styles.fill} />
          <View style={[styles.inputArea, { height: composerHeight, backgroundColor: theme.colors.card, borderTopLeftRadius: theme.radius.card, borderTopRightRadius: theme.radius.card }]} />
        </View>
      ) : <TerminalSkeleton testID="pane-skeleton" label="Loading the Pane" />} style={styles.fill}>
      {panel && tabView(panel) !== 'terminal' ? (
        <TabBody panel={panel} title={title} panels={panels} uploads={uploads} />
      ) : panel && paused ? (
        <PausedTerminal key={panel.id} panelId={panel.id} mark={paused} resuming={resuming} onResume={onResume ? () => onResume(panel) : undefined} />
      ) : panel ? (
        <LinkPane value={{ paneId: panel.sessionId, follows: true }}>
          <TerminalPanel
            key={panel.id}
            panel={panel}
            actions={actions}
            draft={composer.draft}
            onChangeDraft={composer.setDraft}
            composer={composer}
            uploads={uploads}
            voice={voice}
            shortcuts={shortcuts}
            shortcutsLoading={shortcutsLoading}
            onOpenShortcuts={onOpenShortcuts}
            onPans={onTerminalPans}
          />
        </LinkPane>
      ) : empty}
      </SkeletonSwap>
      </ColumnActive>}
    </View>
  );
}

/** A tab that is not a terminal, drawn by its type; its links open in Pane in the tab's Pane. The screen stays on a Session's approvals and files. */
function TabBody({ panel, title, panels, uploads }: { panel: ToolPanel; title: string; panels: readonly ToolPanel[]; uploads: ReturnType<typeof useUploads> }) {
  const view = tabView(panel);
  return <LinkPane value={{ paneId: panel.sessionId, follows: view !== 'approvals' && view !== 'files' }}><TabView panel={panel} title={title} panels={panels} uploads={uploads} /></LinkPane>;
}

function TabView({ panel, title, panels, uploads }: { panel: ToolPanel; title: string; panels: readonly ToolPanel[]; uploads: ReturnType<typeof useUploads> }): ReactElement | null {
  switch (tabView(panel)) {
    case 'chat':
      return <ChatTabBody panel={panel} panels={panels} title={title} uploads={uploads} />;
    case 'browser':
      return <BrowserTab key={panel.id} panel={panel} />;
    case 'explorer':
      return <ExplorerTab key={panel.id} panel={panel} rootName={title} />;
    case 'diff':
      return <DiffTab panel={panel} />;
    case 'editor':
      return <FileViewer key={panel.id} sessionId={panel.sessionId} path={(panel.state.customState as EditorPanelState).filePath} />;
    case 'file-diff':
      return <DiffEditorTab key={panel.id} panel={panel} />;
    case 'logs':
      return <LogsTab key={panel.id} panel={panel} />;
    case 'overview':
      return <SessionOverviewTab key={panel.id} sessionId={overviewSessionId(panel) ?? ''} />;
    case 'approvals':
      return <SessionApprovalsTab key={panel.id} sessionId={panel.id.slice(panel.id.indexOf(':') + 1)} />;
    case 'files':
      return <SessionFilesTab key={panel.id} sessionId={panel.id.slice(panel.id.indexOf(':') + 1)} />;
    case 'device':
      return <DeviceTab key={panel.id} panel={panel} panels={panels} />;
    case 'placeholder':
      return <PlaceholderTab panel={panel} />;
    case 'terminal':
      return null;
  }
}

interface TerminalActions {
  clearScrollback: () => void;
  /** Sends the box, as Send does. */
  submit: () => void;
  /** The text box's own actions, for the "…" menu. */
  shortcuts: () => void;
  copy: () => void;
  toggleController: () => void;
  dictationOptions: () => void;
}

function TerminalPanel({ panel, actions, draft, onChangeDraft, composer, uploads, voice, shortcuts, shortcutsLoading, onOpenShortcuts, onPans }: {
  panel: ToolPanel;
  /** Filled with this terminal's Stop and Clear scrollback while it is open. */
  actions: RefObject<TerminalActions | null>;
  draft: string;
  onChangeDraft: Dispatch<SetStateAction<string>>;
  composer: ReturnType<typeof useComposerDraft>;
  uploads: ReturnType<typeof useUploads>;
  voice: ReturnType<typeof useVoiceDictation>;
  shortcuts: RemotePwaAffordances['terminalShortcuts'];
  shortcutsLoading: boolean;
  onOpenShortcuts: () => void;
  onPans: (pans: boolean) => void;
}) {
  const theme = useTheme();
  useScreenJourney('terminal', panel.id);
  const { profile } = useDaemon();
  const readOnly = useReadOnlyHost();
  const { live } = useConnectionPresence();
  const { openInPane } = useOpenLink();
  const terminal = useTerminal(panel.id, panel.sessionId, openInPane);
  const pans = readOnly || terminal.sizeOwner !== null;
  useEffect(() => {
    onPans(pans);
    return () => onPans(false);
  }, [onPans, pans]);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showAttach, setShowAttach] = useState(false);
  const [showCopy, setShowCopy] = useState(false);
  const dictation = useDictationSheets();
  const [controllerShown, setControllerShown] = useControllerShown();
  const [terminalHeight, setTerminalHeight] = useState(0);
  const terminalWidth = useRef(0);
  // Input waits for a live terminal. While the connection comes back the last screen stays at full
  // strength and keys wait for it (useTerminal); past the grace window it dims.
  const stopped = terminal.status === 'stopped';
  const disabled = (terminal.status !== 'ready' && !stopped) || !live;
  const shown = terminal.status === 'ready' || terminal.hasContent;
  // The owner notice lies over the terminal's foot; the page pans another screen's grid past it.
  const ownerNoticeShown = shown && !readOnly && terminal.sizeOwner !== null;
  const [ownerNoticeHeight, setOwnerNoticeHeight] = useState(0);
  const { setBottomInset } = terminal;
  useEffect(() => setBottomInset(ownerNoticeShown ? ownerNoticeHeight : 0), [setBottomInset, ownerNoticeShown, ownerNoticeHeight]);
  // A terminal that has shown a screen covers a reload with its plain background; only a first open draws lines.
  const [drawn, setDrawn] = useState(false);
  if (terminal.hasContent && !drawn) setDrawn(true);
  const blank = terminal.status === 'loading' && !terminal.hasContent;
  // A tab this screen just started keeps the mask until its agent draws, not a bare prompt.
  const starting = terminal.agentStarting && (panel.state.customState as TerminalPanelState | undefined)?.isCliPanel === true;
  // A revisit paints the rows this tab showed last time until its screen is read again.
  const kept = blank && !drawn && !starting ? terminal.keptScreen : null;
  useJourneyMark('terminal', 'last-screen', kept !== null);
  useJourneyMark('terminal', 'content', terminal.hasContent);
  useJourneyMark('terminal', 'live', !disabled);
  useLiveMarks('terminal', !disabled);

  const sendKey = (data: string) => {
    terminal.scrollToBottom();
    // A key held behind this phone taking the size, which went unanswered, wasn't sent: say so, until one goes through.
    void terminal.sendInput(data).then(() => { if (composer.notice === KEY_NOT_SENT) composer.setNotice(); }, (error: unknown) => {
      if (!(error instanceof PaneError) || error.code !== ERR_TERMINAL_SIZE_UNANSWERED) return;
      failureHaptic();
      composer.setNotice(KEY_NOT_SENT);
    });
  };
  useEffect(() => {
    actions.current = {
      clearScrollback: () => {
        terminal.scrollToBottom();
        void terminal.clearScrollback().catch(() => undefined);
      },
      submit: () => submit(),
      shortcuts: () => openShortcuts(),
      copy: () => setShowCopy(true),
      toggleController: () => setControllerShown(!controllerShown),
      dictationOptions: () => dictation.openOptions(),
    };
    return () => {
      actions.current = null;
    };
  });
  // An empty box sends a bare Enter, to answer a menu or confirm a prompt.
  // Sending closes the keyboard so the output shows. One message at a time: its text stays in the
  // box, read-only, until the host confirms it reached the terminal.
  const submit = () => {
    if (composer.sending) return;
    composer.setNotice();
    Keyboard.dismiss();
    terminal.scrollToBottom();
    // The client resends through a drop, so a failure here is final. Say whether it may have landed.
    // An agent reads text and Enter arriving together as a paste and keeps the Enter as a newline,
    // so the Enter is a write of its own: the client sends a bare Enter alone, after the text.
    // Text that landed without its Enter sits in the agent's input box, so it may have reached the terminal.
    let textLanded = false;
    void composer.send(async text => {
      await Promise.all([text ? terminal.sendInput(text).then(() => { textLanded = true; }) : undefined, terminal.sendInput(KEYS.enter)]);
      rumbleOnConfirm();
    }).catch((error: unknown) => {
      const mayHaveLanded = textLanded || error instanceof RemoteUnconfirmedResultError || (error instanceof PaneError && error.code === 'ERR_REMOTE_DELIVERY_UNKNOWN');
      failureHaptic();
      composer.setNotice(mayHaveLanded
        ? 'Not confirmed: this may have reached the terminal. Check it before sending again.'
        : 'Not sent. Your text is still in the box; send it again when connected.');
    });
  };
  const [keyPad, setKeyPad] = useState(false);
  useControllerActions('tab', {
    'terminal-arrow-up': () => sendKey(KEYS.up),
    'terminal-arrow-down': () => sendKey(KEYS.down),
    'terminal-arrow-left': () => sendKey(KEYS.left),
    'terminal-arrow-right': () => sendKey(KEYS.right),
    'send-draft': () => (readOnly ? false : submit()),
    'open-key-pad': () => (readOnly ? false : setKeyPad(true)),
    'scroll-focused-surface-up': () => terminal.scrollLines(-SCROLL_LINES),
    'scroll-focused-surface-down': () => terminal.scrollLines(SCROLL_LINES),
    'jump-to-bottom': () => terminal.scrollToBottom(),
    'dictate-hold': event => {
      if (readOnly) return false;
      // With no voice key on the host, R2 opens setup as the mic does.
      if (!voice.available) {
        if (!voice.loaded) return false;
        if (event.phase === 'start') dictation.openSetup();
        return;
      }
      if (event.phase === 'start') voice.hold();
      else voice.release();
    },
  }, use(ColumnActive));
  const insertText = (text: string) => {
    composer.insert(text);
    voice.clearError();
  };
  // A file's path goes in the box it was attached in, whichever tab is open once it has been copied.
  const thisBox: UploadTarget = { card: `terminal:${panel.id}`, box: panel.id, paneId: panel.sessionId, start: () => ({ land: composer.insertLater(), end: () => undefined, again: () => undefined }) };
  // Files dropped on the box, pasted into it, sent from the keyboard or shared into Pane: upload each and insert its host path.
  const receiveFiles = (content: ReceivedContent) => {
    if (content.error) uploads.failPick(content.error, panel.id);
    if (!content.files.length) return;
    if (isDemoProfile(profile)) {
      for (const file of content.files) discardReceived(file.uri);
      return explainDemoLimit('Sending files');
    }
    uploads.attachFiles(content.files.map(file => toPickedFile(file.uri, file.name, file.mimeType)), thisBox);
  };
  useTakeShare(use(ColumnActive) && !readOnly && !disabled, shared => {
    // Another app chose this text: nothing in it may act on the terminal.
    const text = plainSharedText(shared.text);
    if (text) insertText(text);
    receiveFiles(shared);
  });
  const paste = async () => {
    try {
      const text = await Clipboard.getStringAsync();
      if (text) return insertText(text);
      // A copied screenshot: upload it like an attached photo.
      const image = disabled ? null : await Clipboard.getImageAsync({ format: 'png' });
      const data = image?.data.split(',')[1];
      if (!data) return toastFailure('Nothing to paste: the clipboard is empty or unavailable');
      const file = newReceivedFile(`pasted-${Date.now()}.png`);
      file.write(data, { encoding: 'base64' });
      receiveFiles({ files: [{ uri: file.uri, name: file.name, mimeType: 'image/png', size: file.size }] });
    } catch {
      toastFailure('Couldn’t read the clipboard. Paste into the box instead');
    }
  };
  const onTap = (x: number, y: number) => {
    terminal.tap(x, y);
    if (!readOnly) void terminal.fitToPhone();
  };
  const openShortcuts = () => {
    onOpenShortcuts();
    setShowShortcuts(true);
  };

  return (
    <>
      <View
        style={[styles.fill, { backgroundColor: theme.terminal.background }]}
        onLayout={({ nativeEvent: { layout } }) => {
          // A fold or a turn: this layout lands before the page refits, so the cover goes up first.
          if (terminalWidth.current > 0 && layout.width !== terminalWidth.current) terminal.coverRefit();
          terminalWidth.current = layout.width;
          setTerminalHeight(layout.height);
        }}
      >
        <Dimmed dimmed={disabled} style={styles.fill}>
          <Focusable style={styles.screen} preferred context="terminal" onActivate={() => sendKey(KEYS.enter)}>
            <TerminalTouchSurface rows={terminal.rows} onScrollLines={terminal.scrollLines} onTap={onTap} onPan={pans ? terminal.pan : undefined}>
              <TerminalWebView
                ref={terminal.webView}
                onMessage={terminal.onMessage}
                screenText={terminal.screenText}
                onProcessGone={terminal.reload}
              />
            </TerminalTouchSurface>
          </Focusable>
          {shown && controllerShown && !readOnly ? (
            <FloatingController onKey={sendKey} onScroll={terminal.scrollLines} layout={controllerLayout(terminalHeight, terminal.rows)} />
          ) : null}
          {ownerNoticeShown && terminal.sizeOwner ? (
            <Pressable
              testID="terminal-size-owner"
              accessibilityRole="button"
              onPress={terminal.fitToPhone}
              onLayout={({ nativeEvent }) => setOwnerNoticeHeight(Math.ceil(nativeEvent.layout.height))}
              style={[styles.sizeOwner, { backgroundColor: theme.colors.card }]}
            >
              <Text variant="footnote" numberOfLines={1}>{`Sized to fit ${terminal.sizeOwner.label || 'another screen'}. Tap to fit this phone.`}</Text>
            </Pressable>
          ) : null}
          {keyPad ? <KeyPad onKey={sendKey} onClose={() => setKeyPad(false)} /> : null}
          {shown && !terminal.atBottom ? (
            <LatestButton testID="terminal-scroll-bottom" accessibilityLabel="Scroll to bottom" onPress={terminal.scrollToBottom} />
          ) : null}
        </Dimmed>
        {/*
          Only a failure while connected replaces the screen; a mask covers a blank one, hiding the
          page's load and refit. A revisit masks with the rows it showed last time; a first open, or
          an agent this screen is starting, with skeleton lines, opaque from the first frame.
        */}
        {kept !== null ? (
          // An old screen dims like the live one once the computer is unreachable, so it never looks live.
          <Dimmed dimmed={!live} style={StyleSheet.absoluteFill}>
            <KeptScreen text={kept} rows={terminal.rows} height={terminalHeight} />
          </Dimmed>
        ) : null}
        <SkeletonSwap
          loading={(blank && !drawn && kept === null) || starting}
          skeleton={<TerminalSkeleton testID="terminal-skeleton" label="Loading terminal" style={StyleSheet.absoluteFill} />}
        >
          {null}
        </SkeletonSwap>
        {terminal.status === 'error' ? (
          <View style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: theme.terminal.background }]}>
            <ErrorState title="Terminal unavailable" error={terminal.error} onRetry={terminal.retry} testID="terminal-error" />
          </View>
        ) : stopped ? (
          <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.terminal.background }]}>
            <EmptyState testID="terminal-not-running" title="Not running" message={`This tab isn’t running on ${profile.label}. Its output shows here once someone starts it there.`} />
          </View>
        ) : blank && drawn ? (
          <View testID="terminal-refreshing" style={[StyleSheet.absoluteFill, { backgroundColor: theme.terminal.background }]} />
        ) : null}
        {terminal.status !== 'error' && !stopped ? (
          <RefitVeil active={terminal.refitting} text={terminal.screenText} rows={terminal.rows} height={terminalHeight} />
        ) : null}
      </View>
      {readOnly ? null : <>
      {/* The composer: a platform docked under the terminal. */}
      <View style={[styles.inputArea, { backgroundColor: theme.colors.card, borderTopLeftRadius: theme.radius.card, borderTopRightRadius: theme.radius.card }]} onLayout={({ nativeEvent }) => { composerHeight = nativeEvent.layout.height; }}>
        {dictation.saved ? <VoiceSavedNotice /> : null}
        <UploadReceipts receipts={uploads.receipts.filter(receipt => receipt.target.box === panel.id)} onCancel={uploads.cancel} onRetry={uploads.retry} />
        {voice.error ? <VoiceMessage testID="voice-error" variant="terminal" message={voice.error} onDismiss={voice.clearError} /> : null}
        <ContentReceiver accepts={ANY_FILE} enabled={!disabled} onReceive={receiveFiles}>
        <TerminalInputBar
          draft={draft}
          onChangeDraft={onChangeDraft}
          onSubmit={submit}
          sending={composer.sending}
          voice={voice}
          onAttach={() => (isDemoProfile(profile) ? explainDemoLimit('Sending files') : setShowAttach(true))}
          onPaste={() => void paste()}
          onShortcuts={openShortcuts}
          onCopy={() => setShowCopy(true)}
          onSetupVoice={() => dictation.openSetup()}
          onVoiceOptions={dictation.openOptions}
          controllerShown={controllerShown}
          onToggleController={() => setControllerShown(!controllerShown)}
          onSelectionChange={composer.onSelectionChange}
          selection={composer.selection}
          disabled={disabled}
        />
        </ContentReceiver>
        {composer.notice ? (
          <Pressable testID="send-error" onPress={() => composer.setNotice()} accessibilityHint="Dismiss">
            <Text variant="footnote" tone="danger">{composer.notice}</Text>
          </Pressable>
        ) : null}
        {uploads.pickError && uploads.pickErrorBox === panel.id ? (
          <Pressable testID="upload-pick-error" onPress={uploads.clearPickError} accessibilityHint="Dismiss">
            <Text variant="footnote" tone="danger">{uploads.pickError}</Text>
          </Pressable>
        ) : null}
      </View>
      <AttachSheet visible={showAttach} onClose={() => setShowAttach(false)} onPick={source => void uploads.attach(source, thisBox)} />
      <ShortcutsSheet
        visible={showShortcuts}
        onClose={() => setShowShortcuts(false)}
        shortcuts={shortcuts}
        loading={shortcutsLoading}
        onPick={insertText}
      />
      <DictationSheets sheets={dictation} voice={voice} />
      <CopySheet visible={showCopy} onClose={() => setShowCopy(false)} panelId={panel.id} screenText={terminal.screenText} />
      </>}
    </>
  );
}

/** The composer's last laid-out height, reserved while the next Pane loads so the terminal doesn't jump up when it arrives. */
let composerHeight = 104;

/** Lines the right stick scrolls per step (about 16 a second at its repeat rate). */
const SCROLL_LINES = 1;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flex: 1, flexDirection: 'row' },
  duoLeft: { flex: 0, width: DUO_LEFT },
  unseen: { opacity: 0 },
  focusMark: { height: 2 },
  hidden: { display: 'none' },
  // Over the whole row, and the split's other side.
  full: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, marginLeft: 0, paddingTop: 0 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  // The web app insets xterm 8 pt from the sides and top.
  screen: { flex: 1, paddingHorizontal: 8, paddingTop: 8 },
  inputArea: { paddingHorizontal: 12, paddingTop: 6, gap: 6 },
  beside: { marginLeft: 4 },
  sizeOwner: { position: 'absolute', left: 0, right: 0, bottom: 0, minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 },
});
