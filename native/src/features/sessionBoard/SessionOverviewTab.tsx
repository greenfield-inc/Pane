import { router } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { Linking, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { BOARD_STEP_LABEL, BOARD_WAITS_LABEL, boardActivity, boardDoneDetail, boardDuration, boardProgress, boardRowNote, boardTime, sessionBoard, type BoardRow, type BoardWaitsOn } from '@shared/sessionBoard';
import { SESSION_BOARD_STEPS, type OrchestrationSessionOverview } from '@shared/types/orchestrationSession';

import { useDaemonEvent, useInvokeQuery } from '@/daemon';
import { openSessionApproval } from '@/features/approvals/SessionApprovalsPill';
import { sessionWaitingApprovals } from '@/features/approvals/sessionApprovals';
import { useSessionTodoScope } from '@/features/approvals/useSessionTodoScope';
import { useNotifyShared } from '@/features/notify/hooks';
import { useTheme, withAlpha } from '@/theme';
import { Button, ErrorState, Icon, pressedOpacity, Skeleton, SkeletonSwap, Text, toastFailure } from '@/ui';

import { linkTarget } from './linkTarget';

const REFRESH_MS = 60_000;

/**
 * A Session's Overview tab: the desktop's live board, from the same read and the same rules
 * (`@shared/sessionBoard`). A computer on an older Pane sends fewer facts, so its board is plainer.
 */
export function SessionOverviewTab({ sessionId }: { sessionId: string }) {
  const theme = useTheme();
  const { colors } = theme;
  // No event says an agent rewrote its status file, so an open board also reads every minute.
  const overview = useInvokeQuery<OrchestrationSessionOverview>('orchestration-sessions:overview', [{ sessionId }], { refetchInterval: REFRESH_MS });
  useDaemonEvent('orchestration-sessions:overview-updated', () => void overview.refetch());
  useDaemonEvent('orchestration-sessions:changed', () => void overview.refetch());
  const shared = useNotifyShared();
  const todos = useSessionTodoScope(sessionId);
  const now = useNow();
  const [pulled, setPulled] = useState(false);
  const refresh = () => {
    setPulled(true);
    void overview.refetch().finally(() => setPulled(false));
  };

  if (overview.isError && !overview.data) return <ErrorState title="Couldn’t load the Overview" error={overview.error} onRetry={() => void overview.refetch()} />;
  const events = overview.data ? boardActivity(overview.data) : [];
  const board = overview.data ? sessionBoard(overview.data, sessionWaitingApprovals(shared.data, sessionId, todos)) : null;
  const record = overview.data?.session;
  return (
    <SkeletonSwap loading={!board} skeleton={<BoardSkeleton />} style={styles.fill}>
      {board && record ? (
        <ScrollView testID="session-overview" style={styles.fill} contentContainerStyle={styles.page} refreshControl={<RefreshControl refreshing={pulled} onRefresh={refresh} />}>
          <Text variant="footnote" tone="secondary" style={styles.numbers}>{boardProgress(board)}</Text>
          {record.blockers.length > 0 ? (
            <BoardSection title="Blockers">
              <Card border={withAlpha(colors.danger, 0.5)}>{record.blockers.map((blocker, index) => <Text key={index} variant="subhead" selectable style={styles.line}>{blocker}</Text>)}</Card>
            </BoardSection>
          ) : null}
          {board.waiting.length > 0 ? (
            <BoardSection title="Waiting on you">
              <Card border={withAlpha(colors.warning, 0.5)} tint={withAlpha(colors.warning, 0.1)}>
                {board.waiting.map((item, index) => (
                  <AttentionRow key={item.approvalId} first={index === 0} waitsOn="you" name={item.name} detail={item.question} time={`waited ${boardDuration(item.since, now)}`}>
                    <Button testID={`board-open-${item.approvalId}`} title="Open" accessibilityLabel={`Open: ${item.question}`} onPress={() => openSessionApproval(sessionId, { id: item.approvalId, list: 'waiting' })} />
                  </AttentionRow>
                ))}
              </Card>
            </BoardSection>
          ) : null}
          {board.stuck.length > 0 ? (
            <BoardSection title="Stuck">
              <Card border={withAlpha(colors.danger, 0.5)}>
                {board.stuck.map((row, index) => (
                  <AttentionRow key={row.key} first={index === 0} waitsOn="stuck" name={row.name} detail={row.reason} time={row.since === undefined ? undefined : `stopped ${boardDuration(row.since, now)} ago`}>
                    {row.opens ? <Button testID={`board-look-${row.key}`} title="Look" variant="secondary" accessibilityLabel={`Look at ${row.name}`} onPress={() => openPane(row.opens)} /> : null}
                  </AttentionRow>
                ))}
              </Card>
            </BoardSection>
          ) : null}
          <BoardSection title="Work">
            {board.work.length === 0
              ? <Text variant="subhead" tone="muted">{board.done.length > 0 ? 'Nothing in progress.' : 'No work yet. Each Pane that joins this Session shows up here.'}</Text>
              : <Work work={board.work} now={now} />}
          </BoardSection>
          {board.since ? (
            <BoardSection title={`Since you last looked at ${boardTime(board.since.at, now)}`}>
              <Card>
                {board.since.news.length === 0 ? <Text variant="subhead" tone="muted" style={styles.line}>Nothing new.</Text> : null}
                {board.since.news.map(news => (
                  <View key={news.key} style={styles.news}>
                    <Text variant="subhead" tone="secondary" style={styles.numbers}>{boardTime(news.at, now)}</Text>
                    <Text variant="subhead" style={styles.shrink}>{news.text}</Text>
                  </View>
                ))}
              </Card>
            </BoardSection>
          ) : null}
          <View style={[styles.folds, { borderColor: colors.border }]}>
            {board.done.length > 0 ? (
              <Fold title="Done" hint={String(board.done.length)}>
                {board.done.map(entry => <FoldLine key={entry.key} text={entry.label} note={boardDoneDetail(entry, now)} link={entry.link} />)}
              </Fold>
            ) : null}
            {board.pages.length > 0 ? (
              <Fold title="Pages" hint={String(board.pages.length)}>
                {board.pages.map((page, index) => <FoldLine key={index} text={page.label} note={page.note} link={page.link} />)}
              </Fold>
            ) : null}
            {board.decisions.length + record.decisions.length > 0 ? (
              <Fold title="Decisions" hint={String(board.decisions.length + record.decisions.length)}>
                {board.decisions.map((decision, index) => (
                  <FoldLine key={index} text={[decision.id, decision.item ? `${decision.item}:` : undefined, decision.answer].filter(Boolean).join(' ')} note={[decision.by, decision.when].filter(Boolean).join(', ') || undefined} />
                ))}
                {record.decisions.map((decision, index) => <FoldLine key={`recorded-${index}`} text={decision} />)}
              </Fold>
            ) : null}
            {record.goal || record.nextAction ? (
              <Fold title="Goal">
                {record.goal ? <FoldLine text={record.goal} /> : null}
                {record.nextAction ? <FoldLine text={record.nextAction} note="next step" /> : null}
              </Fold>
            ) : null}
            {events.length > 0 ? (
              <Fold title="Activity">
                {events.map(event => <FoldLine key={event.id} text={event.message} note={boardTime(Date.parse(event.at), now)} />)}
              </Fold>
            ) : null}
          </View>
        </ScrollView>
      ) : null}
    </SkeletonSwap>
  );
}

function openPane(target: BoardRow['opens']) {
  if (target) router.push({ pathname: '/pane/[paneId]', params: target.panelId ? { paneId: target.paneId, panelId: target.panelId } : { paneId: target.paneId } });
}

/** The current time, for "waited 12 min" labels. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function BoardSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text variant="sectionLabel" tone="muted" accessibilityRole="header">{title}</Text>
      {children}
    </View>
  );
}

function Card({ border, tint, children }: { border?: string; tint?: string; children: ReactNode }) {
  const { colors, radius } = useTheme();
  return <View style={[styles.card, { borderRadius: radius.card, borderColor: border ?? colors.cardBorder, backgroundColor: tint ?? colors.card }]}>{children}</View>;
}

function AttentionRow({ first, waitsOn, name, detail, time, children }: { first: boolean; waitsOn: BoardWaitsOn; name: string; detail?: string; time?: string; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.attention, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }]}>
      <Dot waitsOn={waitsOn} size={10} />
      <View style={styles.fill}>
        <Text variant="headline" numberOfLines={1}>{name}</Text>
        {detail ? <Text variant="footnote" tone="secondary" numberOfLines={3}>{detail}</Text> : null}
        {time ? <Text variant="caption" tone="secondary" style={styles.numbers}>{time}</Text> : null}
      </View>
      {children}
    </View>
  );
}

const LEGEND = ['agent', 'you', 'stuck', 'github'] as const;

function Work({ work, now }: { work: readonly BoardRow[]; now: number }) {
  const legend: readonly BoardWaitsOn[] = work.some(row => row.waitsOn === 'idle') ? [...LEGEND, 'idle'] : LEGEND;
  return (
    <View>
      <View style={styles.legend} accessible accessibilityLabel="The big dot's color says who a piece of work waits on">
        <LegendEntry dot={<Dot waitsOn="done" size={10} />} label="Done" />
        {legend.map(waits => <LegendEntry key={waits} dot={<Dot waitsOn={waits} size={10} />} label={BOARD_WAITS_LABEL[waits]} />)}
      </View>
      {work.map(row => <WorkRow key={row.key} row={row} now={now} />)}
    </View>
  );
}

function LegendEntry({ dot, label }: { dot: ReactNode; label: string }) {
  return <View style={styles.legendEntry}>{dot}<Text variant="caption" tone="secondary">{label}</Text></View>;
}

function WorkRow({ row, now }: { row: BoardRow; now: number }) {
  const { colors } = useTheme();
  const at = SESSION_BOARD_STEPS.indexOf(row.step);
  const ahead = withAlpha(colors.neutral, 0.5);
  const since = row.since === undefined ? '' : boardDuration(row.since, now);
  return (
    <Pressable
      testID={`board-row-${row.key}`}
      accessibilityRole={row.opens ? 'button' : undefined}
      accessibilityLabel={`${row.name}, ${BOARD_STEP_LABEL[row.step]}, ${boardRowNote(row)}. ${BOARD_WAITS_LABEL[row.waitsOn]}${since ? ` for ${since}` : ''}`}
      disabled={!row.opens}
      onPress={() => openPane(row.opens)}
      style={({ pressed }) => [styles.work, { borderTopColor: colors.border, opacity: pressedOpacity(pressed) }]}
    >
      <View style={styles.name}>
        <Text variant="callout" numberOfLines={1} style={styles.strong}>{row.name}</Text>
        <Text variant="caption" tone="muted" numberOfLines={1}>{`${BOARD_STEP_LABEL[row.step]} · ${boardRowNote(row)}`}</Text>
      </View>
      <View style={styles.rail}>
        {SESSION_BOARD_STEPS.map((step, index) => (
          <View key={step} style={styles.step}>
            {/* The line runs through the dots: green up to the step it is on, plain after it. */}
            <View style={[styles.line2, { backgroundColor: index === 0 ? 'transparent' : index <= at ? colors.success : ahead }]} />
            <View style={[styles.line2, styles.lineAfter, { backgroundColor: index === SESSION_BOARD_STEPS.length - 1 ? 'transparent' : index < at ? colors.success : ahead }]} />
            <Dot waitsOn={index === at ? row.waitsOn : index < at ? 'done' : 'ahead'} size={index === at ? 16 : 10} />
          </View>
        ))}
      </View>
      <Text variant="caption" tone="secondary" maxScale={1.2} style={[styles.since, styles.numbers]}>{since}</Text>
    </Pressable>
  );
}

function dotColor(waitsOn: BoardWaitsOn | 'done' | 'ahead', { colors }: ReturnType<typeof useTheme>): string {
  switch (waitsOn) {
    case 'done': return colors.success;
    case 'agent': return colors.info;
    case 'you': return colors.warning;
    case 'stuck': return colors.danger;
    case 'ahead': return withAlpha(colors.neutral, 0.5);
    default: return colors.neutral;
  }
}

function Dot({ waitsOn, size }: { waitsOn: BoardWaitsOn | 'done' | 'ahead'; size: number }) {
  const theme = useTheme();
  const color = dotColor(waitsOn, theme);
  const hollow = waitsOn === 'idle' || waitsOn === 'ahead';
  // Stuck is a diamond, so it reads apart from Agent working where a theme's blue is a red (Folio) and without color.
  const shape = waitsOn === 'stuck' ? { borderRadius: 2, transform: [{ rotate: '45deg' }, { scale: 0.85 }] } : { borderRadius: size / 2 };
  return <View style={[shape, { width: size, height: size, borderWidth: 2, borderColor: color, backgroundColor: hollow ? theme.colors.surface : color }]} />;
}

/** A closed line at the board's end that opens in place. */
function Fold({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={[styles.fold, { borderTopColor: colors.border }]}>
      <Pressable testID={`board-fold-${title.toLowerCase()}`} accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.foldHead, { opacity: pressedOpacity(pressed) }]}>
        <Icon ios={open ? 'chevron.down' : 'chevron.right'} android={open ? 'expand_more' : 'chevron_right'} size={14} color={colors.textMuted} />
        <Text variant="callout" tone="secondary" style={styles.fill}>{title}</Text>
        {hint ? <Text variant="footnote" tone="muted" style={styles.numbers}>{hint}</Text> : null}
      </Pressable>
      {open ? <View style={styles.foldBody}>{children}</View> : null}
    </View>
  );
}

function FoldLine({ text, note, link }: { text: string; note?: string; link?: string }) {
  const target = linkTarget(link);
  const open = () => {
    if (target?.kind === 'pane') openPane(target);
    else if (target) Linking.openURL(target.url).catch(() => toastFailure('Couldn’t open the link', 'No app on this phone opens it.'));
  };
  return (
    <Text variant="subhead" selectable={!target} accessibilityRole={target ? 'link' : undefined} tone={target ? 'accent' : 'primary'} onPress={target ? open : undefined}>
      {text}{note ? <Text variant="subhead" tone="muted">{` · ${note}`}</Text> : null}
    </Text>
  );
}

function BoardSkeleton() {
  return (
    <View testID="session-overview-skeleton" accessible accessibilityLabel="Loading the Overview" style={styles.page}>
      <Skeleton width={120} height={12} />
      {[0, 1, 2, 3].map(row => (
        <View key={row} style={styles.skeletonRow}><Skeleton width="34%" height={14} /><Skeleton width="62%" height={10} /></View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  page: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 18 },
  section: { gap: 8 },
  card: { borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingVertical: 4 },
  line: { paddingVertical: 6 },
  numbers: { fontVariant: ['tabular-nums'] },
  strong: { fontWeight: '600' },
  attention: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 6, marginBottom: 10 },
  legendEntry: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  work: { flexDirection: 'row', alignItems: 'center', minHeight: 56, borderTopWidth: StyleSheet.hairlineWidth },
  name: { width: '37%', paddingRight: 8, gap: 1 },
  rail: { flex: 1, flexDirection: 'row' },
  step: { flex: 1, height: 20, alignItems: 'center', justifyContent: 'center' },
  line2: { position: 'absolute', left: 0, right: '50%', top: 9, height: 2 },
  lineAfter: { left: '50%', right: 0 },
  since: { width: 74, textAlign: 'right' },
  news: { flexDirection: 'row', gap: 12, paddingVertical: 5 },
  folds: { borderBottomWidth: StyleSheet.hairlineWidth },
  fold: { borderTopWidth: StyleSheet.hairlineWidth },
  foldHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 },
  foldBody: { gap: 8, paddingLeft: 22, paddingBottom: 14 },
  skeletonRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', height: 40 },
});
