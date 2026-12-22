import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { approvalRounds, type VersionChange } from '@shared/approvalConversation';
import { sentenceStart } from '@shared/approvalStatus';
import type { NotifyItem } from '@shared/types/notify';

import { rowTime } from '@/features/home/homeSessions';
import { useTheme, withAlpha } from '@/theme';
import { Text } from '@/ui';

/**
 * Under an approval's options: the person's last words about it, what the asker answered and what the
 * new version changed. Nothing for one never updated. Its Activity has the earlier updates.
 */
export function ApprovalConversation({ item }: { item: NotifyItem }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [now] = useState(Date.now);
  const round = approvalRounds(item).at(-1);
  if (!round) return null;
  return (
    <View testID="approval-conversation" style={styles.rounds}>
      {round.said ? <View style={[styles.you, { backgroundColor: colors.bubble }]}><Text testID="approval-said" variant="body" accessibilityLabel={`You wrote, ${round.said}`} selectable>{round.said}</Text></View> : null}
      <View style={styles.answer}>
        <Text variant="rowValue" style={styles.bold}>{sentenceStart(round.by)}<Text variant="rowDetail" tone="muted">{`  ${rowTime(round.at, now)}`}</Text></Text>
        {round.putAs ? <Text testID="approval-put-as" variant="subhead" tone="secondary" selectable>{`On your question, as the agent put it: ${round.putAs}`}</Text> : null}
        {round.lines.filter(line => line.trim()).map((line, index) => <Text key={index} testID="approval-answered" variant="body" selectable>{line}</Text>)}
      </View>
      {round.summary ? (
        <Text testID="approval-see-changes" variant="subhead" tone="muted" accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
          {`${round.summary} · `}<Text variant="subhead" tone="accent">{`${open ? 'Hide' : 'See'} what changed`}</Text>
        </Text>
      ) : null}
      {open ? <View testID="approval-diff" style={styles.changes}>{round.changes.map((change, index) => <Change key={index} change={change} />)}</View> : null}
    </View>
  );
}

function Change({ change: { kind, label, was, words } }: { change: VersionChange }) {
  const { colors } = useTheme();
  return (
    <View accessible style={styles.change}>
      <Text variant="subhead" tone="muted" style={styles.kind}>{kind}</Text>
      <Text variant="subhead" tone="secondary" style={styles.fill}>
        {was !== undefined ? <><Text variant="subhead" tone="muted" style={styles.gone}>{was}</Text>{kind === 'Renamed' ? ' to ' : ' with '}</> : null}
        <Text variant="subhead" style={styles.bold}>{label}</Text>
        {words ? <>{` ${words.before}`}<Text variant="subhead" style={{ color: colors.success, backgroundColor: withAlpha(colors.success, 0.12) }}>{words.added.trim()}</Text>{` ${words.after}`}</> : null}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '600' },
  rounds: { gap: 12 },
  you: { alignSelf: 'flex-end', maxWidth: '84%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9 },
  answer: { gap: 3 },
  changes: { gap: 8 },
  change: { flexDirection: 'row', gap: 12 },
  kind: { width: 104 },
  gone: { textDecorationLine: 'line-through' },
});
