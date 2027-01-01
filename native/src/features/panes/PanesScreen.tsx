import type { LegendListRef } from '@legendapp/list/react-native';
import { router, Stack, useIsFocused } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { buildAllMachinesList, feedsAnswered, RECENT_PREVIEW, recentlyOpened, type RecentRow } from '@/features/allMachines/allMachinesList';
import { AllMachinesNotes, allOffline, offlineAlert, openRecentRow, RecentRowView } from '@/features/allMachines/AllMachinesRows';
import { noteScroll, takeScroll } from '@/features/app/keptScroll';
import { sessionKey } from '@/features/approvals/approvals';
import { Focusable } from '@/features/controller/Focusable';
import { FocusListContext } from '@/features/controller/focusContext';
import { useFocusList } from '@/features/controller/useFocusList';
import { ActivityRow, BoardHeader, BoardSkeleton, Card, GroupRow } from '@/features/home/BoardRows';
import { SearchField } from '@/features/home/SearchField';
import { useSidebarInset } from '@/features/layout/BesideColumn';
import { pinnedPanes, PINNED_PREVIEW } from '@/features/home/statusBoard';
import { useBoard } from '@/features/home/useBoard';
import { useHomeFeeds } from '@/features/home/useHomeData';
import { useOpenedOnPhone } from '@/features/home/useOpenedOnPhone';
import { ConnectionBar, Dimmed } from '@/features/hosts/ConnectionStatus';
import { LegendList } from '@/features/layout/scrollBar';
import { useTheme } from '@/theme';
import { GroupedRow, Icon, SkeletonSwap, Text } from '@/ui';
import type { IconProps } from '@/ui/Icon';

import { useArchivedProjects } from './hooks';
import { Notice } from './PaneKit';
import { buildSidebar, type SidebarItem, type SidebarSection } from './paneList';
import { PaneRow } from './PaneRow';
import { SidebarItemView, type SidebarItemContext } from './SidebarItemView';
import { useSidebarSections } from './sidebarSections';
import { useOpenSessions } from './useOpenSessions';
import { usePaneActions } from './usePaneActions';

/** A row of the list: one of All machines' Panes and Sessions, or one machine's search result. */
type PanesRow =
  | { kind: 'recent'; key: string; row: RecentRow; index: number; count: number }
  | { kind: 'sidebar'; key: string; item: SidebarItem; previous: SidebarItem | undefined; first: boolean };

const SECTION_ROWS: ReadonlyArray<{ section: Exclude<SidebarSection, 'pinned'>; title: string; icon: Pick<IconProps, 'ios' | 'android'> }> = [
  { section: 'sessions', title: 'Sessions', icon: { ios: 'bubble.left', android: 'chat_bubble' } },
  { section: 'repositories', title: 'Repositories', icon: { ios: 'folder', android: 'folder' } },
  { section: 'archived', title: 'Archived', icon: { ios: 'archivebox', android: 'archive' } },
];

const SCROLL_KEY = 'panes';

/**
 * Panes and repositories, from Home's machine menu: what was opened last, what is pinned, then on
 * one machine the rows that open Sessions, Repositories and Archived, and on All machines every
 * Pane and Session by newest activity. Its search covers Panes too, which Home's doesn't.
 */
export function PanesScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const home = useHomeFeeds({ active: useIsFocused() });
  const { here, all, feeds, chipMachines, current, live, notice, retry } = home;
  const { board, waitingBySession, fresh } = useBoard(feeds);
  const currentKey = here.profile.id;
  const actions = usePaneActions();
  const [query, setQuery] = useState('');
  const searching = query.trim().length > 0;
  const [recentExpanded, setRecentExpanded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const openedOnPhone = useOpenedOnPhone(state => state.opened);
  const openSessions = useOpenSessions(state => state.open[currentKey]) ?? [];
  const toggleSession = useOpenSessions(state => state.toggle);
  const pinnedOpen = useSidebarSections(state => state.expanded.pinned);
  const allPinned = useSidebarSections(state => state.allPinned);
  const toggleAllPinned = useSidebarSections(state => state.toggleAllPinned);
  const toggleSection = useSidebarSections(state => state.toggle);
  // The archive is read for a search, or by its own screen; its count shows once it has been read.
  const archived = useArchivedProjects(!all && searching);
  const canCreate = all ? home.saved.some(machine => !machine.readOnly) : !current?.readOnly;
  // The list paints as soon as any machine answers, so a slow one never holds up the others.
  const loading = all ? feeds.every(feed => !feed.snapshot && feed.offlineSince === undefined && feed.error === undefined) : here.loading;

  const machineOf = (key: string) => chipMachines.find(machine => machine.key === key);
  const sayOffline = offlineAlert(feeds, chipMachines);
  const openWaiting = (sessionId: string) => actions.openSessionApprovals(sessionId, here.notify.data);
  const freshPane = (machineKey: string, paneId: string) => fresh.byPane.get(`${machineKey}:${paneId}`) ?? 0;
  const statusOf = new Map(board.recent.flatMap(row => (row.type === 'pane' && row.machineKey === currentKey ? [[row.pane.id, row.pane] as const] : [])));
  const sidebar = (sidebarQuery: string, expanded: Record<SidebarSection, boolean>) => buildSidebar({
    projects: here.projects.data ?? [],
    sessions: here.sessions.unavailable ? 'unavailable' : here.sessions.data?.sessions ?? (here.sessions.isError ? [] : undefined),
    sessionsError: here.sessions.isError && !here.sessions.unavailable ? here.sessions.error.message : undefined,
    archivedProjects: archived.data,
    archivedError: archived.isError ? archived.error.message : undefined,
    expanded,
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
    waitingFor: sessionId => waitingBySession.get(sessionKey(currentKey, sessionId)) ?? 0,
    onOpenWaiting: openWaiting,
    freshFor: row => ('sessionId' in row ? fresh.bySession.get(sessionKey(currentKey, row.sessionId)) ?? 0 : freshPane(currentKey, row.paneId)),
    onToggleSection: toggleSection,
    onToggleSession: sessionId => toggleSession(currentKey, sessionId),
    retry: what => void (what === 'archived' ? archived.refetch() : here.sessions.refetch()),
  });

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([home.refetch(), archived.isFetched ? archived.refetch() : undefined]).catch(() => undefined);
    setRefreshing(false);
  };

  const rows: PanesRow[] = (() => {
    if (all) {
      const found = searching ? buildAllMachinesList(feeds, query).recent : board.recent;
      return found.map((row, index) => ({ kind: 'recent', key: row.key, row, index, count: found.length }));
    }
    if (!searching) return [];
    // Every section, whatever the person last folded, so a match never hides under a header.
    const items = sidebar(query, { pinned: true, sessions: true, repositories: true, archived: true });
    return items.map((item, index) => ({ kind: 'sidebar', key: item.key, item, previous: items[index - 1], first: index === 0 }));
  })();

  const recentRowView = (row: RecentRow, inCard: boolean) => (
    <RecentRowView
      idPrefix={inCard ? 'recent' : undefined}
      inCard={inCard}
      row={row}
      at={inCard ? row.openedAt : undefined}
      waiting={row.type === 'session' ? waitingBySession.get(sessionKey(row.machineKey, row.session.id)) ?? 0 : 0}
      fresh={row.type === 'session' ? fresh.bySession.get(sessionKey(row.machineKey, row.session.id)) ?? 0 : freshPane(row.machineKey, row.pane.id)}
      machine={all ? machineOf(row.machineKey) : undefined}
      // Nothing here pairs a colour with a name.
      named={all}
      currentKey={currentKey}
      actions={actions}
      background={theme.colors.card}
      onOpen={() => openRecentRow(row, currentKey, actions, sayOffline)}
      onOpenWaiting={openWaiting}
    />
  );

  // What was last opened on any device: three rows, Show more lists up to ten.
  const recentRows = recentlyOpened(board.recent, openedOnPhone);
  const shownRecent = recentExpanded ? recentRows : recentRows.slice(0, RECENT_PREVIEW);
  const recentMore = recentRows.length > RECENT_PREVIEW;
  const recent = recentRows.length > 0 ? (
    <Card testID="home-recent" style={styles.cardGap}>
      <GroupRow testID="home-recent-header" icon={{ ios: 'clock', android: 'schedule' }} title="Recent" />
      {shownRecent.map((row, index) => (
        <GroupedRow key={row.key} index={index + 1} count={shownRecent.length + (recentMore ? 2 : 1)}>{recentRowView(row, true)}</GroupedRow>
      ))}
      {recentMore ? <MoreRow testID="home-recent-more" open={recentExpanded} more={recentRows.length - RECENT_PREVIEW} onPress={() => setRecentExpanded(!recentExpanded)} /> : null}
    </Card>
  ) : null;

  // Pinned on one machine is the sidebar's section; a pinned Session brings its nested Panes along.
  const pinnedItems = (() => {
    if (all) return [];
    const items = sidebar('', { pinned: true, sessions: false, repositories: false, archived: false });
    const end = items.findIndex((item, index) => index > 0 && item.type === 'section');
    return items[0]?.type === 'section' && items[0].section === 'pinned' ? items.slice(1, end === -1 ? undefined : end) : [];
  })();
  const isPinnedItem = (item: SidebarItem) => !(item.type === 'pane' && item.nested);
  const previewEnd = pinnedItems.findIndex((item, index) => isPinnedItem(item) && pinnedItems.slice(0, index).filter(isPinnedItem).length === PINNED_PREVIEW);
  const pinnedRows = all ? pinnedPanes(board.recent) : [];
  const pinnedCount = all ? pinnedRows.length : pinnedItems.filter(isPinnedItem).length;
  const pinnedViews: { key: string; view: ReactNode }[] = all
    ? (allPinned ? pinnedRows : pinnedRows.slice(0, PINNED_PREVIEW)).map(row => ({
      key: row.key,
      view: <ActivityRow row={row} machine={machineOf(row.machineKey)} background={theme.colors.card} onPress={() => openRecentRow(row, currentKey, actions, sayOffline)} />,
    }))
    : (allPinned || previewEnd === -1 ? pinnedItems : pinnedItems.slice(0, previewEnd)).map(item => ({
      key: item.key,
      view: item.type === 'pane' && !item.nested ? (
        <PaneRow
          pane={item.pane}
          label={item.pane.name}
          detail={item.pane.projectName}
          fresh={freshPane(currentKey, item.pane.id)}
          background={theme.colors.card}
          onOpen={() => actions.openPane(item.pane.id)}
          onTogglePinned={() => actions.togglePanePinned(item.pane.id)}
          onArchive={() => actions.archivePane(item.pane)}
          onTogglePaused={() => actions.setPanePaused(item.pane.id, !item.pane.paused)}
        />
      ) : <SidebarItemView item={item} previous={undefined} first={false} context={sidebarContext(theme.colors.card)} />,
    }));
  const pinned = pinnedCount > 0 ? (
    <Card testID="home-pinned" style={styles.cardGap}>
      <GroupRow testID="sidebar-section-pinned" icon={{ ios: 'pin', android: 'push_pin' }} title="Pinned" count={pinnedCount} open={pinnedOpen} onPress={() => toggleSection('pinned')} />
      {pinnedOpen ? pinnedViews.map(({ key, view }, index) => (
        <GroupedRow key={key} index={index + 1} count={pinnedViews.length + (pinnedCount > PINNED_PREVIEW ? 2 : 1)}>{view}</GroupedRow>
      )) : null}
      {pinnedOpen && pinnedCount > PINNED_PREVIEW ? <MoreRow testID="home-pinned-more" open={allPinned} more={pinnedCount - PINNED_PREVIEW} onPress={toggleAllPinned} /> : null}
    </Card>
  ) : null;

  const counts: Record<Exclude<SidebarSection, 'pinned'>, number | undefined> = {
    sessions: here.sessions.data?.sessions.filter(session => !session.archived).length,
    repositories: here.projects.data?.length,
    archived: archived.data
      ? archived.data.reduce((sum, project) => sum + (project.sessions ?? []).length, 0) + (here.sessions.data?.sessions.filter(session => session.archived).length ?? 0)
      : undefined,
  };
  const header = searching ? null : (
    <View>
      {recent}
      {pinned}
      {all ? (
        <BoardHeader title={allOffline(feeds) ? 'Last seen' : 'All Panes and Sessions'} count={feedsAnswered(feeds).lists ? board.recent.length : undefined} />
      ) : SECTION_ROWS.filter(row => row.section !== 'sessions' || !here.sessions.unavailable).map(row => (
        <Card key={row.section} style={styles.cardGap}>
          <GroupRow testID={`home-open-${row.section}`} icon={row.icon} title={row.title} count={counts[row.section]} onPress={() => router.push({ pathname: '/panes/[section]', params: { section: row.section } })} />
        </Card>
      ))}
    </View>
  );

  const inset = useSidebarInset();
  const listRef = useRef<LegendListRef>(null);
  const focusList = useFocusList(listRef);
  const [initialScroll] = useState(() => takeScroll(SCROLL_KEY));
  const list = (
    <SkeletonSwap loading={loading} skeleton={<View style={styles.content}><BoardSkeleton groups={!all} /></View>} style={styles.fill}>
      <FocusListContext value={focusList}>
        <LegendList
          ref={listRef}
          // As on Home: an emptied Legend List draws none of the rows that come back.
          key={rows.length === 0 ? 'empty' : 'rows'}
          testID="panes-list"
          data={rows}
          keyExtractor={row => row.key}
          getItemType={row => row.kind}
          estimatedItemSize={all ? 60 : 52}
          initialScrollOffset={initialScroll}
          onScroll={event => noteScroll(SCROLL_KEY, event.nativeEvent.contentOffset.y)}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          refreshing={refreshing}
          onRefresh={() => void refresh()}
          style={styles.fill}
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
          ListHeaderComponent={header}
          ListEmptyComponent={searching ? <Notice testID="panes-no-results" message={all ? `No Panes match “${query}” on any machine.` : `No Panes match “${query}”.`} /> : null}
          renderItem={({ item }) => item.kind === 'recent' ? (
            <GroupedRow index={item.index} count={item.count} background={theme.colors.card} inList>{recentRowView(item.row, false)}</GroupedRow>
          ) : (
            <SidebarItemView item={item.item} previous={item.previous} first={item.first} context={sidebarContext()} />
          )}
        />
      </FocusListContext>
    </SkeletonSwap>
  );

  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.grouped }, inset]}>
      <Stack.Screen
        options={{
          headerRight: canCreate ? () => (
            <Pressable testID="panes-new-pane" accessibilityRole="button" accessibilityLabel="New Pane" hitSlop={10} onPress={() => router.push({ pathname: '/new', params: { kind: 'pane' } })} style={styles.new}>
              <Icon ios="plus" android="add" size={19} color={theme.colors.accentText} />
            </Pressable>
          ) : undefined,
        }}
      />
      <ConnectionBar notice={notice} onRetry={retry} />
      <View style={styles.search}><SearchField query={query} onQuery={setQuery} label="Search Panes" testID="panes-search" onCards /></View>
      {all ? (
        <>
          <AllMachinesNotes feeds={feeds} machines={chipMachines} currentKey={currentKey} />
          {list}
        </>
      ) : (
        // The last rows stay, dimmed and untouchable, while the machine isn't connected.
        <Dimmed dimmed={!live} style={styles.fill}>
          {here.projects.isError ? (
            <View style={styles.note}>
              <Notice testID="home-read-error" danger message={here.projects.error.message} action={{ title: 'Try again', onPress: () => void here.projects.refetch() }} />
            </View>
          ) : null}
          {list}
        </Dimmed>
      )}
    </View>
  );
}

function MoreRow({ open, more, onPress, testID }: { open: boolean; more: number; onPress: () => void; testID: string }) {
  return (
    <Focusable onActivate={onPress}>
      <Pressable testID={testID} accessibilityRole="button" hitSlop={4} onPress={onPress} style={styles.more}>
        <Text variant="subhead" tone="accent">{open ? 'Show less' : `Show ${more} more`}</Text>
      </Pressable>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  search: { paddingTop: 8, zIndex: 1 },
  content: { paddingHorizontal: 12 },
  cardGap: { marginTop: 12 },
  note: { marginHorizontal: 16, marginBottom: 8 },
  new: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  more: { minHeight: 40, justifyContent: 'center', paddingLeft: 36 },
});
