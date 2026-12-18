import { LegendList } from '@legendapp/list/react-native';
import { useIsFocused } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { canClose } from '@shared/approvalReceipts';

import { noteScroll, takeScroll } from '@/features/app/keptScroll';
import { buildAllMachinesList, feedsAnswered, sinceLabel } from '@/features/allMachines/allMachinesList';
import { openWaitingRow, waitingRowText } from '@/features/allMachines/AllMachinesRows';
import { notArchivedLine } from '@/features/approvals/archiveHold';
import { ArchiveUndoBar, useArchiveHold } from '@/features/approvals/ArchiveUndo';
import { ConnectionBar } from '@/features/hosts/ConnectionStatus';
import { BesideColumn, ScrollRest, useScrolledBy } from '@/features/layout/BesideColumn';
import { MachineMark } from '@/features/machines/MachineMark';
import { Notice } from '@/features/panes/PaneKit';
import { RowTouch } from '@/features/panes/RowTouch';
import { SwipeRow, useRowMenu, useSwipeRowAccessibility } from '@/features/panes/SwipeRow';
import { scaleBox, useTheme } from '@/theme';
import { GroupedRow, Icon, SkeletonSwap, Text } from '@/ui';

import { Card, CardSkeleton, EmptyCard, STALE_OPACITY } from './BoardRows';
import { historyTabLabel } from './historyLabel';
import { todayBuckets } from './statusBoard';
import { useHomeFeeds } from './useHomeData';

type HistoryTab = 'done' | 'stale';
/** Each tab keeps its own place: a restart reopens History on the tab it starts on, not the one that was picked. */
const scrollKey = (tab: HistoryTab) => `history:${tab}`;

/**
 * Home's History, from the "1 stale · 78 done today" line: today's answered and closed approvals by
 * time of day, or the stale ones (waiting three days unanswered). On All it covers every machine.
 * Pull to read both again. A stale approval of the machine the phone is on swipes left to archive,
 * held for Undo like Home's; a close the machine refuses brings the row back with the reason under it.
 */
export function HistoryScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const { feeds, all, chipMachines, here, notice, retry, refetch } = useHomeFeeds({ active: focused });
  const archiving = useArchiveHold();
  const listed = buildAllMachinesList(feeds, '');
  const answered = listed.answered;
  // An archive held for Undo leaves the list at once, as on Home.
  const staleQuestions = listed.staleQuestions.filter(row => !archiving.hidden.has(row.key));
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    await refetch().catch(() => undefined);
    setRefreshing(false);
  };
  // Until every machine's approvals have answered, an empty list is still loading, not empty.
  const loaded = feedsAnswered(feeds).approvals;
  const [picked, setPicked] = useState<HistoryTab | undefined>(undefined);
  const tab: HistoryTab = picked ?? (answered.length === 0 && staleQuestions.length > 0 ? 'stale' : 'done');
  const now = Date.now();
  const groups = tab === 'done'
    ? todayBuckets(answered, row => row.item.resolvedAt ?? row.item.createdAt, now)
    : staleQuestions.length > 0 ? [{ label: '', rows: staleQuestions }] : [];
  const [initialScroll] = useState(() => takeScroll(scrollKey(tab)));
  // Where a group rests is where it is drawn plus how far the list has scrolled (`BesideColumn`).
  const rest = useScrolledBy(initialScroll ?? 0);
  const machineOf = (key: string) => (all ? chipMachines.find(machine => machine.key === key) : undefined);

  return (
    <View style={styles.fill}>
    <ScrollRest scrolledBy={rest.scrolledBy} epoch={rest.epoch}>
    <LegendList
      testID="history-list"
      // Back at its row when a fold's restart reopened this screen; the top otherwise.
      initialScrollOffset={initialScroll}
      onScroll={event => { rest.onOffset(event.nativeEvent.contentOffset.y); noteScroll(scrollKey(tab), event.nativeEvent.contentOffset.y); }}
      refreshing={refreshing}
      onRefresh={() => void refresh()}
      extraData={archiving}
      data={groups}
      keyExtractor={group => group.label || 'stale'}
      estimatedItemSize={240}
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: theme.colors.background }}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
      ListHeaderComponent={(
        <View>
          {/* A machine that isn't connected leaves both lists: say why. */}
          <ConnectionBar notice={notice} onRetry={retry} />
          <BesideColumn>
          <View style={[styles.segments, { backgroundColor: theme.colors.surfaceRaised }]} accessibilityRole="tablist">
            {([['done', 'Done today', answered.length], ['stale', 'Stale', staleQuestions.length]] as const).map(([id, name, count]) => {
              const label = historyTabLabel(name, count, loaded);
              const on = id === tab;
              return (
                <Pressable
                  key={id}
                  testID={`history-tab-${id}`}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  onPress={() => setPicked(id)}
                  style={[styles.segment, on && { backgroundColor: theme.colors.surfacePressed }]}
                >
                  <Text variant="rowDetail" style={[styles.bold, { color: on ? theme.colors.text : theme.colors.textMuted }]}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
          </BesideColumn>
        </View>
      )}
      ListEmptyComponent={(
        <SkeletonSwap loading={!loaded} skeleton={<View style={styles.groupTop}><CardSkeleton testID="history-skeleton" label="Loading history" /></View>}>
          <EmptyCard
            testID="history-empty"
            title={tab === 'done' ? 'Nothing done today yet' : 'Nothing stale'}
            detail={tab === 'done' ? 'Approvals you or Autopilot answer today show here.' : 'Approvals that wait three days unanswered show here.'}
          />
        </SkeletonSwap>
      )}
      renderItem={({ item: group }) => (
        // A group that rests beside the iPhone Duo's status column or its Back button keeps clear of them.
        <BesideColumn>
          {group.label ? <Text variant="footnote" tone="muted" style={styles.groupLabel} accessibilityRole="header">{group.label.toUpperCase()}</Text> : <View style={styles.groupGap} />}
          <Card>
            {group.rows.map((row, index) => {
              const { title, detail } = waitingRowText(row);
              const machine = machineOf(row.machineKey);
              const time = sinceLabel(tab === 'done' ? row.item.resolvedAt ?? row.item.createdAt : row.item.createdAt, now);
              // The card's Close with no reason, for this machine's stale questions it can close.
              const archive = tab === 'stale' && row.machineKey === here.profile.id && !row.stale && canClose(row.item)
                ? () => archiving.archive({ key: row.key, id: row.item.id, title: row.item.title })
                : undefined;
              const refused = tab === 'stale' ? archiving.failed.get(row.key) : undefined;
              return (
                <GroupedRow key={row.key} index={index} count={group.rows.length}>
                <HistoryRow
                  id={row.item.id}
                  title={title}
                  detail={detail}
                  time={time}
                  spoken={[title, detail, time, machine?.name].filter(Boolean).join(', ')}
                  done={tab === 'done'}
                  dimmed={row.stale}
                  machine={machine ? <MachineMark os={machine.os} slot={machine.slot} state={machine.state} size={12} /> : null}
                  onPress={() => openWaitingRow(row, tab === 'done' ? 'answered' : 'stale', here.profile.id)}
                  onArchive={archive}
                />
                {refused === undefined ? null : (
                  <Notice testID={`history-archive-error-${row.item.id}`} danger message={notArchivedLine(refused)} action={{ title: 'Dismiss', onPress: () => archiving.dismiss(row.key) }} />
                )}
                </GroupedRow>
              );
            })}
          </Card>
        </BesideColumn>
      )}
    />
    </ScrollRest>
    <ArchiveUndoBar held={archiving.held} onUndo={archiving.undo} bottom={insets.bottom + 12} />
    </View>
  );
}

/** One answered, closed or stale approval. With `onArchive` it swipes left to archive, and offers it on a long press. */
function HistoryRow({ id, title, detail, time, spoken, done, dimmed, machine, onPress, onArchive }: {
  id: string;
  title: string;
  detail: string;
  time: string;
  spoken: string;
  done: boolean;
  dimmed: boolean;
  machine: ReactNode;
  onPress: () => void;
  onArchive?: () => void;
}) {
  const theme = useTheme();
  const actions = onArchive ? { onArchive } : undefined;
  const accessibility = useSwipeRowAccessibility(actions);
  const menu = useRowMenu(title, onPress, actions);
  const row = (
    <Pressable
      testID={`history-row-${id}`}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      {...accessibility}
      {...menu}
      onPress={onPress}
      style={({ pressed }) => [styles.row, { opacity: dimmed ? STALE_OPACITY : 1, backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.card }]}
    >
      <View style={scaleBox(styles.icon, theme.uiScale)}>
        {done
          ? <Icon ios="checkmark.circle" android="check_circle" size={15} color={theme.colors.neutral} />
          : <Icon ios="hourglass" android="hourglass_empty" size={15} color={theme.colors.warning} />}
      </View>
      <View style={styles.fill}>
        <View style={styles.titleLine}>
          {machine}
          <Text variant="callout" tone="secondary" numberOfLines={1} style={[styles.fill, styles.bold]}>{title}</Text>
          <Text variant="footnote" tone="muted">{time}</Text>
        </View>
        <Text variant="rowDetail" tone="muted" numberOfLines={2}>{detail}</Text>
      </View>
    </Pressable>
  );
  return onArchive ? <SwipeRow testIDPrefix="history" id={id} onArchive={onArchive}>{row}</SwipeRow> : <RowTouch>{row}</RowTouch>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '600' },
  content: { paddingHorizontal: 12, paddingTop: 4 },
  segments: { flexDirection: 'row', gap: 2, padding: 2, borderRadius: 9, marginHorizontal: 4 },
  segment: { flex: 1, height: 32, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  groupLabel: { fontWeight: '600', letterSpacing: 0.2, paddingHorizontal: 8, paddingTop: 18, paddingBottom: 6 },
  groupGap: { height: 12 },
  // The gap a group's card keeps under the segments.
  groupTop: { marginTop: 12 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 11, paddingHorizontal: 14, paddingVertical: 11 },
  icon: { width: 15, height: 20, justifyContent: 'center' },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
});
