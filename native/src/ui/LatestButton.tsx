import * as Haptics from 'expo-haptics';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';

import { pressedOpacity } from './feedback';
import { Icon } from './Icon';
import { Text } from './Text';

export interface LatestButtonProps {
  onPress: () => void;
  testID: string;
  accessibilityLabel: string;
}

/**
 * "Latest", floating over the bottom of a terminal, a log or a chat that is scrolled up: a tap
 * jumps to the newest line. Draw it only while there is somewhere to jump to.
 */
export function LatestButton({ onPress, testID, accessibilityLabel }: LatestButtonProps) {
  const { colors, radius } = useTheme();
  return (
    // The wrapper clips Android's ripple to the rounded corners; a Pressable's own radius doesn't.
    <View style={[styles.frame, { borderRadius: radius.md }]}>
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      android_ripple={{ color: colors.surfacePressed }}
      style={({ pressed }) => [styles.button, { borderRadius: radius.md, backgroundColor: colors.surface, borderColor: colors.border, opacity: pressedOpacity(pressed) }]}
    >
      <Icon ios="arrow.down" android="arrow_downward" size={14} color={colors.textSecondary} />
      <Text variant="callout" tone="secondary">Latest</Text>
    </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { position: 'absolute', bottom: 12, alignSelf: 'center', overflow: 'hidden' },
  button: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 36, borderWidth: 1 },
});
