import * as Haptics from 'expo-haptics';
import { Pressable, StyleSheet } from 'react-native';

import { useTheme } from '@/theme';

import { pressedOpacity } from './feedback';
import { useGlass } from './glass';
import { Icon } from './Icon';

export interface LatestButtonProps {
  onPress: () => void;
  testID: string;
  accessibilityLabel: string;
}

/**
 * A small round down arrow on glass, floating over the bottom of a terminal, a log or a chat that is
 * scrolled up: a tap jumps to the newest line. Draw it only while there is somewhere to jump to.
 */
export function LatestButton({ onPress, testID, accessibilityLabel }: LatestButtonProps) {
  const { colors } = useTheme();
  const glass = useGlass();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      android_ripple={{ color: colors.surfacePressed, borderless: true, radius: SIZE / 2 }}
      hitSlop={(44 - SIZE) / 2}
      style={({ pressed }) => [styles.button, glass.style, { opacity: pressedOpacity(pressed) }]}
    >
      <Icon ios="arrow.down" android="arrow_downward" size={16} color={colors.textSecondary} />
    </Pressable>
  );
}

const SIZE = 36;

const styles = StyleSheet.create({
  button: { position: 'absolute', bottom: 12, alignSelf: 'center', width: SIZE, height: SIZE, borderRadius: SIZE / 2, alignItems: 'center', justifyContent: 'center' },
});
