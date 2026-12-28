import { router, useIsFocused } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { canClose } from '@shared/approvalReceipts';
import { noAnswerYet } from '@shared/approvalStatus';

import { KeepsSidebar, useSidebarInset } from '@/features/layout/BesideColumn';
import { checkingWaiting, feedsAnswered, missedWaiting, type WaitingRow } from '@/features/allMachines/allMachinesList';
import { offlineAlert, openRecentRow, openWaitingRow, waitingRowText } from '@/features/allMachines/AllMachinesRows';
import { noteScroll, takeScroll } from '@/features/app/keptScroll';
import { ActivityRow, CardSkeleton, HistoryLine } from '@/features/home/BoardRows';
import { Empty, OfflineNote, useClock } from '@/features/home/HomeNotes';
import { useOfflineDismissed } from '@/features/home/offlineDismissed';
import { useSeenWaiting, useShowsWaiting } from '@/features/home/seenStore';
import { terminalWaiting } from '@/features/home/statusBoard';
import { useBoard } from '@/features/home/useBoard';
import { useHomeFeeds } from '@/features/home/useHomeData';
import { ConnectionBar } from '@/features/hosts/ConnectionStatus';
import { LegendList } from '@/features/layout/scrollBar';
import type { Machine } from '@/features/machines/machines';
import { Notice } from '@/features/panes/PaneKit';
import { usePaneActions } from '@/features/panes/usePaneActions';
import { useTheme } from '@/theme';
import { Button, GroupedRow, Segments, SkeletonSwap, Text } from '@/ui';

import { DoneRow, PermissionRow, WaitingApprovalRow, WithAgentRow } from './ApprovalListRow';
import { ApprovalNav, ApprovalStrip, NavButton } from './ApprovalNav';
import { nothingWaitingWords, offlineWaiting, unreadWaiting } from './approvalRules';
import { groupApprovals } from './approvals';
import { useApprovalSort } from './approvalSortPreference';
import { approvalTabs } from './approvalWalk';
import { notArchivedLine } from './archiveHold';
import { ArchiveUndoBar } from './ArchiveUndo';
import { approvalMark } from './heldRows';
import { openFromApprovals } from './openApproval';
import { TapGuard, useTapGuard } from './tapGuard';

const SCROLL_KEY = 'approvals';
type Tab = 'waiting' | 'agent' | 'answered';

/**
 * Approvals, from Home's button: what waits on you in the chosen sort, what agents have your comment on,
 * and what was answered today. Every machine's on All machines, else the one the phone is on.
 * Panes waiting in their terminal (D-81) and permission requests wait here too. While it shows,
 * nothing here counts as new.
 */
export function ApprovalsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const sidebar = useSidebarInset();
  const { here, all, feeds, chipMachines, notice, retry, refetch, showAll } = useHomeFeeds({ active: useIsFocused() });
  const { archiving, board, held } = useBoard(feeds);
  const actions = usePaneActions();
  const sort = useApprovalSort(state => state.sort);
  const now = useClock();
  const dismissed = useOfflineDismissed(state => state.ids);
  const dismiss = useOfflineDismissed(state => state.dismiss);
  useShowsWaiting('needs');
  const justSeen = useSeenWaiting(state => state.justSeen);
  const [tab, setTab] = useState<Tab>('waiting');
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    await refetch().catch(() => undefined);
    setRefreshing(false);
  };
  const [initialScroll] = useState(() => takeScroll(SCROLL_KEY));
  const currentKey = here.profile.id;
  const machineOf = (key: string) => chipMachines.find(machine => machine.key === key);
  // On All machines, a screen reader hears each row's machine.
  const nameOf = (key: string) => (all ? machineOf(key)?.name : undefined);
  const tabs = approvalTabs(board);
  const groups = groupApprovals(tabs.waiting, sort);
  const inTerminal = terminalWaiting(board, held);
  const loading = !feedsAnswered(feeds).approvals;

  // Every machine that can't be reached says so, with or without something known to wait there. The bar above already names the one the phone is on.
  // A note that counts what waits there can't be dismissed: nothing else here says it.
  const away = feeds.filter(feed => feed.offlineSince !== undefined);
  const offline = away
    .map(({ key, name }) => ({ key, name, waiting: board.offline.find(machine => machine.key === key)?.waiting ?? 0 }))
    .filter(({ key, waiting }) => waiting > 0 || (dismissed && !dismissed.includes(key) && (!notice || key !== currentKey)));
  const unread = feeds.filter(feed => feed.offlineSince === undefined && missedWaiting(feed));
  const answered = feeds.filter(feed => !away.includes(feed) && !unread.includes(feed));
  const nothing = {
    machines: feeds.length,
    silent: away.length + unread.length,
    checking: answered.some(feed => checkingWaiting(feed, now)),
    watched: answered.filter(feed => machineOf(feed.key)?.readOnly).map(feed => feed.name),
    only: showAll && !all ? feeds[0]?.name : undefined,
  };

  // What can push every row down.
  const above = JSON.stringify([Boolean(notice), offline.map(({ key, waiting }) => [key, waiting]), unread.map(({ key }) => key), [...archiving.failed.keys()]]);

  const shared = (row: WaitingRow, index: number, rows: readonly WaitingRow[]) => ({
    now,
    last: index === rows.length - 1,
    machineName: nameOf(row.machineKey),
    testID: row.type === 'question' ? `notify-row-${row.item.id}` : `permission-row-${row.request.sessionId}`,
    onPress: () => (row.type === 'question' ? openFromApprovals({ id: row.item.id, machineKey: row.machineKey }, tab, currentKey) : openWaitingRow(row, 'waiting', currentKey)),
  });
  const waitingRow = (row: WaitingRow, index: number, rows: readonly WaitingRow[], origin: boolean) => {
    const here = row.machineKey === currentKey;
    const fresh = justSeen.has(row.key);
    if (row.type === 'permission') return <PermissionRow {...shared(row, index, rows)} {...waitingRowText(row)} at={row.at} fresh={fresh} />;
    const machine = machineOf(row.machineKey);
    return (
      <>
        <WaitingApprovalRow
          {...shared(row, index, rows)}
          item={row.item}
          fresh={fresh}
          origin={origin}
          machine={here ? null : machine?.profile ?? null}
          canAnswer={!machine?.readOnly}
          // The card's Close with no reason, for this machine's questions it can close.
          onArchive={here && canClose(row.item) ? () => archiving.archive({ key: row.key, id: row.item.id, title: row.item.title }) : undefined}
        />
        {archiving.failed.has(row.key) ? (
          <Notice testID={`approvals-archive-error-${row.key}`} danger message={notArchivedLine(archiving.failed.get(row.key) ?? '')} action={{ title: 'Dismiss', onPress: () => archiving.dismiss(row.key) }} />
        ) : null}
      </>
    );
  };

  // Everything that says where a row's buttons are and what they answer.
  const settled = useTapGuard(JSON.stringify([
    tab, above,
    groups.map(group => [group.key, group.entries.map(row => (row.type === 'question' ? `${row.machineKey}/${approvalMark(row.item)}` : row.key))]),
  ]));

  const nothingWaiting = tabs.waiting.length + board.offline.length + inTerminal.length === 0;
  const parts: Record<Tab, ReactNode> = {
    waiting: (
      <View testID="approvals-section">
        {offline.length + unread.length > 0 ? (
          <View style={styles.offline}>
            {offline.map(machine => <OfflineNote key={machine.key} testID={`approvals-offline-${machine.key}`} {...offlineWaiting(machine)} onDismiss={machine.waiting === 0 ? () => dismiss([machine.key]) : undefined} />)}
            {unread.map(({ key, name }) => <OfflineNote key={key} testID={`approvals-unread-${key}`} {...unreadWaiting(name)} />)}
          </View>
        ) : null}
        {groups.map((group, index) => (
          <View key={group.key} testID={`approval-group-${group.key}`}>
            {group.label ? <GroupHeader label={group.label} count={group.entries.length} machine={group.machineKey ? machineOf(group.machineKey) : undefined} /> : index === 0 ? <View style={styles.gap} /> : null}
            <Card rows={group.entries} keyOf={row => row.key} render={(row, at) => waitingRow(row, at, group.entries, sort !== 'session' || !row.session)} />
          </View>
        ))}
        {inTerminal.length > 0 ? (
          <View testID="needs-terminal">
            <GroupHeader label="Waiting in the terminal" count={inTerminal.length} />
            <Card rows={inTerminal} keyOf={row => row.key} render={row => (
              <ActivityRow
                row={row}
                machine={all ? machineOf(row.machineKey) : undefined}
                fresh={justSeen.has(row.key)}
                onPress={() => openRecentRow(row, currentKey, actions, offlineAlert(feeds, chipMachines))}
                swipe={row.machineKey === currentKey && !row.stale ? {
                  onTogglePinned: () => actions.togglePanePinned(row.pane.id),
                  onArchive: () => actions.archivePane(row.pane),
                  onTogglePaused: () => actions.setPanePaused(row.pane.id, !row.pane.paused),
                } : undefined}
              />
            )} />
          </View>
        ) : null}
        {nothingWaiting ? (
          <Empty
            testID="approvals-empty"
            icon={nothing.silent > 0 || nothing.checking ? { ios: 'desktopcomputer', android: 'desktop_windows' } : { ios: 'checkmark', android: 'check' }}
            {...nothingWaitingWords(nothing)}
            action={<Button testID="approvals-home" pill variant="secondary" title="Back to Sessions" onPress={() => router.dismissTo('/')} />}
          />
        ) : null}
        <View style={styles.history}><HistoryLine stale={board.staleQuestions.length} done={0} onPress={() => router.push('/history')} /></View>
      </View>
    ),
    agent: tabs.agents.length > 0 ? (
      <View testID="approvals-with-agent" style={styles.first}>
        <Card rows={tabs.agents} keyOf={row => row.key} render={(row, index) => (row.type === 'question' ? <WithAgentRow {...shared(row, index, tabs.agents)} item={row.item} /> : null)} />
      </View>
    ) : <Empty testID="approvals-agent-empty" title="Nothing with an agent" message="When you comment on an approval, it waits here until the agent replies." />,
    answered: tabs.done.length > 0 ? (
      <View testID="approvals-done" style={styles.first}>
        <Card rows={tabs.done} keyOf={row => row.key} render={(row, index) => (row.type === 'question' ? <DoneRow {...shared(row, index, tabs.done)} item={row.item} at={row.at} /> : null)} />
      </View>
    ) : <Empty testID="approvals-done-empty" icon={{ ios: 'checkmark', android: 'check' }} title="Nothing answered today" message="Today’s answers show up here." />,
  };
  const empty = { waiting: nothingWaiting, agent: tabs.agents.length === 0, answered: tabs.done.length === 0 }[tab];
  const list = (
    <SkeletonSwap loading={empty && loading} skeleton={<View style={[styles.first, styles.card]}><CardSkeleton testID="approvals-skeleton" label="Loading approvals" /></View>}>
      {parts[tab]}
    </SkeletonSwap>
  );

  return (
    <TapGuard value={settled}>
    <KeepsSidebar>
    {/* On the folded iPhone Duo the list keeps the sidebar for Back, as its answers have text boxes: rows and boxes stop at it. */}
    <View style={[styles.fill, { backgroundColor: theme.colors.background, paddingTop: insets.top }, sidebar]}>
      <ApprovalNav testID="approvals-back">
        <NavButton testID="approvals-sort" label="Sort approvals" ios="line.3.horizontal.decrease" android="sort" onPress={() => router.push('/sort-approvals')} />
      </ApprovalNav>
      <Text variant="largeTitle" accessibilityRole="header" maxScale={1.3} style={styles.title}>Approvals</Text>
      <Segments<Tab>
        testIDPrefix="approvals-tab"
        selected={tab}
        onSelect={setTab}
        items={[
          { id: 'waiting', title: 'Waiting', count: tabs.waiting.filter(row => row.waiting).length + inTerminal.length, alert: true },
          { id: 'agent', title: 'With agents', count: tabs.agents.length, late: tabs.agents.some(row => row.type === 'question' && noAnswerYet(row.item, now)), counts: tabs.agents.length === 1 ? 'approval' : 'approvals' },
          { id: 'answered', title: 'Done today', count: tabs.done.length, counts: tabs.done.length === 1 ? 'approval' : 'approvals' },
        ]}
      />
      {/* A machine that isn't connected leaves the list: say why. */}
      <ConnectionBar notice={notice} onRetry={retry} />
      {/* The groups are one block, laid out by the sort, so the list holds it whole. */}
      <View style={styles.fill}>
      <LegendList
        key={tab}
        testID="approvals-list"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        data={ONE_BLOCK}
        keyExtractor={key => key}
        estimatedItemSize={400}
        extraData={list}
        initialScrollOffset={tab === 'waiting' ? initialScroll : 0}
        onScroll={event => { if (tab === 'waiting') noteScroll(SCROLL_KEY, event.nativeEvent.contentOffset.y); }}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        style={styles.fill}
        contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}
        renderItem={() => list}
      />
      </View>
      <ArchiveUndoBar held={archiving.held} onUndo={archiving.undo} bottom={insets.bottom + 12} />
      <ApprovalStrip testID="approvals-back" />
    </View>
    </KeepsSidebar>
    </TapGuard>
  );
}

const ONE_BLOCK = ['approvals'];

/** "Composer drag-drop" over its card, with its machine at the end. */
function GroupHeader({ label, count, machine }: { label: string; count: number; machine?: Machine }) {
  const theme = useTheme();
  return (
    <View style={styles.header} accessible accessibilityRole="header" accessibilityLabel={[label, machine ? `on ${machine.name}` : undefined, count].filter(Boolean).join(', ')}>
      {machine ? <View style={[styles.dot, { backgroundColor: theme.machine[machine.slot % theme.machine.length] }]} /> : null}
      <Text variant="callout" tone="secondary" numberOfLines={1} style={[styles.fill, styles.bold]}>{label}</Text>
      {machine ? <Text variant="rowDetail" tone="muted" numberOfLines={1} style={styles.machine}>{machine.name}</Text> : null}
    </View>
  );
}

function Card<T>({ rows, keyOf, render }: { rows: readonly T[]; keyOf: (row: T) => string; render: (row: T, index: number) => ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { borderColor: colors.cardBorder, backgroundColor: colors.card }]}>
      {rows.map((row, index) => <GroupedRow key={keyOf(row)} index={index} count={rows.length}>{render(row, index)}</GroupedRow>)}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '600' },
  title: { fontSize: 34, lineHeight: 41, letterSpacing: -0.6, paddingHorizontal: 16, paddingBottom: 8 },
  first: { paddingTop: 14 },
  gap: { height: 14 },
  offline: { paddingTop: 10 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  machine: { maxWidth: '40%' },
  dot: { width: 7, height: 7, borderRadius: 4 },
  card: { marginHorizontal: 16, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth * 2, overflow: 'hidden' },
  history: { marginHorizontal: 16, marginTop: 8 },
});
