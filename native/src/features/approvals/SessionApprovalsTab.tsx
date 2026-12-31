import { use, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { withoutPaths } from '@shared/attachedFiles';

import { useReadOnlyHost, useDaemon } from '@/daemon';
import { ScrollView } from '@/features/layout/scrollBar';
import { hasStatusColumn } from '@/features/layout/statusColumn';
import { useNotifyShared } from '@/features/notify/hooks';
import { useKeyboardVisible } from '@/features/layout/useKeyboardVisible';
import { RowTouch } from '@/features/panes/RowTouch';
import { FloatTop } from '@/features/layout/floating';
import { useTheme } from '@/theme';
import { EmptyState, ErrorState, Icon, pressedOpacity, restingGap, SkeletonSwap, Text } from '@/ui';
import { showToast } from '@/ui/toast';
import { CardSkeleton } from '@/features/home/BoardRows';

import { AnswerCard } from './AnswerCard';
import { AnswerComposer } from './AnswerComposer';
import { useAnswering, useRetitled, useWanted } from './Answering';
import { targetPosition } from './answerInPlace';
import { useUnheldNotify } from './ArchiveUndo';
import { approvalMark } from './heldRows';
import { sessionApprovalRows, type SessionApprovalRow } from './sessionApprovalRows';
import { openSessionApproval } from './SessionApprovalsPill';
import { TapGuard, useTapGuard } from './tapGuard';
import { useSessionTodoScope } from './useSessionTodoScope';

/**
 * A Session's Approvals tab: every approval waiting in it as a card answered in place, then those
 * its agents are reading a reply to, then what was answered today. Words typed for a question go
 * through the composer at the bottom, as in the chat.
 */
export function SessionApprovalsTab({ sessionId }: { sessionId: string }) {
  const shared = useNotifyShared();
  // One dismissed and held for Undo has left its list.
  const unheld = useUnheldNotify(shared.data);
  const floatTop = use(FloatTop);
  const todos = useSessionTodoScope(sessionId);
  const { profile, listsSince } = useDaemon();
  const readOnly = useReadOnlyHost();
  const rows = sessionApprovalRows(unheld, sessionId, Date.now(), todos);
  const cards = rows.flatMap(row => (row.kind === 'card' ? [row.item] : []));
  const answering = useAnswering(cards);
  const wanted = useWanted(cards);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void shared.refetch().catch(() => undefined).then(() => setRefreshing(false));
  };
  // An open question reworded while its reply was typed: the words stay in the reply box, held.
  useRetitled(answering?.item, () => {
    showToast({ message: 'This question changed. Anything you typed is kept on its card.' });
    answering?.done();
  });
  // The composer and the keyboard take the lower half: the question being answered stays above them.
  const list = useRef<ScrollView>(null);
  // State, so a scroll aims again once the composer and the keyboard have taken their part of it.
  const [listHeight, setListHeight] = useState(0);
  const places = useRef(new Map<string, { y: number; height: number }>());
  /** Scrolls a card so that `share` of the way down it sits `share` of the way down the list. */
  const scrollTo = (key: string, share: number) => {
    const place = places.current.get(key);
    if (place) list.current?.scrollTo({ y: Math.max(0, place.y + share * (place.height - listHeight)), animated: true });
  };
  const keyboard = useKeyboardVisible();
  const at = answering?.item.id;
  const share = answering ? targetPosition(answering.item, answering.target) : 0;
  useEffect(() => {
    if (!at || !keyboard) return undefined;
    // `share` is how far down the card the question ends.
    const timer = setTimeout(() => scrollTo(at, share), 80);
    return () => clearTimeout(timer);
  }, [at, share, keyboard, listHeight]);
  // A tap on an unfinished Send, once per tap; one made before this tab opened is done with.
  const tap = wanted?.tap ?? 0;
  const wantedAt = wanted?.item.id;
  const wantedShare = wanted ? targetPosition(wanted.item, wanted) : 0;
  const seenTap = useRef(tap);
  useEffect(() => {
    if (!wantedAt || seenTap.current === tap) return undefined;
    const timer = setTimeout(() => {
      seenTap.current = tap;
      scrollTo(wantedAt, wantedShare);
    }, 80);
    return () => clearTimeout(timer);
  }, [tap, wantedAt, wantedShare, keyboard, listHeight]);
  // The Duo's list runs on to the window's edge, so no empty band cuts a card's Submit off above it. The composer takes that band's place.
  const insets = useSafeAreaInsets();
  const band = answering || !hasStatusColumn(insets) ? 0 : restingGap(insets, true, Platform.OS);
  const empty = rows.length === 0;
  const settled = useTapGuard(JSON.stringify(rows.map(row => (row.kind === 'label' ? row.key : approvalMark(row.item)))));
  return (
    <TapGuard value={settled}>
    <View testID="session-approvals" style={styles.fill}>
      <View style={styles.fill}>
      <SkeletonSwap loading={empty && shared.isPending} skeleton={<View style={[styles.content, { paddingTop: floatTop }]}><CardSkeleton testID="session-approvals-skeleton" label="Loading approvals" /></View>} style={styles.fill}>
        {shared.isError && (empty || !shared.data) ? <ErrorState title="Couldn’t read Approvals" error={shared.error} onRetry={() => void shared.refetch()} /> : empty && shared.dataUpdatedAt < listsSince ? (
          // The list is from before the live connection opened: a question may have come since.
          <EmptyState
            testID="session-approvals-checking"
            icon={<Icon ios="tray" android="inbox" size={34} />}
            title="Checking…"
            message={`What’s waiting on you shows here once ${profile.label} answers.`}
          />
        ) : empty ? (
          <EmptyState
            testID="session-approvals-empty"
            icon={<Icon ios="tray" android="inbox" size={34} />}
            title="Nothing waiting on you"
            message={readOnly ? `This phone only watches ${profile.label}, so its questions stay there.` : 'Questions from this Session show up here, and you can answer them in place.'}
          />
        ) : (
          // Not a virtualized list: one adds up the height itself, and when that came out short the last card couldn't be reached.
          <ScrollView
            ref={list}
            testID="session-approvals-list"
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
            onLayout={event => setListHeight(event.nativeEvent.layout.height)}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            style={[styles.fill, { marginBottom: -band }]}
            contentContainerStyle={[styles.content, { paddingTop: floatTop, paddingBottom: styles.content.paddingBottom + band }]}
          >
            {rows.map(row => (
              <View key={row.key} onLayout={event => { places.current.set(row.key, event.nativeEvent.layout); }}>
                <ApprovalsRow row={row} sessionId={sessionId} />
              </View>
            ))}
          </ScrollView>
        )}
      </SkeletonSwap>
      </View>
      {answering ? <View style={styles.dock}><AnswerComposer key={`${answering.item.id}/${answering.target.box}`} item={answering.item} target={answering.target} onDone={answering.done} /></View> : null}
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
  const summary = item.answerSummary ? withoutPaths(item.answerSummary) : item.closed?.reason;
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
