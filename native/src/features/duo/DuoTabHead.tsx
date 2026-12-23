import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

type Glyph = { ios: Parameters<typeof Icon>[0]['ios']; android: Parameters<typeof Icon>[0]['android'] };

/**
 * The head of a tab open on the right of the one on the left, in the Duo panel's look (`DuoPanel`): X closes the right
 * side, then the tab's name, and a pill with Swap sides and Full screen (or Back to the split view).
 * `inset` leaves room at the left for the sidebar button, when the right side fills the window;
 * `top` is the window's top inset, which the bar beside it keeps clear of too.
 */
export function DuoTabHead({ title, icon, expanded, inset, top, onClose, onSwap, onToggleFull }: {
  title: string;
  icon: Glyph;
  expanded: boolean;
  inset: number;
  top: number;
  onClose: () => void;
  onSwap: () => void;
  onToggleFull: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View testID="duo-tab-head" style={[styles.head, { paddingLeft: 12 + inset, marginTop: 8 + top }]}>
      <Pressable testID="duo-tab-close" accessibilityRole="button" accessibilityLabel="Close the right side" onPress={onClose} hitSlop={4}
        style={({ pressed }) => [styles.x, { backgroundColor: colors.card, borderColor: colors.border, shadowColor: colors.shadow, opacity: pressedOpacity(pressed) }]}>
        <Icon ios="xmark" android="close" size={17} color={colors.text} />
      </Pressable>
      <Icon {...icon} size={16} color={colors.textSecondary} />
      <Text testID="duo-tab-title" variant="headline" numberOfLines={1} accessibilityRole="header" style={styles.title}>{title}</Text>
      <View style={[styles.pill, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <PillButton testID="duo-tab-swap" label="Swap sides" ios="arrow.left.arrow.right" android="swap_horiz" onPress={onSwap} />
        {expanded
          ? <PillButton testID="duo-tab-full" label="Back to the split view" ios="arrow.down.right.and.arrow.up.left" android="close_fullscreen" onPress={onToggleFull} />
          : <PillButton testID="duo-tab-full" label="Full screen" ios="arrow.up.left.and.arrow.down.right" android="open_in_full" onPress={onToggleFull} />}
      </View>
    </View>
  );
}


/** One of the pill's buttons, in the Duo panel's head and the right side's. */
export function PillButton({ testID, label, ios, android, onPress }: { testID: string; label: string; ios: Glyph['ios']; android: Glyph['android']; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.pillButton, { opacity: pressedOpacity(pressed) }]}>
      <Icon ios={ios} android={android} size={18} color={colors.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  head: { height: 44, marginTop: 8, marginBottom: 6, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12 },
  title: { flex: 1, minWidth: 0 },
  x: { width: 40, height: 40, borderRadius: 20, marginRight: 4, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth * 2, shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } },
  pill: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 2, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth * 2 },
  pillButton: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
});
