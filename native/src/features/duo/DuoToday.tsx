import { LegendList } from '@legendapp/list/react-native';
import { Pressable, StyleSheet, View } from 'react-native';

import { approvalTime } from '@shared/approvalOrder';

import type { WaitingRow } from '@/features/allMachines/allMachinesList';
import { openWaitingRow } from '@/features/allMachines/AllMachinesRows';
import { openFromApprovals } from '@/features/approvals/openApproval';
import { approvalFrom } from '@/features/approvals/approvalRules';
import { useClock } from '@/features/home/HomeNotes';
import { homeSessions, rowTime, type SessionRow } from '@/features/home/homeSessions';
import { WorkingRing } from '@/features/home/SessionRows';
import { useBoard } from '@/features/home/useBoard';
import { useHomeFeeds } from '@/features/home/useHomeData';
import { useOpenFromHome } from '@/features/layout/wideLayout';
import { usePaneActions } from '@/features/panes/usePaneActions';
import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

/** How many waiting rows show before "N more in Approvals". */
const NEEDS_SHOWN = 4;

const waitingTime = (row: WaitingRow, now: number) => (row.type === 'question' ? approvalTime(row.item, at => rowTime(at, now)) : rowTime(row.at, now));

type Row = { kind: 'head'; key: string; title: string } | { kind: 'waiting'; key: string; row: WaitingRow } | { kind: 'more'; key: string; count: number } | { kind: 'working'; key: string; row: SessionRow };

/** The unfolded Duo on its side with nothing open: what waits on you, and what is working. */
export function DuoToday() {
  const { colors } = useTheme();
  const home = useHomeFeeds({ active: true });
  const { board, archiving } = useBoard(home.feeds);
  const { rows: sessions } = homeSessions(home.feeds, archiving.hidden);
  const actions = usePaneActions();
  const open = useOpenFromHome();
  const now = useClock();
  const currentKey = home.here.profile.id;
  const needs = board.waiting.filter(row => row.waiting && !row.stale);
  const working = sessions.filter(row => row.working);
  const items: Row[] = [
    { kind: 'head', key: 'h-needs', title: `Needs you · ${needs.length}` },
    ...needs.slice(0, NEEDS_SHOWN).map(row => ({ kind: 'waiting' as const, key: row.key, row })),
    ...(needs.length > NEEDS_SHOWN ? [{ kind: 'more' as const, key: 'more', count: needs.length - NEEDS_SHOWN }] : []),
    { kind: 'head', key: 'h-working', title: `Working · ${working.length}` },
    ...working.map(row => ({ kind: 'working' as const, key: row.key, row })),
  ];
  const openWaiting = (row: WaitingRow) => (row.type === 'question' ? openFromApprovals({ id: row.item.id, machineKey: row.machineKey }, 'waiting', currentKey) : openWaitingRow(row, 'waiting', currentKey));
  return (
    <View testID="duo-today" style={[styles.fill, { backgroundColor: colors.background }]}>
      <View style={styles.head}><Text variant="headline" accessibilityRole="header">Today</Text></View>
      <LegendList
        data={items}
        keyExtractor={item => item.key}
        getItemType={item => item.kind}
        estimatedItemSize={64}
        extraData={now}
        contentContainerStyle={styles.list}
        renderItem={({ item }) => {
          if (item.kind === 'head') return <Text variant="sectionLabel" tone="muted" accessibilityRole="header" style={styles.section}>{item.title.toUpperCase()}</Text>;
          if (item.kind === 'more') {
            return (
              <Pressable testID="duo-today-more" accessibilityRole="button" onPress={() => open({ pathname: '/approvals', params: {} })} style={styles.more}>
                <Text variant="callout" tone="accent">{`${item.count} more in Approvals`}</Text>
              </Pressable>
            );
          }
          const waiting = item.kind === 'waiting';
          const title = waiting ? (item.row.type === 'question' ? item.row.item.title : `${item.row.paneName} asks to go on`) : item.row.session.name;
          const from = waiting ? (item.row.type === 'question' ? approvalFrom(item.row.item) : item.row.paneName) : item.row.message ?? '';
          return (
            <Pressable testID={`duo-today-${item.key}`} accessibilityRole="button" accessibilityLabel={`${title}, ${from}`}
              onPress={() => (waiting ? openWaiting(item.row) : actions.openSession(item.row.session.id))}
              style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.surfacePressed : 'transparent', opacity: pressedOpacity(pressed) }]}>
              <View style={styles.body}>
                {waiting ? <Text variant="rowDetail" tone="secondary" numberOfLines={1}>{`${from} · ${waitingTime(item.row, now)}`}</Text> : null}
                <Text variant={waiting ? 'rowValue' : 'headline'} numberOfLines={2}>{title}</Text>
                {waiting ? null : <Text variant="rowDetail" tone="muted" numberOfLines={1}>{from}</Text>}
              </View>
              {waiting ? <Icon ios="chevron.right" android="chevron_right" size={14} /> : <WorkingRing size={15} />}
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  head: { height: 44, marginTop: 14, justifyContent: 'center', paddingLeft: 60, paddingRight: 16 },
  list: { width: '100%', maxWidth: 640, alignSelf: 'center', paddingHorizontal: 18, paddingBottom: 24 },
  section: { paddingTop: 16, paddingBottom: 6, paddingHorizontal: 4, letterSpacing: 0.6 },
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  more: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 10 },
});
