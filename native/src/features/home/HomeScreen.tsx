import { LegendList, type LegendListRef } from '@legendapp/list/react-native';
import { router } from 'expo-router';
import { use, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { canClose } from '@shared/approvalReceipts';
import { nextNeedsYou, type NeedsYouItem } from '@shared/controller/needsYou';

import { ScreenFocus } from '@/daemon';

import { buildAllMachinesList, feedsAnswered, RECENT_PREVIEW, recentlyOpened, type RecentRow } from '@/features/allMachines/allMachinesList';
import { AllMachinesNotes, allOffline, offlineAlert, openRecentRow, openWaitingRow, RecentRowView, waitingRowText } from '@/features/allMachines/AllMachinesRows';
import { ApprovalGroups } from '@/features/approvals/ApprovalGroups';
import { sessionKey } from '@/features/approvals/approvals';
import { notArchivedLine } from '@/features/approvals/archiveHold';
import { ArchiveUndoBar, useArchiveHold } from '@/features/approvals/ArchiveUndo';
import { approvalRowSpoken, ApprovalRowLines } from '@/features/approvals/ApprovalRowLines';
import { autopilotEntries, autopilotRowState, startBlocked } from '@/features/autopilot/autopilot';
import type { StripMenuItem } from '@/features/layout/StripMenuLayer';
import { AutopilotRow } from '@/features/autopilot/AutopilotRow';
import { FocusListContext } from '@/features/controller/focusContext';
import { Focusable } from '@/features/controller/Focusable';
import { useControllerActions } from '@/features/controller/useControllerActions';
import { useFocusList } from '@/features/controller/useFocusList';
import { useAutopilot, useAutopilotControl, useAutopilotSentinel, useOtherAutopilots } from '@/features/autopilot/hooks';
import { DemoBadge } from '@/features/demo/DemoBadge';
import { ConnectionBar, Dimmed } from '@/features/hosts/ConnectionStatus';
import { ReadOnlyChip } from '@/features/hosts/ReadOnlyChip';
import { BesideColumn, KeepsSidebar, useSidebarInset } from '@/features/layout/BesideColumn';
import { badgeCount, hasStatusColumn } from '@/features/layout/statusColumn';
import { ControlStrip, StripButton, useControlStrip } from '@/features/layout/ControlStrip';
import { MachineChips } from '@/features/machines/MachineChips';
import { ReplayLogo } from '@/features/launch/ReplayLogo';
import { AgentPromptActions } from '@/features/notify/AgentPromptActions';
import { useArchivedProjects } from '@/features/panes/hooks';
import { LoadingRows, Notice } from '@/features/panes/PaneKit';
import { buildSidebar, type SidebarItem, type SidebarSection } from '@/features/panes/paneList';
import { PaneRow } from '@/features/panes/PaneRow';
import { SidebarItemView, type SidebarItemContext } from '@/features/panes/SidebarItemView';
import { useSidebarSections } from '@/features/panes/sidebarSections';
import { useOpenSessions } from '@/features/panes/useOpenSessions';
import { HomeRail } from '@/features/layout/HomeRail';
import { railRecents } from '@/features/layout/railRecent';
import { OpenMark } from '@/features/layout/OpenMark';
import { InColumn, screenId, useOpenFromHome, useRail, useWideLayout } from '@/features/layout/wideLayout';
import { usePaneActions } from '@/features/panes/usePaneActions';
import { markNextFrame } from '@/features/perf/perfMarks';
import { useLiveMarks, useValueMark } from '@/features/perf/usePerfMarks';
import { symbolOn, useTheme } from '@/theme';
import { GroupedRow, Icon, pageStyle, SkeletonSwap, Text, toastFailure } from '@/ui';
import type { IconProps } from '@/ui/Icon';

import { ActivityRow, ApprovalRow, BoardHeader, BoardSkeleton, Card, CardSkeleton, EmptyCard, GroupRow, HistoryLine } from './BoardRows';
import { useBoardTile } from './boardTile';
import { bottomBarHeight, HomeBottomBar } from './HomeBottomBar';
import { homeScroll, useHomeView } from './homeView';
import { useFreshCounts, usePublishWaiting, useSeenWaiting } from './seenStore';
import { waitingThings } from './seenWaiting';
import { boardCounts, pinnedPanes, PINNED_PREVIEW, sessionWaiting, terminalWaiting, tilePanes, type PaneRecentRow } from './statusBoard';
import { StatusTiles } from './StatusTiles';
import { useHomeFeeds } from './useHomeData';
import { useOpenedOnPhone } from './useOpenedOnPhone';

/** A row of home's list: a Working or Pinned Pane, one of All machines' rows, or a search result. */
type HomeRow =
  | { kind: 'activity'; key: string; row: PaneRecentRow; index: number; count: number }
  | { kind: 'recent'; key: string; row: RecentRow; index: number; count: number }
  | { kind: 'sidebar'; key: string; item: SidebarItem; previous: SidebarItem | undefined; first: boolean };

const CLOSED: Record<SidebarSection, boolean> = { pinned: false, sessions: false, repositories: false, archived: false };

/** How many of the last opened a held Recent button offers. */
const RECENT_HELD = 5;

const SECTION_ROWS: ReadonlyArray<{ section: Exclude<SidebarSection, 'pinned'>; title: string; icon: Pick<IconProps, 'ios' | 'android'> }> = [
  { section: 'sessions', title: 'Sessions', icon: { ios: 'bubble.left', android: 'chat_bubble' } },
  { section: 'repositories', title: 'Repositories', icon: { ios: 'folder', android: 'folder' } },
  { section: 'archived', title: 'Archived', icon: { ios: 'archivebox', android: 'archive' } },
];

/**
 * Home, a status board: the Pane logo and a pill per machine, then four tiles counting what needs
 * you, what's working, what's ready and every Pane. Under the tiles sits Autopilot's bar for each
 * computer here that has it on, whichever tile is selected. The selected tile lists those below it: Needs you
 * holds the approvals, with Stale and Done today in one line that opens History; All
 * panes holds Pinned and the rows that open Sessions, Repositories and Archived. Search and + sit in a
 * bottom bar. With All selected the tiles sum every saved machine and rows carry their machine's mark.
 */
export function HomeScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // On the iPhone Duo, Home's buttons are in the sidebar (ControlStrip), and folded its rows stop at the sidebar.
  const strip = useControlStrip();
  const keptSidebar = useSidebarInset();
  // The same Home on both of the Duo's displays: Recent and Autopilot are buttons, in the sidebar when Home has it and in Home's bar when it doesn't (docked beside an open screen, or over a Pane).
  const duo = hasStatusColumn(insets);
  const barButtons = duo && !strip;
  const [brandWidth, setBrandWidth] = useState<number | null>(null);
  // In view: the phone's Home while nothing covers it, and the docked column always.
  const focused = use(ScreenFocus);
  const home = useHomeFeeds({ active: focused });
  const { here, all, feeds, chipMachines, current, presence, live, notice, retry } = home;
  const profile = here.profile;
  const autopilot = useAutopilot();
  // On All, Autopilot on the other saved computers too, read while Home is in view.
  const otherAutopilots = useOtherAutopilots(all ? home.saved.flatMap(machine => (machine.profile && !machine.current ? [machine.profile] : [])) : [], all && focused);
  const actions = usePaneActions();
  const open = useOpenFromHome();
  // Docked beside an open screen: Sessions, Repositories and Archived open in place.
  const inColumn = use(InColumn);
  // What is open beside the column: its rows are marked, on its own machine only.
  const openNow = useWideLayout(state => (inColumn ? state.open : null));
  const isOpen = (pathname: string, id: string, machineKey: string) => openNow !== null && machineKey === profile.id && openNow.pathname === pathname && screenId(openNow) === id;
  const rail = useRail();
  // + shows only while some machine here takes new work: a phone paired read-only can't create.
  const canCreate = all ? home.saved.some(machine => !machine.readOnly) : !current?.readOnly;
  const setCollapsed = useWideLayout(state => state.setCollapsed);
  const itemOpen = (item: SidebarItem) => (item.type === 'pane' ? isOpen('/pane/[paneId]', item.pane.id, profile.id) : item.type === 'session' ? isOpen('/session/[sessionId]', item.session.id, profile.id) : false);
  const tile = useBoardTile(state => state.tile);
  const selectTile = useBoardTile(state => state.select);
  const query = useHomeView(state => state.query);
  const setQuery = useHomeView(state => state.setQuery);
  const [refreshing, setRefreshing] = useState(false);
  const [recentExpanded, setRecentExpanded] = useState(false);
  const openedOnPhone = useOpenedOnPhone(state => state.opened);
  const openSessions = useOpenSessions(state => state.open[profile.id]) ?? [];
  const toggleSession = useOpenSessions(state => state.toggle);
  const pinnedExpanded = useSidebarSections(state => state.allPinned);
  const togglePinnedExpanded = useSidebarSections(state => state.toggleAllPinned);
  const expanded = useSidebarSections(state => state.expanded);
  const toggleSection = useSidebarSections(state => state.toggle);
  const searching = query.trim().length > 0;
  // The archive is read for a search, or by its own screen; the All panes tile counts it only once cached.
  const archived = useArchivedProjects(!all && (searching || (inColumn && expanded.archived)));
  const archiving = useArchiveHold();

  // Approvals swiped to Archive leave the list and its counts while held for Undo.
  const listed = buildAllMachinesList(feeds, '');
  const board = { ...listed, waiting: listed.waiting.filter(row => !archiving.hidden.has(row.key)) };
  // Their Panes still wait on those questions, not in the terminal.
  const held = listed.waiting.filter(row => archiving.hidden.has(row.key));
  // The board paints as soon as any machine answers, so a slow one never holds up the others.
  const loading = all ? feeds.every(feed => !feed.snapshot && feed.offlineSince === undefined && feed.error === undefined) : here.loading;
  // Counts, and the cards that say a list is empty, wait for every machine, so no zero shows that a
  // slower machine's answer would contradict. Needs you waits for the approvals too.
  const answered = feedsAnswered(feeds);
  const tally = boardCounts(board, held);
  const counts = loading || !answered.lists ? undefined : { ...tally, needs: answered.approvals ? tally.needs : undefined };
  // One machine's Home dims once its connection has been down past the grace window; All never dims as a whole.
  const dimmed = !all && !live;
  useValueMark('counts', counts ? `${counts.needs ?? '-'}/${counts.working}/${counts.pinned}/${counts.all}` : '-');
  useLiveMarks('home', !dimmed && !loading, Math.min(here.projects.dataUpdatedAt, here.statuses.dataUpdatedAt, here.notify.dataUpdatedAt));
  useEffect(() => markNextFrame(['launch', 'switch'], 'home-frame'), []);
  const machineOf = (key: string) => chipMachines.find(machine => machine.key === key);
  // On All, rows carry their machine's mark.
  const markOf = (key: string) => (all ? machineOf(key) : undefined);
  const sayOffline = offlineAlert(feeds, chipMachines);
  const waitingBySession = sessionWaiting(board, held);
  // A Session's count is a button of its own: the Session, on its newest approval.
  const openWaiting = (sessionId: string) => actions.openSessionApprovals(sessionId, here.notify.data);
  // What waits on you that the phone hasn't shown you yet ("+N"). The machines here whose lists are
  // all in decide what is gone; Needs you on screen shows everything, and its rows say which were new.
  const things = waitingThings(board, held);
  const complete = new Set(feeds.filter(feed => feed.snapshot && feed.offlineSince === undefined && !feed.waiting?.lists && !feed.waiting?.approvals).map(feed => feed.key));
  usePublishWaiting(things, complete);
  const showingNeeds = focused && tile === 'needs' && !searching && !rail;
  useEffect(() => (showingNeeds ? useSeenWaiting.getState().show('needs') : undefined), [showingNeeds]);
  const fresh = useFreshCounts();
  const justSeen = useSeenWaiting(state => state.justSeen);
  const freshPane = (machineKey: string, paneId: string) => fresh.byPane.get(`${machineKey}:${paneId}`) ?? 0;
  // The machine the phone is on, as Pinned, Sessions, Repositories and Archived list it.
  const statusOf = new Map(board.recent.flatMap(row => (row.type === 'pane' && row.machineKey === profile.id ? [[row.pane.id, row.pane] as const] : [])));
  const sidebar = (sidebarQuery: string, sections: Record<SidebarSection, boolean>) => buildSidebar({
    projects: here.projects.data ?? [],
    sessions: here.sessions.unavailable ? 'unavailable' : here.sessions.data?.sessions ?? (here.sessions.isError ? [] : undefined),
    sessionsError: here.sessions.isError && !here.sessions.unavailable ? here.sessions.error.message : undefined,
    archivedProjects: archived.data,
    archivedError: archived.isError ? archived.error.message : undefined,
    expanded: sections,
    openSessions,
    query: sidebarQuery,
    lookup: {
      status: paneId => statusOf.get(paneId)?.status ?? 'unknown',
      agent: paneId => statusOf.get(paneId)?.agent,
    },
  });
  const sidebarContext = (background?: string): SidebarItemContext => ({
    actions,
    background,
    waitingFor: sessionId => waitingBySession.get(sessionKey(profile.id, sessionId)) ?? 0,
    onOpenWaiting: openWaiting,
    freshFor: row => ('sessionId' in row ? fresh.bySession.get(sessionKey(profile.id, row.sessionId)) ?? 0 : freshPane(profile.id, row.paneId)),
    onToggleSection: toggleSection,
    onToggleSession: sessionId => toggleSession(profile.id, sessionId),
    retry: what => void (what === 'archived' ? archived.refetch() : here.sessions.refetch()),
  });

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([home.refetch(), autopilot.refetch(), ...otherAutopilots.map(other => other.refetch()), archived.isFetched ? archived.refetch() : undefined]);
    setRefreshing(false);
  };

  // What the list holds below its header.
  const rows: HomeRow[] = (() => {
    if (searching) {
      if (all) return buildAllMachinesList(feeds, query).recent.map((row, index, found) => ({ kind: 'recent', key: row.key, row, index, count: found.length }));
      // Every section, whatever the person last folded, so a match never hides under a header.
      const items = sidebar(query, { pinned: true, sessions: true, repositories: true, archived: true });
      return items.map((item, index) => ({ kind: 'sidebar', key: item.key, item, previous: items[index - 1], first: index === 0 }));
    }
    if (tile === 'working' || tile === 'pinned') {
      const panes = tile === 'working' ? tilePanes(board.recent, tile) : pinnedPanes(board.recent);
      return panes.map((row, index) => ({ kind: 'activity', key: row.key, row, index, count: panes.length }));
    }
    if (tile === 'all' && all) return board.recent.map((row, index) => ({ kind: 'recent', key: row.key, row, index, count: board.recent.length }));
    return [];
  })();

  // A Pane in a grouped list: Working, Pinned, or waiting in its terminal.
  const activityRow = (row: PaneRecentRow, index: number, count: number, tint = theme.colors.card) => {
    const swipes = row.machineKey === profile.id && !row.stale;
    return (
      <GroupedRow key={row.key} index={index} count={count} background={tint} inList style={styles.cardRow}>
        <OpenMark open={isOpen('/pane/[paneId]', row.pane.id, row.machineKey)}>
          <ActivityRow
            row={row}
            machine={markOf(row.machineKey)}
            background={tint}
            fresh={justSeen.has(row.key)}
            onPress={() => openRecentRow(row, profile.id, actions, sayOffline)}
            swipe={swipes ? {
              onTogglePinned: () => actions.togglePanePinned(row.pane.id),
              onArchive: () => actions.archivePane(row.pane),
              onTogglePaused: () => actions.setPanePaused(row.pane.id, !row.pane.paused),
            } : undefined}
          />
        </OpenMark>
      </GroupedRow>
    );
  };

  const renderRow = ({ item }: { item: HomeRow }) => {
    switch (item.kind) {
      case 'activity':
        return activityRow(item.row, item.index, item.count);
      case 'recent':
        return (
          <GroupedRow index={item.index} count={item.count} background={theme.colors.card} inList style={styles.cardRow}>
            <OpenMark open={item.row.type === 'pane' ? isOpen('/pane/[paneId]', item.row.pane.id, item.row.machineKey) : isOpen('/session/[sessionId]', item.row.session.id, item.row.machineKey)}>
              <RecentRowView row={item.row} waiting={item.row.type === 'session' ? waitingBySession.get(sessionKey(item.row.machineKey, item.row.session.id)) ?? 0 : 0} fresh={item.row.type === 'session' ? fresh.bySession.get(sessionKey(item.row.machineKey, item.row.session.id)) ?? 0 : freshPane(item.row.machineKey, item.row.pane.id)} machine={machineOf(item.row.machineKey)} currentKey={profile.id} actions={actions} background={theme.colors.card} onOpen={() => openRecentRow(item.row, profile.id, actions, sayOffline)} onOpenWaiting={openWaiting} />
            </OpenMark>
          </GroupedRow>
        );
      case 'sidebar':
        return (
          <View style={styles.below}>
            <OpenMark open={itemOpen(item.item)}>
              <SidebarItemView item={item.item} previous={item.previous} first={item.first} context={sidebarContext()} />
            </OpenMark>
          </View>
        );
    }
  };

  // Needs you: the approvals in the chosen sort, Panes waiting in their terminal (D-81), then the
  // line that opens History.
  const inTerminal = terminalWaiting(board, held);
  // + opens what waits on you, in Needs you's order: questions, then permission requests, then terminals, oldest first.
  const lastNeedsYou = useRef<string | null>(null);
  const openNextNeedsYou = () => {
    const items: (NeedsYouItem & { open: () => void })[] = [
      ...board.waiting.filter(row => !row.stale && (row.type !== 'question' || row.waiting)).map(row => ({
        id: row.key,
        kind: row.type === 'question' ? 'question' as const : 'permission' as const,
        since: row.at,
        open: () => openWaitingRow(row, 'waiting', profile.id, open),
      })),
      ...inTerminal.filter(row => !row.stale).map(row => ({
        id: row.key,
        kind: 'terminal' as const,
        since: row.pane.activeAt ?? 0,
        open: () => openRecentRow(row, profile.id, actions, sayOffline),
      })),
    ];
    const next = nextNeedsYou(items, lastNeedsYou.current);
    if (!next) return;
    lastNeedsYou.current = next.id;
    next.open();
  };
  const listRef = useRef<LegendListRef>(null);
  const focusList = useFocusList(listRef, bottomBarHeight(insets.bottom));
  useControllerActions('home', {
    'next-needs-you': () => openNextNeedsYou(),
    'open-recent': () => router.push('/recent'),
    'open-command-palette': () => {
      if (!focused) router.dismissTo('/');
      useWideLayout.getState().requestSearch();
    },
  }, 'always');
  const nothingWaiting = board.waiting.length + board.offline.length + inTerminal.length === 0;
  // The approvals card's amber: both lists wait on you.
  const needsTint = theme.colors.waitingCard;
  // Autopilot's bars sit under the tiles on every one of them: Home opens on All panes, so a bar
  // kept to Needs you is one most people never see.
  const autopilots = autopilotEntries([{ key: profile.id, snapshot: autopilot.data }, ...otherAutopilots], profile.id);
  const autopilotBars = autopilots.map(entry => (
    <View key={entry.machineKey} style={styles.autopilot}>
      <AutopilotRow snapshot={entry.snapshot} walkThese={tile === 'needs'} machine={markOf(entry.machineKey)} otherMachineKey={entry.here ? undefined : entry.machineKey} />
    </View>
  ));
  const firstAutopilot = autopilots[0];
  const needsYou = (
    <>
      <BoardHeader
        testID="approvals-header"
        title="Needs you"
        count={counts?.needs}
        right={(
          <Focusable onActivate={() => router.push('/sort-approvals')}>
          <Pressable
            testID="approvals-sort"
            accessibilityRole="button"
            accessibilityLabel="Sort approvals"
            hitSlop={8}
            onPress={() => router.push('/sort-approvals')}
            style={({ pressed }) => [styles.sortButton, { backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.card }]}
          >
            <Icon ios="arrow.up.arrow.down" android="swap_vert" size={14} color={theme.colors.textSecondary} />
          </Pressable>
          </Focusable>
        )}
      />
      <SkeletonSwap loading={nothingWaiting && !answered.approvals} skeleton={<CardSkeleton testID="approvals-skeleton" label="Loading approvals" />}>
        {board.waiting.length + board.offline.length > 0 ? (
          <ApprovalGroups
            entries={board.waiting}
            offline={board.offline}
            machineOf={machineOf}
            renderEntry={(row, list) => {
              const { title, detail } = waitingRowText(row);
              const id = row.type === 'question' ? `notify-row-${row.item.id}` : `permission-row-${row.request.sessionId}`;
              const machine = machineOf(row.machineKey);
              return (
                <>
                  <OpenMark open={row.type === 'question' && isOpen('/approval/[notifyId]', row.item.id, row.machineKey)}>
                    <ApprovalRow
                      testID={id}
                      title={title}
                      detail={detail}
                      below={row.type === 'question' ? <ApprovalRowLines item={row.item} testID={id} /> : undefined}
                      spoken={row.type === 'question' ? approvalRowSpoken(row.item) : undefined}
                      at={row.at}
                      machine={markOf(row.machineKey)}
                      stale={row.stale}
                      done={list === 'agent' || !row.waiting}
                      fresh={justSeen.has(row.key)}
                      onPress={() => openWaitingRow(row, list, profile.id, open)}
                      // The card's Close with no reason, for this machine's questions it can close.
                      onArchive={row.type === 'question' && list === 'waiting' && row.machineKey === profile.id && !row.stale && canClose(row.item) ? {
                        swipeId: row.item.id,
                        archive: () => archiving.archive({ key: row.key, id: row.item.id, title: row.item.title }),
                      } : undefined}
                      background={needsTint}
                    />
                  </OpenMark>
                  {row.type === 'question' && row.item.state === 'waiting' ? (
                    <AgentPromptActions item={row.item} inset={33} machine={row.machineKey === profile.id ? null : machine?.profile ?? null} />
                  ) : null}
                  {archiving.failed.has(row.key) ? (
                    <Notice testID={`approvals-archive-error-${row.key}`} danger message={notArchivedLine(archiving.failed.get(row.key) ?? '')} action={{ title: 'Dismiss', onPress: () => archiving.dismiss(row.key) }} />
                  ) : null}
                </>
              );
            }}
          />
        ) : null}
        {inTerminal.length > 0 ? (
          <View testID="needs-terminal" style={styles.terminalGroup}>
            <Text variant="footnote" tone="secondary" style={styles.groupLabel} accessibilityRole="header">{`Waiting in the terminal · ${inTerminal.length}`}</Text>
            {/* The board's own padding already insets the column; the rows bring the card. */}
            <View style={styles.flush}>{inTerminal.map((row, index) => activityRow(row, index, inTerminal.length, needsTint))}</View>
          </View>
        ) : null}
        {nothingWaiting ? (
          <EmptyCard testID="approvals-empty" title="Nothing needs you" detail={!all && current?.readOnly ? `This phone only watches ${current.name}, so its questions and permission requests stay there. Agents waiting in their terminal show here.` : 'Questions, permission requests and agents waiting in their terminal land here.'} />
        ) : null}
      </SkeletonSwap>
      <HistoryLine stale={board.staleQuestions.length} done={board.answered.length} onPress={() => router.push('/history')} />
    </>
  );

  // What was last opened on any device, above Pinned: three rows, Show more lists up to ten.
  const recentRows = recentlyOpened(board.recent, openedOnPhone);
  const shownRecent = recentExpanded ? recentRows : recentRows.slice(0, RECENT_PREVIEW);
  const recentMore = recentRows.length > RECENT_PREVIEW;
  // The card's rows, one group: its heading, the rows, and Show more.
  const recentRow = (row: RecentRow, index: number) => (
    <GroupedRow key={row.key} index={index + 1} count={shownRecent.length + (recentMore ? 2 : 1)}>
    <OpenMark open={row.type === 'pane' ? isOpen('/pane/[paneId]', row.pane.id, row.machineKey) : isOpen('/session/[sessionId]', row.session.id, row.machineKey)}>
      <RecentRowView
        idPrefix="recent"
        inCard
        row={row}
        at={row.openedAt}
        waiting={row.type === 'session' ? waitingBySession.get(sessionKey(row.machineKey, row.session.id)) ?? 0 : 0}
        fresh={row.type === 'session' ? fresh.bySession.get(sessionKey(row.machineKey, row.session.id)) ?? 0 : freshPane(row.machineKey, row.pane.id)}
        machine={markOf(row.machineKey)}
        currentKey={profile.id}
        actions={actions}
        onOpen={() => openRecentRow(row, profile.id, actions, sayOffline)}
        onOpenWaiting={openWaiting}
      />
    </OpenMark>
    </GroupedRow>
  );
  // On the iPhone Duo, Recent is a sidebar button, so Pinned leads the list.
  const recent = recentRows.length > 0 && !duo ? (
    <Card testID="home-recent" style={styles.cardGap}>
      <GroupRow testID="home-recent-header" icon={{ ios: 'clock', android: 'schedule' }} title="Recent" />
      {shownRecent.map(recentRow)}
      {recentMore ? (
        <Focusable onActivate={() => setRecentExpanded(!recentExpanded)}>
          <Pressable testID="home-recent-more" accessibilityRole="button" hitSlop={4} onPress={() => setRecentExpanded(!recentExpanded)} style={styles.more}>
            <Text variant="subhead" tone="accent">{recentExpanded ? 'Show less' : `Show ${recentRows.length - RECENT_PREVIEW} more`}</Text>
          </Pressable>
        </Focusable>
      ) : null}
    </Card>
  ) : null;

  // All panes on one machine: Recent, then Pinned in place, then rows that open Sessions, Repositories and Archived.
  const pinnedItems = (() => {
    const items = sidebar('', { pinned: true, sessions: false, repositories: false, archived: false });
    const end = items.findIndex((item, index) => index > 0 && item.type === 'section');
    return items[0]?.type === 'section' && items[0].section === 'pinned' ? items.slice(1, end === -1 ? undefined : end) : [];
  })();
  // Count and preview what is pinned: a pinned Session brings its nested Panes along.
  const isPinnedItem = (item: SidebarItem) => !(item.type === 'pane' && item.nested);
  const pinnedCount = pinnedItems.filter(isPinnedItem).length;
  const previewEnd = pinnedItems.findIndex((item, index) => isPinnedItem(item) && pinnedItems.slice(0, index).filter(isPinnedItem).length === PINNED_PREVIEW);
  const shownPinned = pinnedExpanded || previewEnd === -1 ? pinnedItems : pinnedItems.slice(0, previewEnd);
  const sessionCount = here.sessions.data?.sessions.filter(session => !session.archived).length;
  const archivedCount = archived.data
    ? archived.data.reduce((sum, project) => sum + (project.sessions ?? []).length, 0) + (here.sessions.data?.sessions.filter(session => session.archived).length ?? 0)
    : undefined;
  const allPanes = (
    <>
      {(here.projects.data ?? []).length === 0 && !here.projects.isError ? <Notice testID="panes-empty" message="No remote panes found on this host." /> : null}
      {recent}
      {pinnedItems.length > 0 ? (
        <Card testID="home-pinned" style={styles.cardGap}>
          <GroupRow testID="sidebar-section-pinned" icon={{ ios: 'pin', android: 'push_pin' }} title="Pinned" count={pinnedCount} open={expanded.pinned} onPress={() => toggleSection('pinned')} />
          {expanded.pinned ? shownPinned.map((item, index) => (
            <GroupedRow key={item.key} index={index + 1} count={shownPinned.length + (pinnedCount > PINNED_PREVIEW ? 2 : 1)}>
              <OpenMark open={itemOpen(item)}>
                {item.type === 'pane' && !item.nested ? (
                  <PaneRow
                    pane={item.pane}
                    label={item.pane.name}
                    detail={item.pane.projectName}
                    fresh={freshPane(profile.id, item.pane.id)}
                    background={theme.colors.card}
                    onOpen={() => actions.openPane(item.pane.id)}
                    onTogglePinned={() => actions.togglePanePinned(item.pane.id)}
                    onArchive={() => actions.archivePane(item.pane)}
                    onTogglePaused={() => actions.setPanePaused(item.pane.id, !item.pane.paused)}
                  />
                ) : <SidebarItemView item={item} previous={undefined} first={false} context={sidebarContext(theme.colors.card)} />}
              </OpenMark>
            </GroupedRow>
          )) : null}
          {expanded.pinned && pinnedCount > PINNED_PREVIEW ? (
            <Focusable onActivate={togglePinnedExpanded}>
              <Pressable testID="home-pinned-more" accessibilityRole="button" hitSlop={4} onPress={togglePinnedExpanded} style={styles.more}>
                <Text variant="subhead" tone="accent">{pinnedExpanded ? 'Show less' : `Show ${pinnedCount - PINNED_PREVIEW} more`}</Text>
              </Pressable>
            </Focusable>
          ) : null}
        </Card>
      ) : null}
      {SECTION_ROWS.filter(row => row.section !== 'sessions' || !here.sessions.unavailable).map(row => {
        const inPlace = inColumn && expanded[row.section];
        const items = inPlace ? sidebar('', { ...CLOSED, [row.section]: true }).filter(item => item.type !== 'section') : [];
        return (
          <Card key={row.section} style={styles.cardGap}>
            <GroupRow
              testID={`home-open-${row.section}`}
              icon={row.icon}
              title={row.title}
              count={row.section === 'sessions' ? sessionCount : row.section === 'repositories' ? here.projects.data?.length : archivedCount}
              open={inColumn ? inPlace : undefined}
              onPress={() => (inColumn ? toggleSection(row.section) : router.push({ pathname: '/panes/[section]', params: { section: row.section } }))}
            />
            {items.map((item, index) => (
              <GroupedRow key={item.key} index={index + 1} count={items.length + 1}>
                <OpenMark open={itemOpen(item)}>
                  <SidebarItemView item={item} previous={items[index - 1]} first={index === 0} context={sidebarContext(theme.colors.card)} />
                </OpenMark>
              </GroupedRow>
            ))}
          </Card>
        );
      })}
    </>
  );

  const tileTitle = tile === 'working' ? 'Working' : 'Pinned';
  const header = searching ? null : (
    <View>
      <StatusTiles counts={counts} fresh={fresh.total} selected={tile} onSelect={selectTile} />
      <View style={styles.below}>
        {duo ? null : autopilotBars}
        {tile === 'needs' ? needsYou
          : tile === 'all' ? (all ? <>{recent}<BoardHeader title={allOffline(feeds) ? 'Last seen' : 'All panes'} count={counts?.all} /></> : allPanes)
          : <BoardHeader title={tileTitle} count={counts?.[tile]} right={<Text variant="rowDetail" tone="muted">Newest first</Text>} />}
      </View>
    </View>
  );
  const empty = searching ? <Notice testID="panes-no-results" message={all ? `No panes match “${query}” on any machine.` : `No panes match “${query}”.`} />
    : !answered.lists ? null
    : tile === 'working' ? <EmptyCard testID="board-working-empty" title="Nothing working" detail="Panes show here while their agent works." />
    : tile === 'pinned' ? <EmptyCard testID="board-pinned-empty" title="Nothing pinned" detail="Pin a Pane to keep it here." />
    : null;

  // Until the board's first read lands, the tiles sit over a skeleton of what the selected one lists.
  const skeleton = searching ? <View style={styles.below}><LoadingRows /></View> : (
    <View>
      <StatusTiles counts={undefined} selected={tile} onSelect={selectTile} />
      <View style={styles.below}><BoardSkeleton groups={tile === 'all' && !all} /></View>
    </View>
  );
  const place = all ? 'all' : profile.id;
  const scroll = searching ? undefined : homeScroll(`${place}:${tile}:${rows.length}`);
  const list = (
    // The skeleton draws the tiles too, so the board doesn't fade them in again.
    <SkeletonSwap loading={loading} skeleton={skeleton} style={styles.fill} fade={false}>
      <FocusListContext value={focusList}>
      <LegendList
        ref={listRef}
        // All and each machine keep their own place.
        key={place}
        // Back where it was on this list, header height included, or the offset stops where the rows
        // alone would end. Search results draw no header and always start at the top.
        initialScrollOffset={scroll?.offset ?? 0}
        estimatedHeaderSize={scroll?.headerSize}
        onMetricsChange={({ headerSize }) => { if (scroll) scroll.headerSize = headerSize; }}
        onScroll={event => { if (scroll) scroll.offset = Math.max(0, event.nativeEvent.contentOffset.y); }}
        testID="panes-list"
        data={rows}
        keyExtractor={row => row.key}
        getItemType={row => row.kind}
        // All's rows carry a second line.
        estimatedItemSize={tile === 'all' && all ? 60 : 52}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        // Search results scroll clear of the keyboard.
        automaticallyAdjustKeyboardInsets
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        style={styles.fill}
        contentContainerStyle={[{ paddingBottom: bottomBarHeight(insets.bottom) + 12 }]}
        ListHeaderComponent={header}
        ListEmptyComponent={empty ? <View style={searching ? undefined : styles.below}>{empty}</View> : null}
        renderItem={renderRow}
      />
      </FocusListContext>
    </SkeletonSwap>
  );

  const requestSearch = useWideLayout(state => state.requestSearch);
  const openAutopilot = firstAutopilot ? () => (firstAutopilot.here
    ? open({ pathname: '/autopilot', params: {} })
    : router.push({ pathname: '/open', params: { host: firstAutopilot.machineKey, autopilot: '1' } })) : undefined;
  const autopilotState = firstAutopilot ? autopilotRowState(firstAutopilot.snapshot) : undefined;
  // What Autopilot has put to the person and not had answered.
  const autopilotNeeds = firstAutopilot && firstAutopilot.snapshot.state !== 'stopped' ? firstAutopilot.snapshot.stack.entries.filter(entry => entry.doneAt === undefined).length : 0;
  // Held, Autopilot's button offers its controls for the connected computer's Autopilot; held, Settings offers its pages.
  const pauseAutopilot = useAutopilotControl('pause');
  const resumeAutopilot = useAutopilotControl('go-on');
  const startAutopilot = useAutopilotControl('start');
  const sentinel = useAutopilotSentinel();
  const autopilotHeld: StripMenuItem[] = [];
  if (openAutopilot && firstAutopilot) {
    const snapshot = firstAutopilot.snapshot;
    autopilotHeld.push({ id: 'open', title: 'Open Autopilot', ios: 'airplane', android: 'flight', onPress: openAutopilot });
    if (firstAutopilot.here) {
      if (snapshot.state === 'running') autopilotHeld.push({ id: 'pause', title: 'Pause', ios: 'pause', android: 'pause', onPress: () => pauseAutopilot.mutate([], { onError: error => toastFailure('Autopilot didn’t pause', error) }) });
      if (snapshot.state === 'paused') autopilotHeld.push({ id: 'go-on', title: 'Go on', ios: 'play', android: 'play_arrow', onPress: () => resumeAutopilot.mutate([], { onError: error => toastFailure('Autopilot didn’t go on', error) }) });
      if (snapshot.state === 'stopped' && !startBlocked(snapshot)) autopilotHeld.push({ id: 'start', title: 'Start Autopilot', ios: 'play', android: 'play_arrow', onPress: () => startAutopilot.mutate([], { onError: error => toastFailure('Autopilot didn’t start', error) }) });
      if (snapshot.sentinel) autopilotHeld.push({ id: 'sentinel-off', title: 'Turn Sentinel off', ios: 'shield.slash', android: 'remove_moderator', onPress: () => sentinel.mutate([false], { onError: error => toastFailure('Sentinel didn’t turn off', error) }) });
      else if (!startBlocked(snapshot)) autopilotHeld.push({ id: 'sentinel-on', title: 'Turn Sentinel on', ios: 'shield', android: 'shield', onPress: () => sentinel.mutate([true], { onError: error => toastFailure('Sentinel didn’t turn on', error) }) });
    }
    if (autopilotNeeds > 0) autopilotHeld.push({ id: 'needs', title: `Answer ${autopilotNeeds} waiting`, ios: 'bubble.left', android: 'chat_bubble', onPress: openAutopilot });
  }
  const settingsHeld: StripMenuItem[] = [
    { id: 'settings', title: 'Settings', ios: 'gearshape', android: 'settings', onPress: () => router.push('/settings') },
    { id: 'theme', title: 'Theme', ios: 'paintbrush', android: 'palette', onPress: () => router.push('/settings/theme') },
    { id: 'notifications', title: 'Notifications', ios: 'bell', android: 'notifications', onPress: () => router.push('/settings/notifications') },
    { id: 'voice', title: 'Dictation', ios: 'mic', android: 'mic', onPress: () => router.push('/settings/voice') },
    { id: 'shortcuts', title: 'Shortcuts', ios: 'bolt', android: 'bolt', onPress: () => router.push('/settings/shortcuts') },
    { id: 'computers', title: 'Computers', ios: 'desktopcomputer', android: 'computer', onPress: () => router.push('/computers') },
  ];
  // Held, New starts one kind or the other, and Recent opens one of the last few straight away.
  const newHeld: StripMenuItem[] = [
    { id: 'session', title: 'New Session', ios: 'bubble.left', android: 'chat_bubble', onPress: () => router.push({ pathname: '/new', params: { kind: 'session' } }) },
    { id: 'pane', title: 'New Pane', ios: 'apple.terminal', android: 'terminal', onPress: () => router.push({ pathname: '/new', params: { kind: 'pane' } }) },
  ];
  const recentHeld: StripMenuItem[] = recentRows.slice(0, RECENT_HELD).map(row => ({
    id: row.key,
    title: row.type === 'pane' ? row.pane.name : row.session.name || 'Untitled',
    ios: row.type === 'pane' ? 'apple.terminal' : 'bubble.left',
    android: row.type === 'pane' ? 'terminal' : 'chat_bubble',
    onPress: () => openRecentRow(row, profile.id, actions, sayOffline),
  }));
  if (rail) {
    return (
      <HomeRail
        counts={counts}
        fresh={fresh.total}
        recent={railRecents(recentRows, {
          waitingIn: row => waitingBySession.get(sessionKey(row.machineKey, row.session.id)) ?? 0,
          isOpen: row => row.type === 'pane' ? isOpen('/pane/[paneId]', row.pane.id, row.machineKey) : isOpen('/session/[sessionId]', row.session.id, row.machineKey),
        }).map(({ row, ...item }) => ({
          ...item,
          onOpen: () => openRecentRow(row, profile.id, actions, sayOffline),
          onOpenWaiting: row.type === 'session' && row.machineKey === profile.id && !row.stale ? () => openWaiting(row.session.id) : undefined,
        }))}
        onExpand={() => setCollapsed(false)}
        onSelectTile={next => {
          selectTile(next);
          setCollapsed(false);
        }}
        onSearch={() => setCollapsed(false, { search: true })}
        onAutopilot={openAutopilot}
        canCreate={canCreate}
      />
    );
  }

  return (
    <KeepsSidebar>
    <View style={[styles.fill, pageStyle(theme.colors, true), keptSidebar]}>
      {/* Everything but the strip is in this view, which ends at the sidebar: padding alone does not hold back
          what is placed on the root's edges (the search bar across all computers, the Undo toast). */}
      <View style={styles.fill}>
      <BesideColumn>
      <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
        <View
          // Flows wait on the connection through this id.
          testID={`connection-status-${presence}`}
          style={styles.brand}
          onLayout={({ nativeEvent: { layout } }) => setBrandWidth(layout.width)}
          accessible
          accessibilityRole="header"
          accessibilityLabel={`Pane on ${current?.name ?? profile.label}`}
        >
          <ReplayLogo />
          {/* Beside a row of buttons in a narrow column the name has no room: the mark alone, rather than "P…". */}
          {brandWidth !== null && brandWidth < BRAND_ROOM * theme.uiScale ? null : <Text variant="title" numberOfLines={1} style={styles.brandTitle}>Pane</Text>}
        </View>
        {!all && current?.readOnly ? <ReadOnlyChip /> : null}
        <DemoBadge />
        {/* Beside an open screen, Home collapses to its rail; with nothing open there is nothing to widen. */}
        {openNow ? (
          <Pressable
            testID="home-collapse"
            accessibilityRole="button"
            accessibilityLabel="Collapse Home"
            hitSlop={4}
            onPress={() => setCollapsed(true)}
            style={({ pressed }) => [styles.roundButton, { backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.card }]}
          >
            <Icon ios="sidebar.left" android="left_panel_close" size={17} color={theme.colors.text} />
          </Pressable>
        ) : null}
        {barButtons && openAutopilot && autopilotState ? (
          <Pressable
            testID="home-bar-autopilot"
            accessibilityRole="button"
            accessibilityLabel={['Autopilot', autopilotState.kind === 'start' ? 'not started' : autopilotState.kind === 'paused' ? 'paused' : autopilotState.kind === 'sentinel' ? 'Sentinel on' : 'running', autopilotNeeds > 0 ? `${autopilotNeeds} waiting for you` : null].filter(Boolean).join(', ')}
            hitSlop={4}
            onPress={openAutopilot}
            style={({ pressed }) => [styles.roundButton, { backgroundColor: autopilotState.kind === 'start' ? (pressed ? theme.colors.surfacePressed : theme.colors.card) : theme.colors.autopilot, opacity: pressed ? 0.8 : 1 }]}
          >
            <Icon
              ios={autopilotState.kind === 'sentinel' ? 'shield.fill' : autopilotState.kind === 'paused' ? 'pause.fill' : 'airplane'}
              android={autopilotState.kind === 'sentinel' ? 'shield' : autopilotState.kind === 'paused' ? 'pause' : 'flight'}
              size={17}
              color={autopilotState.kind === 'start' ? theme.colors.autopilot : symbolOn(theme.colors.autopilot)}
            />
            {autopilotNeeds > 0 ? (
              <View style={[styles.barBadge, { backgroundColor: theme.colors.card, borderColor: theme.colors.autopilot }]}>
                <Text maxScale={1.2} numberOfLines={1} style={[styles.barBadgeText, { color: theme.colors.text }]}>{badgeCount(autopilotNeeds)}</Text>
              </View>
            ) : null}
          </Pressable>
        ) : null}
        {barButtons ? (
          <Pressable
            testID="home-bar-recent"
            accessibilityRole="button"
            accessibilityLabel="Recent"
            hitSlop={4}
            onPress={() => router.push('/recent')}
            style={({ pressed }) => [styles.roundButton, { backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.card }]}
          >
            <Icon ios="clock" android="schedule" size={17} color={theme.colors.text} />
          </Pressable>
        ) : null}
        {strip ? null : <Pressable
          testID="open-settings"
          accessibilityRole="button"
          accessibilityLabel="Settings"
          hitSlop={4}
          onPress={() => router.push('/settings')}
          style={({ pressed }) => [styles.roundButton, { backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.card }]}
        >
          <Icon ios="gearshape" android="settings" size={17} color={theme.colors.text} />
        </Pressable>}
      </View>
      <MachineChips machines={chipMachines} showAll={home.showAll} />
      </BesideColumn>
      <ConnectionBar notice={notice} onRetry={retry} />
      {all ? (
        <>
          <AllMachinesNotes feeds={feeds} machines={chipMachines} currentKey={profile.id} />
          {list}
        </>
      ) : (
        // The last screen stays, dimmed and untouchable, while the machine isn't connected, search and
        // + included. The pills above stay live, so you can switch away from a machine that is down.
        <Dimmed dimmed={dimmed} style={styles.fill}>
          {/* The Panes read failed: say why above the tiles, which still count what the other reads found. */}
          {here.projects.isError ? (
            <View style={styles.note}>
              <Notice testID="home-read-error" danger message={here.projects.error.message} action={{ title: 'Try again', onPress: () => void here.projects.refetch() }} />
            </View>
          ) : null}
          {list}
          <HomeBottomBar query={query} onQuery={setQuery} canCreate={canCreate} />
        </Dimmed>
      )}
      {all ? <HomeBottomBar query={query} onQuery={setQuery} canCreate={canCreate} /> : null}
      <ArchiveUndoBar held={archiving.held} onUndo={archiving.undo} bottom={bottomBarHeight(insets.bottom) + 8} />
      </View>
      {/* The iPhone Duo's sidebar: Settings under the status column; at the bottom Autopilot on its own, then New, search, Recent and History as one group. */}
      <ControlStrip
        // Autopilot on its own above the group, in its colour. It shows its state, and moves while there is
        // something to know: a slow ring while Sentinel is on, a quick one and a count while it waits for an answer.
        more={openAutopilot && autopilotState ? (
          <StripButton
            testID="home-strip-autopilot"
            ios={autopilotState.kind === 'sentinel' ? 'shield.fill' : autopilotState.kind === 'paused' ? 'pause.fill' : 'airplane'}
            android={autopilotState.kind === 'sentinel' ? 'shield' : autopilotState.kind === 'paused' ? 'pause' : 'flight'}
            label={['Autopilot', autopilotState.kind === 'start' ? 'not started' : autopilotState.kind === 'paused' ? 'paused' : autopilotState.kind === 'sentinel' ? 'Sentinel on' : 'running', autopilotNeeds > 0 ? `${autopilotNeeds} waiting for you` : null].filter(Boolean).join(', ')}
            fill={autopilotState.kind === 'start' ? undefined : theme.colors.autopilot}
            tint={theme.colors.autopilot}
            badge={badgeCount(autopilotNeeds)}
            pulse={autopilotNeeds > 0 ? 'urgent' : autopilotState.kind === 'sentinel' ? 'calm' : undefined}
            held={autopilotHeld}
            onPress={openAutopilot}
          />
        ) : undefined}
        group={[
          // Like the + under Dimmed: nothing to start on a computer that isn't connected.
          canCreate ? <StripButton key="new" testID="home-new" ios="plus" android="add" label="New" hint="Starts a Session or a Pane" tint={theme.colors.accent} disabled={dimmed} held={dimmed ? undefined : newHeld} onPress={() => router.push('/new')} /> : null,
          <StripButton key="search" testID="home-strip-search" ios="magnifyingglass" android="search" label="Search panes" onPress={requestSearch} />,
          <StripButton key="recent" testID="home-strip-recent" ios="clock" android="schedule" label="Recent" held={recentHeld} onPress={() => router.push('/recent')} />,
          <StripButton key="history" testID="home-strip-history" ios="tray.full" android="inventory_2" label="History" onPress={() => router.push('/history')} />,
        ]}
      >
        <StripButton testID="open-settings" ios="gearshape" android="settings" label="Settings" held={settingsHeld} onPress={() => router.push('/settings')} />
      </ControlStrip>
    </View>
    </KeepsSidebar>
  );
}

/** The least width that holds the mark and "Pane" whole, at the default text size. */
const BRAND_ROOM = 100;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: 16, paddingBottom: 8 },
  brand: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9 },
  brandTitle: { flexShrink: 1, fontSize: 21, letterSpacing: -0.2, fontWeight: '700' },
  barBadge: { position: 'absolute', top: -4, right: -6, minWidth: 18, height: 18, borderRadius: 9, borderWidth: 1.5, paddingHorizontal: 3, alignItems: 'center', justifyContent: 'center' },
  barBadgeText: { fontSize: 10, lineHeight: 13, fontWeight: '700' },
  roundButton: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  // The tiles bring their own 12 pt sides; everything below them sits in the same column.
  below: { paddingHorizontal: 12 },
  autopilot: { marginTop: 12 },
  sortButton: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  cardGap: { marginTop: 12 },
  cardRow: { marginHorizontal: 12, overflow: 'hidden' },
  terminalGroup: { gap: 4, marginTop: 8 },
  groupLabel: { fontWeight: '600', paddingHorizontal: 4, minHeight: 22, textAlignVertical: 'center' },
  flush: { marginHorizontal: -12 },
  note: { marginHorizontal: 16, marginBottom: 8 },
  more: { minHeight: 40, justifyContent: 'center', paddingLeft: 36 },
});
