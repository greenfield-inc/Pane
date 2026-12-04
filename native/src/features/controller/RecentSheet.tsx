import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { buildAllMachinesList, feedsAnswered, recentlyOpened, type RecentRow } from '@/features/allMachines/allMachinesList';
import { offlineAlert, openRecentRow, RecentRowView } from '@/features/allMachines/AllMachinesRows';
import { sessionKey } from '@/features/approvals/approvals';
import { CardSkeleton } from '@/features/home/BoardRows';
import { sessionWaiting } from '@/features/home/statusBoard';
import { useHomeFeeds } from '@/features/home/useHomeData';
import { usePaneActions } from '@/features/panes/usePaneActions';
import { useTheme } from '@/theme';
import { GroupedRow, Sheet, SkeletonSwap, Text } from '@/ui';

import { FocusScope } from './FocusScope';

/**
 * A controller's − : the Panes and Sessions last opened on any device, as
 * Home's Recent lists them, to pick with the stick and A. B closes it.
 */
export function RecentSheet() {
  return <RecentPicker title="Recent" testID="recent-sheet" empty="Panes and Sessions you open show here." />;
}

/**
 * Recent as a sheet to pick from. `onPick` gets the chosen row before it
 * opens; `children` sit between the title and the rows.
 */
export function RecentPicker({ title, testID, empty, onPick, children }: { title: string; testID: string; empty: string; onPick?: (row: RecentRow) => void; children?: ReactNode }) {
  const theme = useTheme();
  const { here, all, feeds, chipMachines } = useHomeFeeds({ active: true });
  const actions = usePaneActions();
  const board = buildAllMachinesList(feeds, '');
  const rows = recentlyOpened(board.recent);
  const waiting = sessionWaiting(board);
  const sayOffline = offlineAlert(feeds, chipMachines);
  const close = () => router.back();
  return (
    <FocusScope bare onBack={close}>
      <Sheet title={title} testID={testID}>
        {children}
        {rows.length === 0 ? (
          // Until every machine's lists have answered, nothing listed is still loading, not empty.
          <SkeletonSwap loading={!feedsAnswered(feeds).lists} skeleton={<CardSkeleton testID={`${testID}-skeleton`} label="Loading recent Panes and Sessions" />}>
            <Text testID={`${testID}-empty`} variant="body" tone="secondary">{empty}</Text>
          </SkeletonSwap>
        ) : (
          <View style={[styles.card, { borderRadius: theme.radius.card, backgroundColor: theme.colors.surfaceRaised }]}>
            {rows.map((row, index) => (
              <GroupedRow key={row.key} index={index} count={rows.length}>
              <RecentRowView
                idPrefix={testID}
                inCard
                row={row}
                at={row.openedAt}
                waiting={row.type === 'session' ? waiting.get(sessionKey(row.machineKey, row.session.id)) ?? 0 : 0}
                machine={all ? chipMachines.find(machine => machine.key === row.machineKey) : undefined}
                named
                currentKey={here.profile.id}
                actions={actions}
                onOpen={() => {
                  onPick?.(row);
                  close();
                  openRecentRow(row, here.profile.id, actions, sayOffline);
                }}
              />
              </GroupedRow>
            ))}
          </View>
        )}
      </Sheet>
    </FocusScope>
  );
}

const styles = StyleSheet.create({
  card: { overflow: 'hidden' },
});
