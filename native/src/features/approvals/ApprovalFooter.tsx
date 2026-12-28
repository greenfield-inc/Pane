import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { noAnswerYet, waitingSince } from '@shared/approvalStatus';
import { agentTrouble, troubleWords, wordsReader } from '@shared/approvalTalk';
import type { NotifyItem } from '@shared/types/notify';

import { Focusable } from '@/features/controller/Focusable';
import { rowTime } from '@/features/home/homeSessions';
import { WorkingRing } from '@/features/home/SessionRows';
import { RowTouch } from '@/features/panes/RowTouch';
import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { isWithAgent } from './approvals';
import type { ApprovalWalk } from './approvalWalk';
import { useFooterBar } from './ReplyVoice';
import { useGuardedPress } from './tapGuard';

/** The bar under an approval that holds its one main button. `line` sits over the buttons, or left of them where the bar is wide (`beside`). */
export function ApprovalFooter({ line, beside = false, children }: FooterLineSlot & { children: ReactNode }) {
  const { colors } = useTheme();
  useFooterBar();
  return (
    <RowTouch style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.background }]}>
      {beside ? null : line}
      <View style={styles.buttons}>
        {beside ? <View style={styles.beside}>{line}</View> : null}
        {children}
      </View>
    </RowTouch>
  );
}

export interface FooterLineSlot {
  line?: ReactNode;
  beside?: boolean;
}

/** Who has the approval and for how long, or why its agent can't answer, and that it can still be answered. Nothing on one that simply waits on the person. */
export function HeldLine({ item, now }: { item: NotifyItem; now: number }) {
  const { colors } = useTheme();
  const trouble = agentTrouble(item) !== undefined;
  if (!trouble && !isWithAgent(item)) return null;
  const late = noAnswerYet(item, now);
  const color = trouble || late ? colors.warning : colors.textSecondary;
  const who = trouble ? troubleWords(item) : `${late ? 'No answer yet from' : 'Waiting on'} ${wordsReader(item)}`;
  const age = trouble ? '' : ` · ${rowTime(waitingSince(item), now)}`;
  return (
    <View testID="approval-held-by" accessible accessibilityLiveRegion="polite" style={styles.held}>
      <View style={styles.heldIcon}>
        {trouble ? <Icon ios="exclamationmark.circle" android="error" size={15} color={color} /> : late ? <Icon ios="clock" android="schedule" size={15} color={color} /> : <WorkingRing size={13} />}
      </View>
      <Text variant="footnote" tone="muted" maxScale={1.6} style={styles.shrink}>
        <Text variant="footnote" maxScale={1.6} style={[styles.bold, { color }]}>{who}</Text>{`${age} · you can still ${item.ui === 'ask' ? 'answer' : 'pick'}`}
      </Text>
    </View>
  );
}

/**
 * The main button: filled once it can act, quiet while there is still something to do. It always
 * takes the bar's right half, in thumb reach, so every state sits in the same box.
 */
export function FooterButton({ title, detail, under, label, quiet = false, disabled = false, busy = false, onPress, testID }: {
  title: string;
  /** What a screen reader says, when the title alone is too short to. */
  label?: string;
  /** Beside the title, lighter. */
  detail?: string;
  /** A line under the button, which keeps its place while it is empty. */
  under?: string;
  quiet?: boolean;
  disabled?: boolean;
  busy?: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { colors } = useTheme();
  const inactive = disabled || busy;
  const press = useGuardedPress(onPress);
  const tone = quiet ? 'muted' : 'onAccent';
  return (
    <View style={styles.half}>
      <Focusable enabled={!inactive} onActivate={onPress}>
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label ?? [title, detail, under].filter(Boolean).join(', ')} accessibilityState={{ disabled: inactive, busy }} disabled={inactive} {...press}
          style={({ pressed }) => [styles.button, { backgroundColor: quiet ? colors.skeleton : colors.accent, opacity: pressedOpacity(pressed) }]}>
          {/* The label keeps its place while the answer is on its way. */}
          <View style={[styles.label, busy && styles.hidden]}>
            {/* In a narrow half or at a large text size the title wraps rather than lose its words, and the detail moves to a line of its own. */}
            <Text variant="headline" tone={tone} maxScale={1.6} numberOfLines={2} style={styles.title}>{title}</Text>
            {detail ? <Text variant="body" tone={tone} numberOfLines={1} style={styles.detail}>{`· ${detail}`}</Text> : null}
          </View>
          {busy ? <ActivityIndicator style={StyleSheet.absoluteFill} color={quiet ? colors.textMuted : colors.onAccent} /> : null}
        </Pressable>
      </Focusable>
      {under === undefined ? null : <Text testID={`${testID}-line`} variant="footnote" tone="muted" maxScale={1.6} numberOfLines={2} style={styles.under}>{under || ' '}</Text>}
    </View>
  );
}

export function PreviousQuestion({ disabled, onPress }: { disabled: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Focusable enabled={!disabled} onActivate={onPress}>
      <Pressable testID="question-previous" accessibilityRole="button" accessibilityLabel="Previous question" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
        style={({ pressed }) => [styles.square, { backgroundColor: colors.skeleton, opacity: disabled ? 0.4 : pressedOpacity(pressed) }]}>
        <Icon ios="chevron.left" android="chevron_left" size={20} color={colors.text} />
      </Pressable>
    </Focusable>
  );
}

/** Under an approval that is dealt with, or that its agent has: on to the next one, or out when none is left. */
export function OnwardFooter({ walk, onStep, onLeave, leaveTitle, close, line, beside }: FooterLineSlot & { walk: ApprovalWalk; onStep: (stop: NonNullable<ApprovalWalk['next']>) => void; onLeave: () => void; leaveTitle: string; close?: ReactNode }) {
  const { onward } = walk;
  return (
    <ApprovalFooter line={line} beside={beside}>
      {onward
        ? <FooterButton testID="approval-next-approval" title="Next approval" detail={`${onward.left} left`} onPress={() => onStep(onward.stop)} />
        : <FooterButton testID="approval-done" title={leaveTitle} label={line ? leaveTitle : `All done. ${leaveTitle}`} onPress={onLeave} />}
      {close}
    </ApprovalFooter>
  );
}

const styles = StyleSheet.create({
  half: { width: '50%', marginLeft: 'auto' },
  footer: { gap: 8, paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth },
  buttons: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  beside: { flex: 1, minWidth: 0, minHeight: 50, justifyContent: 'center' },
  held: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heldIcon: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
  shrink: { flexShrink: 1 },
  bold: { fontWeight: '600' },
  button: { minHeight: 50, borderRadius: 25, paddingHorizontal: 16, paddingVertical: 8, alignItems: 'center', justifyContent: 'center' },
  label: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'center', columnGap: 6 },
  title: { flexShrink: 1, textAlign: 'center' },
  detail: { opacity: 0.8, flexShrink: 1 },
  under: { textAlign: 'center', marginTop: 5 },
  hidden: { opacity: 0 },
  square: { width: 50, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center' },
});
