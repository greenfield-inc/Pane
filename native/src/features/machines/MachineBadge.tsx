import { StyleSheet, View } from 'react-native';

import { monoFontFamily, useTheme, withAlpha } from '@/theme';
import { Text } from '@/ui';

import type { Machine } from './machines';
import { MachineMark } from './MachineMark';

/**
 * The machine a screen belongs to, in its top bar: its mark and its name on its colour, cut short
 * only when the bar runs out of room. Screen readers get the name from the screen's own label.
 */
export function MachineBadge({ machine }: { machine: Pick<Machine, 'name' | 'os' | 'slot' | 'state'> }) {
  const theme = useTheme();
  const tint = theme.machine[machine.slot % theme.machine.length];
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.badge, { borderRadius: theme.radius.sm, backgroundColor: withAlpha(tint, 0.15) }]}
    >
      <MachineMark os={machine.os} slot={machine.slot} state={machine.state} size={12} />
      <Text variant="footnote" numberOfLines={1} maxScale={1.3} style={[styles.name, { color: tint }]}>
        {machine.name}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { flexShrink: 1, maxWidth: '50%', height: 24, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', gap: 4 },
  name: { flexShrink: 1, fontFamily: monoFontFamily, fontWeight: '600' },
});
