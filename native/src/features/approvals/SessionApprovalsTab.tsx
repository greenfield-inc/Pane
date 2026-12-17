import { LegendList, type LegendListRef } from '@legendapp/list/react-native';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useReadOnlyHost, useDaemon } from '@/daemon';
import { useNotifyShared } from '@/features/notify/hooks';
import { useKeyboardVisible } from '@/features/layout/useKeyboardVisible';
import { RowTouch } from '@/features/panes/RowTouch';
import { BesideColumn, ScrollRest, useFolded, useScrolledBy, useSidebarInset } from '@/features/layout/BesideColumn';
import { STRIP_CLEARANCE } from '@/features/layout/statusColumn';
import { useTheme } from '@/theme';
import { EmptyState, ErrorState, Icon, pressedOpacity, SkeletonSwap, Text } from '@/ui';
import { showToast } from '@/ui/toast';
import { CardSkeleton } from '@/features/home/BoardRows';

import { AnswerCard } from './AnswerCard';
import { AnswerComposer } from './AnswerComposer';
import { useAnswering, useRetitled, useWanted } from './Answering';
import { boxStands, targetPosition } from './answerInPlace';
import { approvalMark } from './heldRows';
import { sessionApprovalRows, type SessionApprovalRow } from './sessionApprovalRows';
import { openSessionApproval } from './SessionApprovalsPill';
import { TapGuard, useTapGuard } from './tapGuard';
import { UndoFrame } from './undoInView';
import { useSessionTodoScope } from './useSessionTodoScope';

/**
 * A Session's Approvals tab: every approval waiting in it as a card answered in place, then those
 * its agents are reading a reply to, then what was answered today. Words typed for a question go
 * through the composer at the bottom, as in the chat.
 */
export function SessionApprovalsTab({ sessionId }: { sessionId: string }) {
  const shared = useNotifyShared();
  // On the folded Duo the list runs under the status column: rows beside it step aside, the last clears its buttons.
  const folded = useFolded();
  const besideColumn = useSidebarInset();
  const rest = useScrolledBy();
  const todos = useSessionTodoScope(sessionId);
  const { profile } = useDaemon();
  const readOnly = useReadOnlyHost();
  const rows = sessionApprovalRows(shared.data, sessionId, Date.now(), todos);
  const cards = rows.flatMap(row => (row.kind === 'card' ? [row.item] : []));
  const answering = useAnswering(cards);
  const wanted = useWanted(cards);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void shared.refetch().catch(() => undefined).then(() => setRefreshing(false));
  };
  // An update reworded what was being typed into: its words stay on the card, for the person to copy.
  const reworded = answering !== null && !boxStands(answering.item, answering.target.box);
  const stopAnswering = useEffectEvent(() => {
    showToast({ message: 'This question changed. Anything you typed is kept on its card.' });
    answering?.done();
  });
  useEffect(() => { if (reworded) stopAnswering(); }, [reworded]);
  // An open question types into the shared reply box, which stands through a new title: its words stay there, held.
  useRetitled(answering?.item, () => stopAnswering());
  // The composer and the keyboard take the lower half: the question being answered stays above them.
  const list = useRef<LegendListRef>(null);
  const keyboard = useKeyboardVisible();
  const at = answering ? rows.findIndex(row => row.key === answering.item.id) : -1;
  const share = answering ? targetPosition(answering.item, answering.target) : 0;
  useEffect(() => {
    if (at < 0 || !keyboard) return undefined;
    // After the list has its shorter height. `share` is how far down the card the question ends.
    const timer = setTimeout(() => void list.current?.scrollToIndex({ index: at, animated: true, viewPosition: share }), 80);
    return () => clearTimeout(timer);
  }, [at, share, keyboard]);
  // A tap on an unfinished Send, once per tap; one made before this tab opened is done with.
  const tap = wanted?.tap ?? 0;
  const wantedAt = wanted ? rows.findIndex(row => row.key === wanted.item.id) : -1;
  const wantedShare = wanted ? targetPosition(wanted.item, wanted) : 0;
  const seenTap = useRef(tap);
  useEffect(() => {
    if (wantedAt < 0 || seenTap.current === tap) return undefined;
    const timer = setTimeout(() => {
      seenTap.current = tap;
      void list.current?.scrollToIndex({ index: wantedAt, animated: true, viewPosition: wantedShare });
    }, 80);
    return () => clearTimeout(timer);
  }, [tap, wantedAt, wantedShare, keyboard]);
  const empty = rows.length === 0;
  const settled = useTapGuard(JSON.stringify(rows.map(row => (row.kind === 'label' ? row.key : approvalMark(row.item)))));
  return (
    <TapGuard value={settled}>
    <View testID="session-approvals" style={styles.fill}>
      <UndoFrame style={styles.fill}>
      <SkeletonSwap loading={empty && shared.isPending} skeleton={<View style={styles.content}><CardSkeleton testID="session-approvals-skeleton" label="Loading approvals" /></View>} style={styles.fill}>
        {shared.isError && !shared.data ? <ErrorState title="Couldn’t read Approvals" error={shared.error} onRetry={() => void shared.refetch()} /> : empty ? (
          <EmptyState
            testID="session-approvals-empty"
            icon={<Icon ios="tray" android="inbox" size={34} />}
            title="Nothing waiting on you"
            message={readOnly ? `This phone only watches ${profile.label}, so its questions stay there.` : 'Questions from this Session show up here, and you can answer them in place.'}
          />
        ) : (
          <ScrollRest scrolledBy={rest.scrolledBy} epoch={rest.epoch}>
          <LegendList
            ref={list}
            testID="session-approvals-list"
            data={rows}
            keyExtractor={row => row.key}
            getItemType={row => row.kind}
            estimatedItemSize={220}
            recycleItems={false}
            // A sent card shrinks to two lines: holding the rows below it in place left a gap above them.
            maintainVisibleContentPosition={false}
            extraData={sessionId}
            refreshing={refreshing}
            onRefresh={refresh}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            style={styles.fill}
            contentContainerStyle={[styles.content, folded ? { paddingBottom: STRIP_CLEARANCE } : null]}
            onScroll={event => rest.onOffset(event.nativeEvent.contentOffset.y)}
            renderItem={({ item: row }) => <BesideColumn><ApprovalsRow row={row} sessionId={sessionId} /></BesideColumn>}
          />
          </ScrollRest>
        )}
      </SkeletonSwap>
      </UndoFrame>
      {answering && !reworded ? <View style={[styles.dock, besideColumn]}><AnswerComposer key={`${answering.item.id}/${answering.target.box}`} item={answering.item} target={answering.target} onDone={answering.done} /></View> : null}
    </View>
    </TapGuard>
  );
}

function ApprovalsRow({ row, sessionId }: { row: SessionApprovalRow; sessionId: string }) {
  const theme = useTheme();
  const { colors } = theme;
  if (row.kind === 'label') {
    return (
      <View style={styles.label} accessible accessibilityRole="header" accessibilityLabel={`${row.title}, ${row.count}`}>
        <Text variant="callout" tone="secondary" style={styles.labelText}>{row.title}</Text>
        <Text variant="rowDetail" tone="muted">{row.count}</Text>
      </View>
    );
  }
  if (row.kind === 'card') return <View style={styles.row}><AnswerCard item={row.item} sessionId={sessionId} /></View>;
  const { item } = row;
  const closed = item.state === 'expired';
  const summary = item.answerSummary ?? item.closed?.reason;
  return (
    <RowTouch>
      <Pressable
        testID={`answered-row-${item.id}`}
        accessibilityRole="button"
        accessibilityLabel={[closed ? 'Closed' : 'Answered', item.title, summary].filter(Boolean).join(', ')}
        accessibilityHint="Opens the approval in full"
        onPress={() => openSessionApproval(sessionId, { id: item.id, list: 'answered' })}
        style={({ pressed }) => [styles.done, { borderBottomColor: colors.border, opacity: pressedOpacity(pressed) }]}
      >
        <View style={styles.mark}>{closed ? <Icon ios="minus.circle" android="do_not_disturb_on" size={15} /> : <Icon ios="checkmark" android="check" size={15} color={colors.success} />}</View>
        <View style={styles.doneText}>
          <Text variant="callout" numberOfLines={2}>{item.title}</Text>
          {summary ? <Text variant="subhead" tone="muted" numberOfLines={2}>{summary}</Text> : null}
        </View>
      </Pressable>
    </RowTouch>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  content: { paddingHorizontal: 16, paddingBottom: 24 },
  label: { flexDirection: 'row', alignItems: 'center', minHeight: 24, marginTop: 14, marginBottom: 8 },
  labelText: { flex: 1, fontWeight: '600' },
  row: { paddingBottom: 12 },
  done: { flexDirection: 'row', gap: 10, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  mark: { width: 18, height: 20, alignItems: 'center', justifyContent: 'center' },
  doneText: { flex: 1, minWidth: 0, gap: 2 },
  dock: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 6 },
});
