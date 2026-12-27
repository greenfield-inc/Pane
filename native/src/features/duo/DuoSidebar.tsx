import { LegendList } from '@legendapp/list/react-native';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';

import type { SessionGroup } from '@shared/types/sessionGroups';

import { offlineAlert } from '@/features/allMachines/AllMachinesRows';
import { useTodosRead } from '@/features/approvals/useSessionTodoScope';
import { Empty, useClock } from '@/features/home/HomeNotes';
import { useBoard } from '@/features/home/useBoard';
import { useHomeFeeds } from '@/features/home/useHomeData';
import { useHomeView } from '@/features/home/homeView';
import { filterSessions, homeSessions, type SessionRow } from '@/features/home/homeSessions';
import { WorkingRing } from '@/features/home/SessionRows';
import { useReorderRows } from '@/features/home/useReorderRows';
import { initials } from '@/features/layout/railRecent';
import { screenId, useOpenFromHome, useWideLayout } from '@/features/layout/wideLayout';
import { useSidebarSections, type StoredSection } from '@/features/panes/sidebarSections';
import { usePaneActions } from '@/features/panes/usePaneActions';
import { ScreenButton } from '@/features/remoteScreen/ScreenButton';
import { DragGhost, DragToGroup, type Reorder } from '@/features/sessionGroups/DragToGroup';
import { GroupTiles } from '@/features/sessionGroups/GroupTiles';
import { useChosenGroup, useMoveToGroup, useSessionGroups, useSnooze } from '@/features/sessionGroups/hooks';
import { GroupIcon } from '@/features/sessionGroups/GroupIcon';
import { AllInGroupsNote } from '@/features/sessionGroups/InGroups';
import { groupCounts, listedRows, looksEverywhere, snoozedRows } from '@/features/sessionGroups/sessionGroups';
import { SnoozedSection } from '@/features/sessionGroups/SnoozeParts';
import { useReadAhead } from '@/features/sessions/useReadAhead';
import { useTheme, withAlpha } from '@/theme';
import { Icon, pressedOpacity, Text, toastFailure, useKeyboardHeight } from '@/ui';

import { duoExit, useDuo } from './duoStore';
import { sideShown, stay, toggleSide } from './duoSteps';
import { DUO_SIDE } from './duoLayout';

type Section = Extract<StoredSection, 'pinned' | 'sessions' | 'inGroups'>;
type Item = { kind: 'head'; key: string; section: Section; title: string; count: number; open: boolean; chevron: boolean; searching: boolean } | { kind: 'row'; key: string; row: SessionRow } | { kind: 'note'; key: string };

/**
 * The sidebar of the unfolded iPhone Duo on its side: the desktop's Session rows at phone size,
 * Pinned above the rest, under a bar with the sidebar button, the computer menu and Approvals, and
 * Home's Session Group tiles, which do here what they do there;
 * Settings, Search and New Session at its foot, which rides up with the keyboard.
 * A tap on a section's header collapses it, remembered on this device (`panes/sidebarSections`).
 */
export function DuoSidebar({ peek = false }: { peek?: boolean }) {
  const theme = useTheme();
  const { colors } = theme;
  const home = useHomeFeeds({ active: true });
  const { feeds, all, chipMachines, current, here } = home;
  const { archiving } = useBoard(feeds);
  const { rows: sessions, waiting } = homeSessions(feeds, archiving.hidden, { machineKey: here.profile.id, read: useTodosRead() });
  const query = useHomeView(state => state.query);
  const setQuery = useHomeView(state => state.setQuery);
  const { groups } = useSessionGroups();
  const chosenGroup = useChosenGroup();
  const group = chosenGroup?.id ?? null;
  const moveToGroup = useMoveToGroup();
  const { wake } = useSnooze();
  const [snoozedOpen, setSnoozedOpen] = useState(true);
  const now = useClock();
  const found = filterSessions(sessions, 'all', query);
  // With tiles, snoozed Sessions wait in Snoozed as on Home; without any, they stay in their sections.
  const hasTiles = groups.length > 0;
  // From the first tile a search looks in every group, as Home's does.
  const tiles = looksEverywhere(group, query, 'all') ? [] : groups;
  const { own: rows, grouped } = hasTiles ? listedRows(found, tiles, group) : { own: found, grouped: [] };
  const snoozed = hasTiles ? snoozedRows(found, tiles, group) : [];
  useReadAhead(rows);
  const actions = usePaneActions();
  const open = useOpenFromHome();
  const openNow = useWideLayout(state => state.open);
  const openId = openNow?.pathname === '/session/[sessionId]' ? screenId(openNow) : undefined;
  const sayOffline = offlineAlert(feeds, chipMachines);
  const keyboard = useKeyboardHeight();
  // The search has the keyboard: what is open beside the sidebar stays where it is (`useAvoidsKeyboard`).
  const setSearching = useWideLayout(state => state.setSearching);
  useEffect(() => () => setSearching(false), [setSearching]);
  // The sidebar sliding away (full screen, or something opening beside the chat) takes the keyboard with it.
  const search = useRef<TextInput>(null);
  const shown = useDuo(state => (peek ? state.peek : sideShown(state)));
  useEffect(() => {
    if (!shown) search.current?.blur();
  }, [shown]);
  const foot = useAnimatedStyle(() => ({ transform: [{ translateY: -keyboard.value }] }));
  const currentKey = here.profile.id;
  // While the sidebar shows over the chat, the one it covers has no tiles: a drop would land on theirs.
  const covered = useDuo(state => !peek && state.peek);
  const scope = peek ? 'duo-peek' : 'duo-sidebar';
  const reorderOf = useReorderRows(scope);

  // A search that matches nothing says so, as Home's does.
  const searching = query.trim() !== '';
  const noMatches = rows.length === 0 && searching;
  // Shared with the Panes screen's sections; a header shows its chevron once tapped, or while collapsed.
  // A search opens every section, as the Panes screen's does, so a match never hides under a header.
  const expanded = useSidebarSections(state => state.expanded);
  const touched = useSidebarSections(state => state.touched);
  const section = (id: Section, title: string, list: SessionRow[]): Item[] => [
    { kind: 'head', key: `h-${id}`, section: id, title, count: list.length, open: expanded[id] || searching, chevron: !searching && (!expanded[id] || touched.includes(id)), searching },
    ...(expanded[id] || searching ? list.map(row => ({ kind: 'row' as const, key: row.key, row })) : []),
  ];
  const pinned = rows.filter(row => row.session.isPinned);
  const items: Item[] = noMatches ? [] : [
    ...(pinned.length > 0 ? section('pinned', 'Pinned', pinned) : []),
    ...(rows.length === 0 && snoozed.length === 0 && grouped.length > 0 ? [{ kind: 'note' as const, key: 'all-in-groups' }] : section('sessions', 'Sessions', rows.filter(row => !row.session.isPinned))),
    ...(grouped.length > 0 ? section('inGroups', 'In groups', grouped) : []),
  ];
  const go = (then: () => void) => {
    duoExit();
    then();
  };
  const openRow = (row: SessionRow) => {
    // The Session you are in (a tap only closes a sheet over it), or an offline one: a tab open beside its chat stays.
    if (row.stale || (row.machineKey === currentKey && row.session.id === openId)) {
      useDuo.getState().go(stay);
      if (row.stale) sayOffline(row.machineKey, 'Session');
      else actions.openSession(row.session.id);
      return;
    }
    go(() => {
      if (row.machineKey === currentKey) actions.openSession(row.session.id);
      else router.push({ pathname: '/open', params: { host: row.machineKey, sessionId: row.session.id } });
    });
  };

  return (
    <View testID="duo-sidebar" style={[styles.side, { backgroundColor: colors.sidebar }]}>
      <View style={styles.bar}>
        <Round testID="duo-sidebar-hide" label={peek ? 'Close the sidebar' : 'Hide the sidebar'} ios="sidebar.left" android="left_panel_close" onPress={() => useDuo.getState().go(toggleSide)} />
        <Pressable testID="home-machines" accessibilityRole="button" accessibilityLabel={`${all ? 'All computers' : current?.name ?? here.profile.label}. Computers and more`}
          onPress={() => router.push('/menu')} style={({ pressed }) => [styles.machines, { opacity: pressedOpacity(pressed) }]}>
          {all ? null : <View style={[styles.machineDot, { backgroundColor: theme.machine[(current?.slot ?? 0) % theme.machine.length] }]} />}
          <Text variant="callout" tone="secondary" numberOfLines={1} style={styles.shrink}>{all ? 'All computers' : current?.name ?? here.profile.label}</Text>
          <Icon ios="chevron.down" android="expand_more" size={12} color={colors.textSecondary} />
        </Pressable>
        {all ? null : <ScreenButton name={current?.name ?? here.profile.label} />}
        <Pressable testID="duo-approvals" accessibilityRole="button" accessibilityLabel={`Approvals, ${waiting} waiting`}
          onPress={() => go(() => open({ pathname: '/approvals', params: {} }))}
          style={({ pressed }) => [styles.approvals, { backgroundColor: withAlpha(colors.warning, 0.13), opacity: pressedOpacity(pressed) }]}>
          <Icon ios="tray" android="inbox" size={17} color={colors.warning} />
          {waiting > 0 ? <Count value={waiting} /> : null}
        </Pressable>
      </View>
      {covered ? null : <GroupTiles groups={groups} counts={groupCounts(sessions, groups)} />}
      <LegendList
        testID="duo-sessions"
        data={items}
        keyExtractor={item => item.key}
        getItemType={item => item.kind}
        estimatedItemSize={46}
        extraData={[openId, groups, group]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={styles.list}
        ListEmptyComponent={noMatches ? <Empty testID="sessions-no-results" title="No matches" message="Try a Session’s name or words from its chat." /> : null}
        ListFooterComponent={(
          <SnoozedSection
            sessions={snoozed.map(row => row.session)}
            open={snoozedOpen}
            onToggle={() => setSnoozedOpen(!snoozedOpen)}
            onOpen={sessionId => { const row = snoozed.find(item => item.session.id === sessionId); if (row) openRow(row); }}
            onWake={snoozed.every(row => row.machineKey === currentKey) ? sessionId => void wake(sessionId).catch((error: unknown) => toastFailure('Couldn’t wake the Session', error)) : undefined}
            now={now}
          />
        )}
        renderItem={({ item }) => (item.kind === 'head'
          ? <SectionHead item={item} />
          : item.kind === 'note' ? <AllInGroupsNote />
          : <SidebarSession row={item.row} machine={chipMachines.find(machine => machine.key === item.row.machineKey)} selected={item.row.machineKey === currentKey && item.row.session.id === openId} onPress={() => openRow(item.row)}
              group={group === null ? groups.find(one => one.id === item.row.session.groupId) : undefined}
              reorder={item.row.machineKey === currentKey && !item.row.stale && !grouped.includes(item.row) ? reorderOf(rows, item.row) : undefined}
              onDrop={hasTiles && item.row.machineKey === currentKey && !item.row.stale ? target => void moveToGroup(item.row.session, target) : undefined} />)}
      />
      <Animated.View style={[styles.foot, { backgroundColor: colors.sidebar }, foot]}>
        <Round testID="duo-settings" label="Settings" ios="gearshape" android="settings" bordered onPress={() => go(() => router.push('/settings'))} />
        <View style={[styles.search, { backgroundColor: colors.skeleton }]}>
          <Icon ios="magnifyingglass" android="search" size={17} color={colors.textMuted} />
          <TextInput ref={search} testID="duo-search" accessibilityLabel="Search Sessions" placeholder="Search" placeholderTextColor={colors.textMuted} value={query} onChangeText={setQuery}
            onFocus={() => setSearching(true)} onBlur={() => setSearching(false)}
            returnKeyType="search" clearButtonMode="while-editing" style={[styles.searchInput, { color: colors.text }]} />
        </View>
        <Round testID="home-new" label="New Session" ios="square.and.pencil" android="edit_square" filled onPress={() => go(() => router.push({ pathname: '/new', params: { kind: 'session', groupId: group ?? undefined } }))} />
      </Animated.View>
      <DragGhost scope={scope} />
    </View>
  );
}

/** A sidebar row; on the machine the phone is on, hold and drag it up or down its section to reorder it, or onto a group tile to move it there. */
function SidebarSession({ reorder, onDrop, ...props }: Parameters<typeof SideRow>[0] & { reorder?: Reorder; onDrop?: (groupId: string | null) => void }) {
  const row = <SideRow {...props} />;
  return <DragToGroup name={props.row.session.name} enabled={reorder !== undefined || onDrop !== undefined} onDrop={onDrop} reorder={reorder} lifted={row}>{row}</DragToGroup>;
}

/**
 * A section's header: a tap collapses or opens it. A collapsed one says how many Sessions it holds,
 * and says "collapsed" itself: iOS reports `expanded: false` as no state at all. During a search
 * every section is open and the header is plain text, so a tap can't fold what the search shows.
 */
function SectionHead({ item }: { item: Extract<Item, { kind: 'head' }> }) {
  const { colors } = useTheme();
  return (
    <Pressable testID={`duo-section-${item.section}`} disabled={item.searching} accessibilityRole={item.searching ? 'header' : 'button'}
      accessibilityLabel={item.open ? item.title : `${item.title}, collapsed${item.count > 0 ? `, ${item.count}` : ''}`}
      accessibilityState={item.searching ? undefined : { expanded: item.open }} onPress={() => useSidebarSections.getState().toggle(item.section)}
      style={({ pressed }) => [styles.head, { opacity: pressedOpacity(pressed) }]}>
      <Text variant="caption" tone="muted" numberOfLines={1} style={styles.headTitle}>{item.title.toUpperCase()}</Text>
      {(!item.open || item.section === 'inGroups') && item.count > 0 ? <Text variant="caption" tone="muted" style={styles.headCount}>{item.count}</Text> : null}
      {item.chevron ? (
        <View style={styles.chevron}><Icon ios={item.open ? 'chevron.down' : 'chevron.right'} android={item.open ? 'expand_more' : 'chevron_right'} size={11} color={colors.textMuted} /></View>
      ) : null}
    </Pressable>
  );
}

/** A Session as the desktop's sidebar lists it, at phone size: initials, name, what it is doing, what waits, and its computer. */
function SideRow({ row, machine, group, selected, onPress }: { row: SessionRow; machine: { name: string; slot: number } | undefined; /** Its group's icon stands before its computer where the list mixes groups. */ group?: SessionGroup; selected: boolean; onPress: () => void }) {
  const theme = useTheme();
  const { colors } = theme;
  const tint = theme.machine[(machine?.slot ?? 0) % theme.machine.length];
  const { session } = row;
  const active = row.waiting > 0 || row.question !== undefined || row.working;
  const busy = active && !selected;
  return (
    <Pressable testID={`duo-session-${session.id}`} accessibilityRole="button" accessibilityState={{ selected }}
      accessibilityLabel={[session.name, row.working ? 'working' : '', row.paused ? 'paused' : '', row.waiting ? `${row.waiting} waiting` : '', group ? `in ${group.name}` : '', machine?.name ?? ''].filter(Boolean).join(', ')}
      onPress={onPress} style={({ pressed }) => [styles.row, { backgroundColor: selected ? colors.selected : pressed ? colors.surfacePressed : 'transparent', opacity: row.stale ? 0.6 : 1 }]}>
      {row.paused
        ? <View style={styles.avatar}><Icon ios="pause.fill" android="pause" size={13} color={colors.textMuted} /></View>
        : <View style={[styles.avatar, { backgroundColor: withAlpha(tint, 0.13) }]}><Text variant="footnote" maxScale={1} style={[styles.initials, { color: tint }]}>{initials(session.name)}</Text></View>}
      <Text variant="rowValue" numberOfLines={1} style={[styles.name, { color: row.paused ? colors.textMuted : busy || selected ? colors.text : colors.textSecondary, fontWeight: busy ? '600' : selected ? '500' : '400' }]}>{session.name}</Text>
      {active ? <View style={[styles.dot, { backgroundColor: colors.warning }]} /> : null}
      {row.working ? <WorkingRing size={13} /> : null}
      {row.waiting > 0 ? <Count value={row.waiting} /> : null}
      {group ? <GroupIcon group={group} size={15} /> : null}
      {machine ? <View style={[styles.chip, { backgroundColor: withAlpha(tint, 0.16) }]}><Text variant="footnote" maxScale={1} style={[styles.chipText, { color: tint }]}>{initials(machine.name)}</Text></View> : null}
    </Pressable>
  );
}

function Count({ value }: { value: number }) {
  const { colors } = useTheme();
  return <View style={[styles.count, { backgroundColor: colors.warning }]}><Text variant="footnote" maxScale={1} style={[styles.countText, { color: colors.onWarning }]}>{value > 99 ? '99+' : value}</Text></View>;
}

/** A 44 pt round button: the sidebar's, Settings', and New Session's (filled). */
export function Round({ testID, label, ios, android, filled = false, bordered = false, onPress }: {
  testID: string; label: string; ios: Parameters<typeof Icon>[0]['ios']; android: Parameters<typeof Icon>[0]['android']; filled?: boolean; bordered?: boolean; onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={2}
      style={({ pressed }) => [styles.round, filled ? { backgroundColor: colors.accent } : bordered ? { backgroundColor: colors.card, borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth * 2 } : null, { opacity: pressedOpacity(pressed) }]}>
      <Icon ios={ios} android={android} size={20} color={filled ? colors.onAccent : colors.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  side: { width: DUO_SIDE, flex: 1 },
  bar: { height: 44, marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 2, paddingLeft: 8, paddingRight: 6 },
  machines: { flexShrink: 1, minWidth: 0, height: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, borderRadius: 10 },
  machineDot: { width: 9, height: 9, borderRadius: 5 },
  shrink: { flexShrink: 1 },
  approvals: { marginLeft: 'auto', height: 36, minWidth: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 8, borderRadius: 18 },
  list: { paddingBottom: 16 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 6 },
  headTitle: { flex: 1, minWidth: 0, letterSpacing: 0.7 },
  headCount: { fontVariant: ['tabular-nums'] },
  chevron: { width: 14, height: 14, alignItems: 'center', justifyContent: 'center' },
  row: { marginHorizontal: 8, minHeight: 44, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10 },
  avatar: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  initials: { fontSize: 9, lineHeight: 12, fontWeight: '700' },
  name: { flex: 1, minWidth: 0 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  count: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  countText: { fontSize: 12, lineHeight: 14, fontWeight: '700' },
  chip: { minWidth: 18, height: 18, borderRadius: 4, paddingHorizontal: 3, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontSize: 10, lineHeight: 12, fontWeight: '700' },
  foot: { height: 72, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  search: { flex: 1, minWidth: 0, height: 44, borderRadius: 22, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14 },
  searchInput: { flex: 1, height: 44, fontSize: 16 },
});
