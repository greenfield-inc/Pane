import { Pressable, StyleSheet, View } from 'react-native';

import { troubleLine, waitingLine } from '@shared/approvalStatus';
import type { NotifyItem } from '@shared/types/notify';

import { useClock } from '@/features/home/HomeNotes';
import { rowTime } from '@/features/home/homeSessions';
import { useTheme, withAlpha } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

/**
 * Over a Session's message box, one line about its approvals whose agent can't answer, else about those
 * waiting on one: "Waiting on Greenfield · Q-20 · 4m", with Open. Its clock is still, so it never looks
 * like the chat's own Working.
 */
export function SessionWaitingLine({ approvals, onOpen }: { approvals: readonly NotifyItem[]; onOpen: (itemId: string) => void }) {
  const { colors } = useTheme();
  const now = useClock();
  const trouble = troubleLine(approvals);
  const line = trouble ?? waitingLine(approvals, now);
  if (!line) return null;
  const { id, text, since, more, tone } = line;
  const color = tone === 'warning' ? colors.warning : colors.textSecondary;
  const names = text.indexOf(' · ');
  const rest = [text.slice(names), since === undefined ? '' : ` · ${rowTime(since, now)}`, more ? ` · ${more} more` : ''].join('');
  return (
    <Pressable testID="session-waiting-line" accessibilityRole="button" accessibilityLabel={text.slice(0, names) + rest} accessibilityHint="Opens the approval" accessibilityLiveRegion="polite" onPress={() => onOpen(id)}
      style={({ pressed }) => [styles.line, { backgroundColor: colors.background, opacity: pressedOpacity(pressed) }]}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: tone === 'warning' ? withAlpha(colors.warning, 0.14) : colors.skeleton }]} />
      <Icon ios={trouble ? 'exclamationmark.circle' : 'clock'} android={trouble ? 'error' : 'schedule'} size={16} color={color} />
      <Text variant="footnote" numberOfLines={1} style={[styles.words, { color }]}><Text variant="footnote" style={[styles.bold, { color }]}>{text.slice(0, names)}</Text>{rest}</Text>
      <Text variant="footnote" tone="accent" style={styles.bold}>Open</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 40, paddingHorizontal: 14, borderRadius: 14, overflow: 'hidden' },
  words: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '600' },
});
