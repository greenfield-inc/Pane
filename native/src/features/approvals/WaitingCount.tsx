import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Text } from '@/ui';

import { NewBadge } from './NewBadge';

/**
 * A Session row's amber count of what waits on you in it (`sessionWaiting`): its approvals (D-38), questions its Panes asked outside any Session, and its Panes waiting in their terminal. The box keeps its size
 * at zero, when nothing shows, so the row doesn't reflow as approvals come and go. `fresh` puts "+N"
 * before it for those the phone hasn't shown you yet. With `onPress` the count is a button of its
 * own inside the row (the desktop's count is one too): it opens the Session on its newest approval.
 */
export function WaitingCount({ count, fresh = 0, testID, onPress }: { count: number; fresh?: number; testID?: string; onPress?: () => void }) {
  const theme = useTheme();
  const number = count > 0 ? (
    <Text variant="caption" numberOfLines={1} style={[styles.count, { color: theme.colors.warning }]}>
      {count > 99 ? '99+' : String(count)}
    </Text>
  ) : null;
  const amber = count > 0 && onPress ? (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${count} waiting`}
      accessibilityHint="Opens the Session on its newest approval"
      // The number is small: the touch reaches the row's edge and a little past the box on the other sides.
      hitSlop={{ top: 14, bottom: 14, left: 10, right: 12 }}
      onPress={onPress}
      style={({ pressed }) => [styles.box, { opacity: pressed ? 0.6 : 1 }]}
    >
      {number}
    </Pressable>
  ) : (
    <View
      testID={testID}
      style={styles.box}
      accessible={count > 0}
      accessibilityLabel={count > 0 ? `${count} waiting` : undefined}
    >
      {number}
    </View>
  );
  if (fresh === 0) return amber;
  return (
    <View style={styles.withNew}>
      <NewBadge count={fresh} testID={testID ? `${testID}-new` : undefined} />
      {amber}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { width: 28, height: 18, alignItems: 'flex-end', justifyContent: 'center' },
  withNew: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  count: { fontWeight: '700', fontVariant: ['tabular-nums'] },
});
