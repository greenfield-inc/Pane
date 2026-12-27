import { LegendList, type LegendListRef } from '@legendapp/list/react-native';
import { router } from 'expo-router';
import { use, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { nextNeedsYou, type NeedsYouItem } from '@shared/controller/needsYou';

import { ScreenFocus } from '@/daemon';
import { feedsAnswered, recentlyOpened } from '@/features/allMachines/allMachinesList';
import { offlineAlert, openRecentRow, openWaitingRow } from '@/features/allMachines/AllMachinesRows';
import { useTodosRead } from '@/features/approvals/useSessionTodoScope';
import { FocusListContext } from '@/features/controller/focusContext';
import { useControllerActions } from '@/features/controller/useControllerActions';
import { useFocusList } from '@/features/controller/useFocusList';
import { ConnectionBar } from '@/features/hosts/ConnectionStatus';
import { badgeText } from '@/features/duo/ThumbRail';
import { KeepsSidebar, useFolded, useSidebarInset } from '@/features/layout/BesideColumn';
import { ControlStrip, StripButton, useControlStrip } from '@/features/layout/ControlStrip';
import { HomeRail } from '@/features/layout/HomeRail';
import { OpenMark } from '@/features/layout/OpenMark';
import { railRecents } from '@/features/layout/railRecent';
import { useSteadyRows } from '@/features/layout/steadyRows';
import { InColumn, screenId, useOpenFromHome, useRail, useWideLayout } from '@/features/layout/wideLayout';
import { Notice } from '@/features/panes/PaneKit';
import { useSidebarSections } from '@/features/panes/sidebarSections';
import { usePaneActions } from '@/features/panes/usePaneActions';
import { markNextFrame } from '@/features/perf/perfMarks';
import { useLiveMarks, useValueMark } from '@/features/perf/usePerfMarks';
import { useChosenGroup, useMoveToGroup, useSessionGroups, useSnooze } from '@/features/sessionGroups/hooks';
import { DragGhost } from '@/features/sessionGroups/DragToGroup';
import { GroupTiles } from '@/features/sessionGroups/GroupTiles';
import { AllInGroupsNote, InGroupsHeader } from '@/features/sessionGroups/InGroups';
import { groupCounts, listedRows, looksEverywhere, snoozedRows } from '@/features/sessionGroups/sessionGroups';
import { SnoozedSection } from '@/features/sessionGroups/SnoozeParts';
import { useReadAhead } from '@/features/sessions/useReadAhead';
import { useTheme } from '@/theme';
import { Button, Icon, SkeletonSwap, toastFailure } from '@/ui';

import { bottomBarHeight, HomeBottomBar } from './HomeBottomBar';
import { FilterChips, FoldedTitle, HomeBar, HomeTitle } from './HomeHeader';
import { SearchField } from './SearchField';
import { Empty, OfflineNote, useClock } from './HomeNotes';
import { filterSessions, homeSessions, noSessions, offlineWords, railCounts, sessionsMissed, workingSessions, type SessionRow } from './homeSessions';
import { useHomeView } from './homeView';
import { offlineShown, useOfflineDismissed } from './offlineDismissed';
import { usePublishWaiting } from './seenStore';
import { waitingThings } from './seenWaiting';
import { SessionRowsSkeleton, SessionRowView } from './SessionRows';
import { terminalWaiting } from './statusBoard';
import { useBoard } from './useBoard';
import { useHomeFeeds } from './useHomeData';
import { useHomePlace } from './useHomePlace';
import { useOpenedOnPhone } from './useOpenedOnPhone';
import { useReorderRows } from './useReorderRows';

/**
 * Home: every Session, newest first, on the machines its menu picks (all of them, or the one the
 * phone is on). The bar above holds that menu, which also leads to everything that isn't a Session,
 * then Approvals and New Session; search and the filters narrow the list. Docked beside an open
 * screen and collapsed, it is the rail.
 */
export function HomeScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // On the iPhone Duo, New Session is in the sidebar (ControlStrip). Folded, Home keeps the sidebar, as Notes does:
  // the machine menu is under the clock, Search, New and Approvals at the bottom of the column.
  const strip = useControlStrip();
  const folded = useFolded();
  const sidebar = useSidebarInset();
  const [searchOpen, setSearchOpen] = useState(false);
  // In view: the phone's Home while nothing covers it, and the docked column always.
  const focused = use(ScreenFocus);
  const home = useHomeFeeds({ active: focused });
  const { here, all, feeds, chipMachines, current, presence, notice, retry } = home;
  const currentKey = here.profile.id;
  const currentName = current?.name ?? here.profile.label;
  const actions = usePaneActions();
  const open = useOpenFromHome();
  const inColumn = use(InColumn);
  // What is open beside the column: its row is marked, on its own machine only.
  const openNow = useWideLayout(state => (inColumn ? state.open : null));
  const isOpen = (pathname: string, id: string, machineKey: string) => openNow !== null && machineKey === currentKey && openNow.pathname === pathname && screenId(openNow) === id;
  const rail = useRail();
  const setCollapsed = useWideLayout(state => state.setCollapsed);
  const query = useHomeView(state => state.query);
  const setQuery = useHomeView(state => state.setQuery);
  const picked = useHomeView(state => state.filter);
  const setFilter = useHomeView(state => state.setFilter);
  const [refreshing, setRefreshing] = useState(false);
  const now = useClock();
  const dismissed = useOfflineDismissed(state => state.ids);
  const dismiss = useOfflineDismissed(state => state.dismiss);

  const { archiving, board, held, fresh } = useBoard(feeds);
  const { rows: sessions, waiting } = homeSessions(feeds, archiving.hidden, { machineKey: here.profile.id, read: useTodosRead() });
  const listedMachines = feeds.flatMap(feed => chipMachines.find(machine => machine.key === feed.key) ?? []);
  // A machine's filter is gone once Home lists one machine, or the machine is signed out.
  const filter = picked === 'working' || (picked === 'needs' && folded) || (all && feeds.some(feed => feed.key === picked)) ? picked : 'all';
  // Session Groups: the chosen tile filters the list; snoozed Sessions wait under it in Snoozed.
  const { groups, hostHasGroups } = useSessionGroups();
  const chosenGroup = useChosenGroup();
  const group = chosenGroup?.id ?? null;
  const moveToGroup = useMoveToGroup();
  const reorderOf = useReorderRows('home');
  const { wake } = useSnooze();
  const [snoozedOpen, setSnoozedOpen] = useState(true);
  const found = filterSessions(sessions, filter, query);
  // From the first tile a search and the Working filter look in every group.
  const tiles = looksEverywhere(group, query, filter) ? [] : groups;
  const { own, grouped } = listedRows(found, tiles, group);
  const snoozed = snoozedRows(found, tiles, group);
  const inGroupsOpen = useSidebarSections(state => state.expanded.inGroups);
  const rows = inGroupsOpen ? [...own, ...grouped] : own;
  const items: HomeItem[] = [
    ...own.map(asItem),
    ...(own.length === 0 && snoozed.length === 0 && grouped.length > 0 ? [{ kind: 'all-in-groups' as const, key: 'all-in-groups' }] : []),
    ...(grouped.length > 0 ? [{ kind: 'in-groups' as const, key: 'in-groups', count: grouped.length }] : []),
    ...(inGroupsOpen ? grouped.map(asItem) : []),
  ];
  useReadAhead(rows);
  const searching = query.trim().length > 0;
  const none = sessions.length === 0 ? noSessions(feeds) : undefined;
  const loading = none === 'loading';
  // + shows only while some machine here takes new work: a phone paired read-only can't create.
  const canCreate = all ? home.saved.some(machine => !machine.readOnly) : !current?.readOnly;

  const working = workingSessions(sessions);
  useValueMark('counts', loading ? '-' : `${waiting}/${working}/${sessions.length}`);
  useLiveMarks('home', presence === 'connected' && !loading, Math.min(here.projects.dataUpdatedAt, here.statuses.dataUpdatedAt, here.notify.dataUpdatedAt));
  useEffect(() => markNextFrame(['launch', 'switch'], 'home-frame'), []);

  // What waits on you that the phone hasn't shown you yet, for "New" in Approvals and "+N" elsewhere.
  // The machines whose lists are all in decide what is gone.
  const things = waitingThings(board, held);
  const complete = new Set(feeds.filter(feed => feed.snapshot && feed.offlineSince === undefined && !feed.waiting?.lists && !feed.waiting?.approvals).map(feed => feed.key));
  usePublishWaiting(things, complete);

  const sayOffline = offlineAlert(feeds, chipMachines);
  const openSession = (row: SessionRow) => {
    if (row.stale) sayOffline(row.machineKey, 'Session');
    else if (row.machineKey === currentKey) actions.openSession(row.session.id);
    else router.push({ pathname: '/open', params: { host: row.machineKey, sessionId: row.session.id } });
  };
  const openWaiting = (sessionId: string) => actions.openSessionApprovals(sessionId, here.notify.data);

  const refresh = async () => {
    setRefreshing(true);
    await home.refetch().catch(() => undefined);
    setRefreshing(false);
  };

  // A controller's + opens what waits on you: questions, then permission requests, then terminals, oldest first.
  const lastNeedsYou = useRef<string | null>(null);
  const openNextNeedsYou = () => {
    const items: (NeedsYouItem & { open: () => void })[] = [
      ...board.waiting.filter(row => !row.stale && (row.type !== 'question' || row.waiting)).map(row => ({
        id: row.key,
        kind: row.type === 'question' ? 'question' as const : 'permission' as const,
        since: row.at,
        open: () => openWaitingRow(row, 'waiting', currentKey, open),
      })),
      ...terminalWaiting(board, held).filter(row => !row.stale).map(row => ({
        id: row.key,
        kind: 'terminal' as const,
        since: row.pane.activeAt ?? 0,
        open: () => openRecentRow(row, currentKey, actions, sayOffline),
      })),
    ];
    const next = nextNeedsYou(items, lastNeedsYou.current);
    if (!next) return;
    lastNeedsYou.current = next.id;
    next.open();
  };
  useControllerActions('home', {
    'next-needs-you': () => openNextNeedsYou(),
    'open-recent': () => router.push('/recent'),
    'open-command-palette': () => {
      if (!focused) router.dismissTo('/');
      useWideLayout.getState().requestSearch();
    },
  }, 'always');

  const listRef = useRef<LegendListRef>(null);
  const focusList = useFocusList(listRef);
  const { steppedBack, getFixedItemSize } = useSteadyRows(listRef, keyOfItem);
  const place = `${all ? 'all' : currentKey}:${filter}`;
  const scroll = useHomePlace(listRef, { list: searching ? undefined : place, keys: items.map(item => item.key), inView: focused, steppedBack });

  // The rail's counts and recent rows are read only while it shows.
  const openedOnPhone = useOpenedOnPhone(state => state.opened);
  if (rail) {
    const answered = feedsAnswered(feeds);
    const tally = railCounts(board, held, sessions);
    return (
      <HomeRail
        counts={answered.lists ? { ...tally, needs: answered.approvals ? tally.needs : undefined } : undefined}
        fresh={fresh.total}
        recent={railRecents(recentlyOpened(board.recent, openedOnPhone), {
          waitingIn: row => sessions.find(session => session.key === row.key)?.waiting ?? 0,
          isOpen: row => row.type === 'pane' ? isOpen('/pane/[paneId]', row.pane.id, row.machineKey) : isOpen('/session/[sessionId]', row.session.id, row.machineKey),
        }).map(({ row, ...item }) => ({
          ...item,
          onOpen: () => openRecentRow(row, currentKey, actions, sayOffline),
          onOpenWaiting: row.type === 'session' && row.machineKey === currentKey && !row.stale ? () => openWaiting(row.session.id) : undefined,
        }))}
        onExpand={() => setCollapsed(false)}
        onSelectTile={tile => {
          if (tile === 'needs') return open({ pathname: '/approvals', params: {} });
          if (tile !== 'working') return open({ pathname: '/panes', params: {} });
          setFilter('working');
          setCollapsed(false);
        }}
        onSearch={() => setCollapsed(false, { search: true })}
        canCreate={canCreate}
      />
    );
  }

  const groupTiles = <GroupTiles groups={groups} counts={groupCounts(sessions, groups)} />;
  const offline = offlineShown(feeds, dismissed);
  const problems = feeds.filter(feed => feed.error || sessionsMissed(feed));
  // The bar speaks for a connection that is coming back or needs pairing again; the note for one that is gone.
  const bar = notice && (notice.pairAgain || presence !== 'unreachable') ? notice : null;

  return (
    <KeepsSidebar>
    {/* Folded, everything stops at the sidebar; the background runs on under it. */}
    <View testID="home" style={[styles.fill, { backgroundColor: theme.colors.background }]}>
      <View style={[styles.fill, { paddingTop: insets.top }, sidebar]}>
      {folded ? (
        <>
          {searchOpen ? (
            <View style={styles.search}>
              <View style={styles.fill}><SearchField query={query} onQuery={setQuery} label="Search Sessions" testID="sessions-search" takesRequests /></View>
              <Button testID="sessions-search-cancel" title="Cancel" variant="plain" onPress={() => { setQuery(''); setSearchOpen(false); }} />
            </View>
          ) : <FoldedTitle machines={listedMachines} all={all} current={currentName} presence={presence} group={chosenGroup} />}
          {groupTiles}
          {sessions.length > 0 ? <FilterChips filter={filter} working={working} needs machines={all ? listedMachines : []} onPick={setFilter} /> : null}
        </>
      ) : <>
      <HomeBar
        machines={listedMachines}
        all={all}
        current={currentName}
        presence={presence}
        // With nothing open beside Home there is nothing to widen.
        onCollapse={openNow ? () => setCollapsed(true) : undefined}
      />
      <HomeTitle group={chosenGroup} />
      {groupTiles}
      {sessions.length > 0 ? <FilterChips filter={filter} working={working} machines={all ? listedMachines : []} onPick={setFilter} /> : null}
      </>}
      <ConnectionBar notice={bar} onRetry={retry} />
      {offline.length > 0 && !bar && none !== 'unreachable' ? (
        <OfflineNote testID="home-offline" {...offlineWords(offline, now)} detail={offline.some(feed => feed.key === currentKey) ? notice?.message : undefined} retry={{ label: `Retry ${offline.map(feed => feed.name).join(' and ')}`, onPress: () => offline.forEach(feed => feed.retry()) }} onDismiss={() => dismiss(offline.map(feed => feed.key))} />
      ) : null}
      {problems.map(feed => (
        <View key={feed.key} style={styles.note}>
          <Notice testID={`home-read-error-${feed.name}`} danger message={`${feed.name}: ${feed.error ?? 'Couldn’t read its Sessions.'}`} action={{ title: 'Try again', onPress: feed.retry }} />
        </View>
      ))}
      <SkeletonSwap loading={loading} skeleton={<SessionRowsSkeleton />} style={styles.fill}>
        <FocusListContext value={focusList}>
          <LegendList
            ref={listRef}
            // Each machine and filter keeps its own place. An emptied list is a new one too: after its
            // last row was archived, Legend List drew none of the rows that came back.
            key={`${place}:${items.length === 0 ? 'empty' : 'rows'}`}
            testID="sessions-list"
            data={items}
            keyExtractor={keyOfItem}
            getItemType={item => item.kind}
            estimatedItemSize={83}
            getFixedItemSize={getFixedItemSize}
            extraData={[now, openNow, chipMachines, steppedBack, groups, group, inGroupsOpen]}
            {...scroll.start}
            maintainVisibleContentPosition={{ data: true, shouldRestorePosition: row => scroll.staysInPlace(row.key) }}
            onScroll={event => scroll.onScroll(event.nativeEvent.contentOffset.y)}
            onScrollBeginDrag={scroll.onScrollBeginDrag}
            onScrollToTop={scroll.onScrollToTop}
            onContentSizeChange={(_width, height) => scroll.onContentSizeChange(height)}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            refreshing={refreshing}
            onRefresh={() => void refresh()}
            style={styles.fill}
            contentContainerStyle={[{ paddingBottom: folded ? insets.bottom + 16 : bottomBarHeight(insets.bottom) + 16 }, none ? styles.centered : undefined]}
            ListFooterComponent={(
              <SnoozedSection
                sessions={snoozed.map(row => row.session)}
                open={snoozedOpen}
                onToggle={() => setSnoozedOpen(!snoozedOpen)}
                onOpen={sessionId => { const row = snoozed.find(item => item.session.id === sessionId); if (row) openSession(row); }}
                onWake={snoozed.every(row => row.machineKey === currentKey) ? sessionId => void wake(sessionId).catch((error: unknown) => toastFailure('Couldn’t wake the Session', error)) : undefined}
                now={now}
              />
            )}
            ListEmptyComponent={none
              ? <NoSessions none={none} machine={all ? undefined : currentName} canCreate={canCreate} onRetry={() => feeds.forEach(feed => feed.retry())} />
              : searching
                ? <Empty testID="sessions-no-results" title="No matches" message="Try a Session’s name or words from its chat." />
                : group !== null && filter === 'all'
                  ? null
                  : <Empty testID="sessions-none-here" title={filter === 'working' ? 'Nothing working' : 'No Sessions here'} message={filter === 'working' ? 'Sessions show here while their agents work.' : 'Sessions on this machine show here.'} />}
            renderItem={({ item }) => {
              if (item.kind === 'in-groups') return <InGroupsHeader count={item.count} open={inGroupsOpen} />;
              if (item.kind === 'all-in-groups') return <AllInGroupsNote />;
              const { row } = item;
              const onCurrent = row.machineKey === currentKey && !row.stale;
              const { session } = row;
              return (
                <OpenMark open={isOpen('/session/[sessionId]', session.id, row.machineKey)}>
                  <SessionRowView
                    row={row}
                    machine={chipMachines.find(machine => machine.key === row.machineKey)}
                    now={now}
                    named={all}
                    onOpen={() => openSession(row)}
                    onOpenWaiting={onCurrent ? () => openWaiting(session.id) : undefined}
                    swipe={onCurrent ? {
                      pinned: Boolean(session.isPinned),
                      onTogglePinned: () => actions.toggleSessionPinned(session.id, !session.isPinned),
                      onArchive: () => actions.archiveSession(session),
                      pause: { paused: row.paused, onToggle: () => actions.setSessionPaused(session.id, !row.paused) },
                      snooze: hostHasGroups ? { snoozed: false, onPress: () => router.push({ pathname: '/snooze', params: { sessionId: session.id, name: session.name } }) } : undefined,
                    } : undefined}
                    onDropOnGroup={onCurrent && groups.length > 0 ? target => void moveToGroup(session, target) : undefined}
                    group={group === null ? groups.find(one => one.id === session.groupId) : undefined}
                    // In groups follows the tiles' order, so its rows drag onto a tile only.
                    reorder={onCurrent && !grouped.includes(row) ? reorderOf(own, row) : undefined}
                  />
                </OpenMark>
              );
            }}
          />
        </FocusListContext>
      </SkeletonSwap>
      {folded ? null : <HomeBottomBar query={query} onQuery={setQuery} waiting={waiting} canCreate={canCreate && !strip} searchable={sessions.length > 0 || loading} />}
      </View>
      <DragGhost scope="home" />
      <ControlStrip group={[
        folded && (sessions.length > 0 || loading) ? <StripButton key="search" testID="home-search" ios="magnifyingglass" android="search" label="Search Sessions" onPress={() => { setSearchOpen(true); useWideLayout.getState().requestSearch(); }} /> : null,
        canCreate ? <StripButton key="new" testID="home-new" ios="square.and.pencil" android="edit_square" label="New Session" tint={theme.colors.accentText} onPress={() => router.push({ pathname: '/new', params: { kind: 'session', groupId: chosenGroup?.id } })} /> : null,
        folded ? <StripButton key="approvals" testID="home-approvals" ios="tray" android="inbox" label={waiting > 0 ? `Approvals, ${waiting} waiting` : 'Approvals, nothing waiting'} badge={waiting > 0 ? badgeText(waiting) : undefined} onPress={() => open({ pathname: '/approvals', params: {} })} /> : null,
      ]}>
        {folded ? <StripButton testID="home-machines" ios="desktopcomputer" android="computer" label={`${all ? 'All machines' : currentName}. Machines and more`} onPress={() => router.push('/menu')} /> : null}
      </ControlStrip>
    </View>
    </KeepsSidebar>
  );
}

/** A line of Home's list: a Session, the In groups header, or the note in place of an empty No group. */
type HomeItem = { kind: 'row'; key: string; row: SessionRow } | { kind: 'in-groups'; key: string; count: number } | { kind: 'all-in-groups'; key: string };
const asItem = (row: SessionRow): HomeItem => ({ kind: 'row', key: row.key, row });
const keyOfItem = (item: HomeItem) => item.key;

/** Home with no Session to list, and what to do about it. A failed read already says so above. */
function NoSessions({ none, machine, canCreate, onRetry }: { none: ReturnType<typeof noSessions>; machine?: string; canCreate: boolean; onRetry: () => void }) {
  const theme = useTheme();
  const open = useOpenFromHome();
  if (none === 'loading' || none === 'failed') return null;
  if (none === 'unreachable') {
    return <Empty testID="sessions-unreachable" title={machine ? `Can’t reach ${machine}` : 'Can’t reach your machines'} message="Is it awake, with Pane open, and this phone online? Pane keeps trying." action={<Button testID="sessions-retry" pill title="Try again" onPress={onRetry} />} />;
  }
  if (none === 'unsupported') {
    return <Empty testID="sessions-unsupported" title="Update Pane to use Sessions" message={`The Pane on ${machine ?? 'your machines'} is older than Sessions. Its Panes are still here.`} action={<Button testID="sessions-open-panes" pill title="Panes and repositories" onPress={() => open({ pathname: '/panes', params: {} })} />} />;
  }
  return (
    <Empty
      testID="sessions-empty"
      title="No Sessions yet"
      message="A Session holds one piece of work: its chat, its files and what it needs from you."
      action={canCreate ? <Button testID="sessions-start" pill title="Start a Session" icon={<Icon ios="plus" android="add" size={16} color={theme.colors.onAccent} />} onPress={() => router.push({ pathname: '/new', params: { kind: 'session' } })} /> : undefined}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingLeft: 16, paddingRight: 8 },
  centered: { flexGrow: 1, justifyContent: 'center' },
  note: { marginHorizontal: 16, marginBottom: 8 },
});
