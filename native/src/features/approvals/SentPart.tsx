import { StyleSheet, View } from 'react-native';

import { splitAttached } from '@shared/attachedFiles';
import type { NotifyItem } from '@shared/types/notify';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { ApprovalActions } from './ApprovalActions';
import { approvalFrom, sentAnswers } from './approvalRules';
import { receiptLines } from './approvals';
import { CommentFiles } from './CommentFiles';

/** An approval that is dealt with: where the answer went and each question with its answer. Undo is on the toast (D-653). */
export function SentPart({ item }: { item: NotifyItem }) {
  const { colors } = useTheme();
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
        </View>
        {answers.map(({ question, answer }, index) => {
          const { words, files } = splitAttached(answer);
          return (
            <View key={`${index}:${question}`} style={[styles.answer, { borderTopColor: colors.border }]}>
              <View accessible accessibilityLabel={[question, words].filter(Boolean).join(', ')} style={styles.said}>
                <Text variant="subhead" tone="muted">{question}</Text>
                {words ? <Text variant="rowValue" style={styles.bold} selectable>{words}</Text> : null}
              </View>
              <CommentFiles approval={item.id} files={files} />
            </View>
          );
        })}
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
  said: { gap: 2 },
  answer: { paddingHorizontal: 14, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
