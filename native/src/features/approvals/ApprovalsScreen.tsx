import { LegendList } from '@legendapp/list/react-native';
import { router, Stack, useIsFocused } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { canClose } from '@shared/approvalReceipts';

import { feedsAnswered } from '@/features/allMachines/allMachinesList';
import { offlineAlert, openRecentRow, openWaitingRow, waitingRowText } from '@/features/allMachines/AllMachinesRows';
import { noteScroll, takeScroll } from '@/features/app/keptScroll';
import { ActivityRow, ApprovalRow, CardSkeleton, EmptyCard, HistoryLine } from '@/features/home/BoardRows';
import { useSeenWaiting, useShowsWaiting } from '@/features/home/seenStore';
import { terminalWaiting } from '@/features/home/statusBoard';
import { useBoard } from '@/features/home/useBoard';
import { useHomeFeeds } from '@/features/home/useHomeData';
import { ConnectionBar } from '@/features/hosts/ConnectionStatus';
import { AgentPromptActions } from '@/features/notify/AgentPromptActions';
import { Notice } from '@/features/panes/PaneKit';
import { usePaneActions } from '@/features/panes/usePaneActions';
import { useTheme } from '@/theme';
import { GroupedRow, Icon, SkeletonSwap, Text } from '@/ui';

import { ApprovalGroups } from './ApprovalGroups';
import { approvalRowSpoken, ApprovalRowLines } from './ApprovalRowLines';
import { notArchivedLine } from './archiveHold';
import { ArchiveUndoBar } from './ArchiveUndo';

const SCROLL_KEY = 'approvals';

/**
 * Approvals, from Home's button: what waits on you in the chosen sort, then Panes waiting in their
 * terminal (D-81), then the line that opens History. Every machine's on All machines, else the one
 * the phone is on. While it shows, nothing here counts as new.
 */
export function ApprovalsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { here, all, feeds, chipMachines, current, notice, retry, refetch } = useHomeFeeds({ active: useIsFocused() });
  const { archiving, board, held } = useBoard(feeds);
  const actions = usePaneActions();
  useShowsWaiting('needs');
  const justSeen = useSeenWaiting(state => state.justSeen);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    await refetch().catch(() => undefined);
    setRefreshing(false);
  };
  const [initialScroll] = useState(() => takeScroll(SCROLL_KEY));
  const currentKey = here.profile.id;
  const machineOf = (key: string) => chipMachines.find(machine => machine.key === key);
  // On All machines, rows carry their machine's mark.
  const markOf = (key: string) => (all ? machineOf(key) : undefined);
  const sayOffline = offlineAlert(feeds, chipMachines);
  const inTerminal = terminalWaiting(board, held);
  const nothingWaiting = board.waiting.length + board.offline.length + inTerminal.length === 0;
  const tint = theme.colors.waitingCard;

  const list = (
    <View>
      {/* A machine that isn't connected leaves the list: say why. */}
      <ConnectionBar notice={notice} onRetry={retry} />
      <SkeletonSwap loading={nothingWaiting && !feedsAnswered(feeds).approvals} skeleton={<CardSkeleton testID="approvals-skeleton" label="Loading approvals" />}>
        {board.waiting.length + board.offline.length > 0 ? (
          <ApprovalGroups
            entries={board.waiting}
            offline={board.offline}
            machineOf={machineOf}
            renderEntry={(row, listName) => {
              const { title, detail } = waitingRowText(row);
              const id = row.type === 'question' ? `notify-row-${row.item.id}` : `permission-row-${row.request.sessionId}`;
              return (
                <>
                  <ApprovalRow
                    testID={id}
                    title={title}
                    detail={detail}
                    below={row.type === 'question' ? <ApprovalRowLines item={row.item} testID={id} /> : undefined}
                    spoken={row.type === 'question' ? approvalRowSpoken(row.item) : undefined}
                    at={row.at}
                    machine={markOf(row.machineKey)}
                    stale={row.stale}
                    done={listName === 'agent' || !row.waiting}
                    fresh={justSeen.has(row.key)}
                    onPress={() => openWaitingRow(row, listName, currentKey)}
                    // The card's Close with no reason, for this machine's questions it can close.
                    onArchive={row.type === 'question' && listName === 'waiting' && row.machineKey === currentKey && !row.stale && canClose(row.item) ? {
                      swipeId: row.item.id,
                      archive: () => archiving.archive({ key: row.key, id: row.item.id, title: row.item.title }),
                    } : undefined}
                    background={tint}
                  />
                  {row.type === 'question' && row.item.state === 'waiting' ? (
                    <AgentPromptActions item={row.item} inset={33} machine={row.machineKey === currentKey ? null : machineOf(row.machineKey)?.profile ?? null} />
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
            {inTerminal.map((row, index) => (
              <GroupedRow key={row.key} index={index} count={inTerminal.length} background={tint}>
                <ActivityRow
                  row={row}
                  machine={markOf(row.machineKey)}
                  background={tint}
                  fresh={justSeen.has(row.key)}
                  onPress={() => openRecentRow(row, currentKey, actions, sayOffline)}
                  swipe={row.machineKey === currentKey && !row.stale ? {
                    onTogglePinned: () => actions.togglePanePinned(row.pane.id),
                    onArchive: () => actions.archivePane(row.pane),
                    onTogglePaused: () => actions.setPanePaused(row.pane.id, !row.pane.paused),
                  } : undefined}
                />
              </GroupedRow>
            ))}
          </View>
        ) : null}
        {nothingWaiting ? (
          <EmptyCard testID="approvals-empty" title="Nothing needs you" detail={!all && current?.readOnly ? `This phone only watches ${current.name}, so its questions and permission requests stay there. Agents waiting in their terminal show here.` : 'Questions, permission requests and agents waiting in their terminal land here.'} />
        ) : null}
      </SkeletonSwap>
      <HistoryLine stale={board.staleQuestions.length} done={board.answered.length} onPress={() => router.push('/history')} />
    </View>
  );

  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.grouped }]}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <Pressable testID="approvals-sort" accessibilityRole="button" accessibilityLabel="Sort approvals" hitSlop={10} onPress={() => router.push('/sort-approvals')} style={styles.sort}>
              <Icon ios="arrow.up.arrow.down" android="swap_vert" size={17} color={theme.colors.accentText} />
            </Pressable>
          ),
        }}
      />
      {/* The groups are one block (ApprovalGroups lays out the sort), so the list holds it whole. */}
      <LegendList
        testID="approvals-list"
        data={ONE_BLOCK}
        keyExtractor={key => key}
        estimatedItemSize={400}
        extraData={list}
        initialScrollOffset={initialScroll}
        onScroll={event => noteScroll(SCROLL_KEY, event.nativeEvent.contentOffset.y)}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        contentInsetAdjustmentBehavior="automatic"
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
        renderItem={() => list}
      />
      <ArchiveUndoBar held={archiving.held} onUndo={archiving.undo} bottom={insets.bottom + 12} />
    </View>
  );
}

const ONE_BLOCK = ['approvals'];

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: 12 },
  sort: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  terminalGroup: { marginTop: 8 },
  groupLabel: { fontWeight: '600', paddingHorizontal: 4, minHeight: 22, marginBottom: 4, textAlignVertical: 'center' },
});
