import { StyleSheet, View } from 'react-native';

import { splitAttached } from '@shared/attachedFiles';
import type { NotifyItem } from '@shared/types/notify';

import { rowTime } from '@/features/home/homeSessions';
import { ReplyStatusLines } from '@/features/notify/QuestionForm';
import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { ApprovalActions, ConnectedRow } from './ApprovalActions';
import { CommentFiles } from './CommentFiles';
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
export function ActivityPart({ item, now, machine }: { item: NotifyItem; now: number; machine: string }) {
  return (
    <View testID="approval-activity" style={styles.lines}>
      {activityLines(item).map(line => <Line key={line.key} approval={item.id} line={line} now={now} />)}
      <ReplyStatusLines item={item} />
      {receiptLines(item).map(line => <Text key={line} testID="approval-receipt" variant="rowDetail" tone="secondary" selectable>{line}</Text>)}
      <ConnectedRow link={connectedLink(item, machine)} />
      <ApprovalActions item={item} />
    </View>
  );
}

function Line({ approval, line, now }: { approval: string; line: ActivityLine; now: number }) {
  const { colors } = useTheme();
  const time = rowTime(line.at, now);
  if (line.kind === 'you') {
    const { words, files } = splitAttached(line.text);
    return (
      <>
        {words ? (
          <View accessible accessibilityLabel={`You wrote, ${words}, ${time}`} style={[styles.you, { backgroundColor: colors.bubble }]}>
            <Text variant="body" selectable>{words}</Text>
          </View>
        ) : null}
        {files.length > 0 ? <View style={styles.sentFiles}><CommentFiles approval={approval} files={files} /></View> : null}
      </>
    );
  }
  const event = (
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
  // Beside the line, not inside it: a chip has a tap of its own.
  return line.files?.length ? <View>{event}<View style={styles.answerFiles}><CommentFiles approval={approval} files={line.files} /></View></View> : event;
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '600' },
  lines: { paddingHorizontal: 18, paddingTop: 14, gap: 13 },
  line: { flexDirection: 'row', gap: 12 },
  // Under the line's text: past the icon and the gap.
  answerFiles: { paddingLeft: 40 },
  icon: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  top: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  you: { alignSelf: 'flex-end', maxWidth: '84%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9 },
  sentFiles: { alignSelf: 'flex-end', maxWidth: '84%' },
});
