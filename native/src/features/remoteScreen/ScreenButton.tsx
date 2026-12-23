import { Pressable, StyleSheet } from 'react-native';

import { useAffordances } from '@/features/hosts/hostSettings';
import { useTheme, withAlpha } from '@/theme';
import { Icon, pressedOpacity } from '@/ui';

import { pressScreenButton, useRemoteScreen } from './screenStore';

/**
 * Beside the computer's name: one tap and its screen fills the phone; lit while it is open or minimized.
 * Only for a computer that offers its screen (Settings › Advanced on the Mac), so older Pane shows none.
 */
export function ScreenButton({ name }: { name: string }) {
  const { colors } = useTheme();
  const open = useRemoteScreen(state => state.open);
  const offered = useAffordances().data?.remoteScreen === true;
  if (!offered) return null;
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
