import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { originLine } from '@shared/approvalReceipts';
import type { NotifyItem } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { Focusable } from '@/features/controller/Focusable';
import { rowTime } from '@/features/home/homeSessions';
import { WorkingRing } from '@/features/home/SessionRows';
import { inTerminalMessage, replyStateLine, type ReplyTone } from '@/features/notify/notifyQuestions';
import { useApprovalReply } from '@/features/notify/replyDrafts';
import { SwipeRow, useRowMenu, useSwipeRowAccessibility } from '@/features/panes/SwipeRow';
import { monoFontFamily, useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { doneDetail, rowAnswers, rowCommand } from './approvalRules';
import { questionSubtitle } from './approvals';
import { useGuardedPress, useTapGuard } from './tapGuard';
import { offersUndo, UNDO_MS, useSendAnswer } from './useSendAnswer';

interface RowBase {
  onPress: () => void;
  now: number;
  /** No line under the last row of a card. */
  last: boolean;
  testID: string;
}

/**
 * A question that waits on the person: its title, two lines of why (a longer one ends in …, and the row opens the rest), what it would run, and its answers
 * one tap away. Once answered (`held`) it keeps its place and height for as long as Undo works.
 */
export function WaitingApprovalRow({ item, at, fresh, origin, machineName, machine, canAnswer, onArchive, held, place, onScreen, onHeldEnd, ...row }: RowBase & {
  item: NotifyItem;
  held: boolean;
  /** What is above it on the list (`placeInList`). */
  place: string;
  /** Whether a part of the row is in sight on the list. */
  onScreen: (part: View | null) => boolean;
  onHeldEnd: () => void;
  at: number;
  /** New since the person last looked. */
  fresh: boolean;
  /** Says whose it is, where the list has no Session above it. */
  origin: boolean;
  machineName?: string;
  /** Another saved machine that holds it; null for the one the phone is on. */
  machine: RemotePaneConnectionProfile | null;
  /** False on a machine this phone only watches. */
  canAnswer: boolean;
  onArchive?: () => void;
}) {
  const { colors } = useTheme();
  const answer = useSendAnswer(item, useApprovalReply(item), machine);
  const strip = useRef<View>(null);
  const showsUndo = useEffectEvent(() => canAnswer && onScreen(strip.current));
  useEffect(() => offersUndo(item.id, () => showsUndo()), [item.id]);
  const status = replyStateLine(item);
  const tones: Record<ReplyTone, string> = { success: colors.success, warning: colors.warning, accent: colors.accentText, muted: colors.textSecondary };
  const offered = rowAnswers(item);
  const command = rowCommand(item);
  const subtitle = item.agentPrompt?.inTerminal ? inTerminalMessage(item) : item.agentPrompt ? undefined : questionSubtitle(item);
  const from = origin ? [originLine(item, ''), machineName].filter(Boolean).join(' · ') : undefined;
  return (
    <Row
      {...row}
      title={item.title}
      // Nobody answers what they can't read: beside answers the title wraps. A permission prompt names what it would run there.
      wholeTitle={offered.kind === 'answers' || item.agentPrompt !== undefined}
      at={at}
      leading={<View style={styles.dotSlot}>{fresh ? <View testID={`${row.testID}-new`} style={[styles.dot, { backgroundColor: colors.accent }]} /> : null}</View>}
      spoken={[fresh ? 'New' : undefined, item.title, from, subtitle, command?.text, status?.text, machineName]}
      onArchive={onArchive ? { swipeId: item.id, archive: onArchive } : undefined}
      below={canAnswer || held ? (
        <View ref={strip} collapsable={false}>
          <View style={[styles.chips, held && styles.hidden]} pointerEvents={held ? 'none' : 'auto'} accessibilityElementsHidden={held} importantForAccessibility={held ? 'no-hide-descendants' : 'auto'}>
            {offered.kind === 'open'
              ? <Chip testID={`${row.testID}-open`} title={offered.title} spoken={`${offered.title}, ${item.title}`} opens onPress={row.onPress} />
              : offered.answers.map(({ label, recommended, opens }, index) => (
                <Chip key={label} testID={`${row.testID}-answer-${index}`} title={label} spoken={[label, recommended && 'recommended', item.title].filter(Boolean).join(', ')} go={recommended} opens={opens} disabled={answer.busy} onPress={() => (opens ? row.onPress() : answer.sendPicks([label]))} />
              ))}
          </View>
          {held ? <HeldAnswer testID={row.testID} place={place} title={item.title} summary={item.answerSummary} undoing={answer.undoing} onUndo={canAnswer ? answer.undo : undefined} onEnd={onHeldEnd} /> : null}
        </View>
      ) : undefined}
    >
      {from ? <Text variant="rowDetail" tone="secondary" numberOfLines={1}>{from}</Text> : null}
      {subtitle ? <Text testID={`${row.testID}-subtitle`} variant="subhead" tone="muted" numberOfLines={2}>{subtitle}</Text> : null}
      {command ? <Text testID={`${row.testID}-command`} variant="footnote" tone="secondary" numberOfLines={command.whole ? undefined : 2} style={styles.command}>{command.text}</Text> : null}
      {status ? <Text testID={`${row.testID}-status`} variant="rowDetail" numberOfLines={1} style={{ color: tones[status.tone] }}>{status.text}</Text> : null}
    </Row>
  );
}

/** Over an answered row's buttons: what was sent, where they were, and Undo at the far end, away from a second tap. */
function HeldAnswer({ place, title, summary, undoing, onUndo, onEnd, testID }: { place: string; title: string; summary?: string; undoing: boolean; onUndo?: () => void; onEnd: () => void; testID: string }) {
  const { colors } = useTheme();
  const end = useEffectEvent(onEnd);
  useEffect(() => {
    const timer = setTimeout(() => end(), UNDO_MS);
    return () => clearTimeout(timer);
  }, []);
  const undo = useGuardedPress(() => onUndo?.(), useTapGuard(place));
  return (
    <View style={styles.held}>
      <Icon ios="checkmark" android="check" size={16} color={colors.success} />
      <Text testID={`${testID}-held`} variant="callout" numberOfLines={1} accessibilityLiveRegion="polite" style={[styles.fill, styles.bold, { color: colors.success }]}>{summary?.trim() || 'Sent'}</Text>
      {onUndo ? (
        <Pressable testID={`${testID}-undo`} accessibilityRole="button" accessibilityLabel={`Undo, ${title}`} accessibilityState={{ disabled: undoing, busy: undoing }} disabled={undoing} hitSlop={12} {...undo}>
          <Text variant="callout" tone={undoing ? 'muted' : 'accent'} style={styles.bold}>Undo</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A tool an agent asks to use: its sheet has the whole request and the answers. */
export function PermissionRow({ title, detail, at, fresh, machineName, ...row }: RowBase & { title: string; detail: string; at: number; fresh: boolean; machineName?: string }) {
  const { colors } = useTheme();
  return (
    <Row
      {...row}
      title={title}
      at={at}
      leading={<View style={styles.dotSlot}>{fresh ? <View style={[styles.dot, { backgroundColor: colors.accent }]} /> : null}</View>}
      spoken={[fresh ? 'New' : undefined, title, detail, machineName]}
      below={<View style={styles.chips}><Chip testID={`${row.testID}-open`} title="Review" spoken={`Review, ${title}`} opens onPress={row.onPress} /></View>}
    >
      <Text variant="subhead" tone="muted" numberOfLines={2}>{detail}</Text>
    </Row>
  );
}

/** An approval whose agent is reading the person's reply. */
export function WithAgentRow({ item, machineName, ...row }: RowBase & { item: NotifyItem; machineName?: string }) {
  const status = replyStateLine(item)?.text ?? 'An agent is reading your reply';
  return (
    <Row {...row} title={item.title} leading={<View style={styles.ring}><WorkingRing size={16} /></View>} spoken={[item.title, status, machineName]}>
      <Text testID={`${row.testID}-status`} variant="subhead" tone="muted" numberOfLines={2}>{status}</Text>
    </Row>
  );
}

/** One answered or closed today, with what was answered. */
export function DoneRow({ item, at, machineName, ...row }: RowBase & { item: NotifyItem; at: number; machineName?: string }) {
  const { colors } = useTheme();
  const detail = doneDetail(item);
  const answered = item.state !== 'expired';
  return (
    <Row
      {...row}
      title={item.title}
      at={at}
      leading={<View style={styles.ring}><Icon ios={answered ? 'checkmark' : 'xmark'} android={answered ? 'check' : 'close'} size={18} color={answered ? colors.success : colors.textMuted} /></View>}
      spoken={[answered ? 'Answered' : 'Closed', item.title, detail, machineName]}
    >
      {detail ? <Text variant="subhead" tone="muted" numberOfLines={2}>{detail}</Text> : null}
    </Row>
  );
}

function Row({ title, wholeTitle = false, at, leading, spoken, below, onArchive, onPress, now, last, testID, children }: RowBase & {
  title: string;
  wholeTitle?: boolean;
  at?: number;
  leading: ReactNode;
  spoken: (string | undefined)[];
  /** Controls of its own, under the part that opens the approval. */
  below?: ReactNode;
  onArchive?: { swipeId: string; archive: () => void };
  children?: ReactNode;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const { fontScale } = useWindowDimensions();
  const time = at === undefined ? undefined : rowTime(at, now);
  const swipe = onArchive ? { onArchive: onArchive.archive } : undefined;
  const accessibility = useSwipeRowAccessibility(swipe);
  const menu = useRowMenu(title, onPress, swipe);
  const content = (
    <View style={[styles.row, { backgroundColor: colors.card }, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }]}>
      <View accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>{leading}</View>
      <View style={styles.fill}>
        <Focusable onActivate={onPress}>
          <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={[...spoken, time].filter(Boolean).join(', ')}
            {...accessibility}
            {...menu}
            onPress={onPress}
            style={({ pressed }) => [styles.text, { opacity: pressedOpacity(pressed) }]}
          >
            <View style={styles.titleLine}>
              <Text variant="rowValue" numberOfLines={wholeTitle ? undefined : fontScale > 1.5 ? 3 : 1} style={[styles.fill, styles.bold]}>{title}</Text>
              {time ? <Text variant="rowDetail" tone="muted" maxScale={1.5} style={styles.time}>{time}</Text> : null}
            </View>
            {children}
          </Pressable>
        </Focusable>
        {below}
      </View>
    </View>
  );
  return onArchive ? <SwipeRow testIDPrefix="approval" id={onArchive.swipeId} onArchive={onArchive.archive}>{content}</SwipeRow> : content;
}

/** A button under a row: an answer it sends, or (`opens`) the way into the approval. */
function Chip({ title, spoken, go = false, opens = false, disabled = false, onPress, testID }: { title: string; spoken: string; go?: boolean; opens?: boolean; disabled?: boolean; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  const press = useGuardedPress(onPress);
  return (
    <Focusable enabled={!disabled} onActivate={onPress}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={spoken}
        accessibilityHint={opens ? 'Opens the approval' : 'Sends this answer'}
        accessibilityState={{ disabled }}
        disabled={disabled}
        // 34 drawn, 44 to touch.
        hitSlop={{ top: 5, bottom: 5 }}
        {...press}
        style={({ pressed }) => [styles.chip, go ? { backgroundColor: colors.accent, borderColor: colors.accent } : { borderColor: colors.border }, { opacity: disabled ? 0.5 : pressedOpacity(pressed) }]}
      >
        <Text variant="callout" tone={go ? 'onAccent' : 'secondary'} style={[styles.shrink, go && styles.bold]}>{title}</Text>
        {opens ? <Icon ios="chevron.right" android="chevron_right" size={12} color={go ? colors.onAccent : colors.textSecondary} /> : null}
      </Pressable>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  bold: { fontWeight: '600' },
  command: { fontFamily: monoFontFamily, marginTop: 3 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 11, paddingHorizontal: 14 },
  text: { paddingVertical: 12, gap: 1 },
  titleLine: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  time: { fontVariant: ['tabular-nums'] },
  dotSlot: { width: 8, height: 20, marginTop: 12, justifyContent: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  ring: { width: 18, height: 20, marginTop: 12, justifyContent: 'center' },
  hidden: { opacity: 0 },
  held: { ...StyleSheet.absoluteFill, marginTop: -3, flexDirection: 'row', alignItems: 'center', gap: 6, height: 34 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: -3, paddingBottom: 12 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', minHeight: 34, borderRadius: 17, borderWidth: 1, paddingHorizontal: 13, paddingVertical: 5 },
});
