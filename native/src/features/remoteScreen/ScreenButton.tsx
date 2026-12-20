import { Pressable, StyleSheet } from 'react-native';

import { useTheme, withAlpha } from '@/theme';
import { Icon, pressedOpacity } from '@/ui';

import { pressScreenButton, useRemoteScreen } from './screenStore';

/** Beside the computer's name: one tap and its screen fills the phone; lit while it is open or minimized. */
export function ScreenButton({ name }: { name: string }) {
  const { colors } = useTheme();
  const open = useRemoteScreen(state => state.open);
  return (
    <Pressable testID="duo-screen" accessibilityRole="button" accessibilityLabel={open ? `Back to ${name}’s screen` : `Show ${name}’s screen`}
      onPress={pressScreenButton}
      style={({ pressed }) => [styles.button, { backgroundColor: open ? withAlpha(colors.accent, 0.15) : 'transparent', opacity: pressedOpacity(pressed) }]}>
      <Icon ios="desktopcomputer" android="computer" size={19} color={open ? colors.accent : colors.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
});
