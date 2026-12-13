import { Pressable, StyleSheet, View } from 'react-native';

import type { NotifyItem } from '@shared/types/notify';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { ApprovalActions } from './ApprovalActions';
import { approvalFrom, sentAnswers } from './approvalRules';
import { receiptLines } from './approvals';

/** An approval that is dealt with: where the answer went, each question with its answer, and Undo while the computer holds it, unless the toast that says it went has it (no `onUndo`). */
export function SentPart({ item, undoing, onUndo }: { item: NotifyItem; undoing: boolean; onUndo?: () => void }) {
  const { colors } = useTheme();
  const held = onUndo !== undefined && item.state === 'sent';
  const answers = item.state === 'expired' ? [] : sentAnswers(item);
  const receipts = receiptLines(item);
  const answered = item.state !== 'expired';
  const byYou = !item.answeredBy || item.answeredBy.by === 'you';
  const title = !answered ? (item.closed ? 'Closed' : 'No longer waiting') : byYou && !item.undelivered ? `Sent to ${approvalFrom(item)}` : 'Answered';
  return (
    <View style={styles.part}>
      <View testID="notify-sent" accessibilityLiveRegion="polite" style={[styles.card, { borderColor: colors.cardBorder, backgroundColor: colors.card }]}>
        <View style={styles.head}>
          <Icon ios={answered ? 'checkmark' : 'xmark'} android={answered ? 'check' : 'close'} size={17} color={answered ? colors.success : colors.textMuted} />
          <Text variant="sectionLabel" accessibilityRole="header" style={[styles.fill, { color: answered ? colors.success : colors.textSecondary }]}>{title}</Text>
          {held ? (
            <Pressable testID="notify-undo" accessibilityRole="button" accessibilityLabel="Undo" accessibilityState={{ disabled: undoing, busy: undoing }} disabled={undoing} hitSlop={14} onPress={onUndo}>
              <Text variant="callout" tone={undoing ? 'muted' : 'accent'} style={styles.bold}>Undo</Text>
            </Pressable>
          ) : null}
        </View>
        {answers.map(({ question, answer }, index) => (
          <View key={`${index}:${question}`} accessible accessibilityLabel={`${question}, ${answer}`} style={[styles.answer, { borderTopColor: colors.border }]}>
            <Text variant="subhead" tone="muted">{question}</Text>
            <Text variant="rowValue" style={styles.bold} selectable>{answer}</Text>
          </View>
        ))}
        {item.closed?.reason ? <View style={[styles.answer, { borderTopColor: colors.border }]}><Text testID="notify-closed" variant="rowValue" selectable>{item.closed.reason}</Text></View> : null}
      </View>
      {receipts.map(line => <Text key={line} testID="approval-receipt" variant="rowDetail" tone="secondary" selectable>{line}</Text>)}
      <ApprovalActions item={item} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '600' },
  part: { paddingHorizontal: 16, paddingTop: 18, gap: 10 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth * 2, overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 12 },
  answer: { gap: 2, paddingHorizontal: 14, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
