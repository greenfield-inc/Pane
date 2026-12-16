import { StyleSheet, View } from 'react-native';

import type { NotifyItem } from '@shared/types/notify';

import { rowTime } from '@/features/home/homeSessions';
import { ReplyStatusLines } from '@/features/notify/QuestionForm';
import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { ApprovalActions, ConnectedRow } from './ApprovalActions';
import { activityLines, type ActivityLine } from './approvalRules';
import { connectedLink, receiptLines } from './approvals';

const ICONS = {
  asked: { ios: 'bubble.left', android: 'chat_bubble' },
  updated: { ios: 'arrow.triangle.2.circlepath', android: 'sync' },
  done: { ios: 'checkmark', android: 'check' },
  closed: { ios: 'xmark', android: 'close' },
} as const;

/**
 * What happened to an approval, oldest first, with the person's own words as bubbles; then how their
 * last reply was taken, what it belongs to, its receipts, and Close, Override or Reopen.
 */
export function ActivityPart({ item, now, machine, fixing, onFix }: { item: NotifyItem; now: number; machine: string; fixing: boolean; onFix: (as: 'answer' | 'question') => void }) {
  return (
    <View testID="approval-activity" style={styles.lines}>
      {activityLines(item).map(line => <Line key={line.key} line={line} now={now} />)}
      <ReplyStatusLines item={item} fixing={fixing} onFix={onFix} />
      {receiptLines(item).map(line => <Text key={line} testID="approval-receipt" variant="rowDetail" tone="secondary" selectable>{line}</Text>)}
      <ConnectedRow link={connectedLink(item, machine)} />
      <ApprovalActions item={item} />
    </View>
  );
}

function Line({ line, now }: { line: ActivityLine; now: number }) {
  const { colors } = useTheme();
  const time = rowTime(line.at, now);
  if (line.kind === 'you') {
    return (
      <View accessible accessibilityLabel={`You wrote, ${line.text}, ${time}`} style={[styles.you, { backgroundColor: colors.skeleton }]}>
        <Text variant="body" selectable>{line.text}</Text>
      </View>
    );
  }
  return (
    <View accessible accessibilityLabel={[`${line.who} ${line.verb.toLowerCase()}`, line.text, time].filter(Boolean).join(', ')} style={styles.line}>
      <View style={[styles.icon, { backgroundColor: colors.skeleton }]}><Icon {...ICONS[line.icon]} size={15} /></View>
      <View style={styles.fill}>
        <View style={styles.top}>
          <Text variant="rowValue" numberOfLines={1} style={[styles.fill, styles.bold]}>{line.who}</Text>
          <Text variant="rowDetail" tone="muted">{time}</Text>
        </View>
        <Text variant="rowValue" selectable>
          <Text variant="rowValue" tone="muted">{`${line.verb}. `}</Text>
          {line.text}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '600' },
  lines: { paddingHorizontal: 18, paddingTop: 14, gap: 13 },
  line: { flexDirection: 'row', gap: 12 },
  icon: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  top: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  you: { alignSelf: 'flex-end', maxWidth: '84%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9 },
});
