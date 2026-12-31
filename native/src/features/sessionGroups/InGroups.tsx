import { Pressable, StyleSheet } from 'react-native';

import { useSidebarSections } from '@/features/panes/sidebarSections';
import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

/** "In groups" under Home's No group list, with how many it holds. It starts folded; the choice is remembered on this device. */
export function InGroupsHeader({ count, open }: { count: number; open: boolean }) {
  const { colors } = useTheme();
  return (
    <Pressable testID="in-groups-toggle" accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`In groups, ${count}`} onPress={() => useSidebarSections.getState().toggle('inGroups')} style={styles.header}>
      <Icon ios={open ? 'chevron.down' : 'chevron.right'} android={open ? 'expand_more' : 'chevron_right'} size={12} color={colors.textMuted} />
      <Text variant="footnote" tone="muted" style={styles.label}>{`IN GROUPS ${count}`}</Text>
    </Pressable>
  );
}

/** In place of the list under No group when every Session has a group. */
export function AllInGroupsNote() {
  return <Text testID="all-in-groups" variant="subhead" tone="muted" style={styles.note}>Every Session is in a group. A new one starts here until you move it.</Text>;
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12, paddingHorizontal: 16, paddingVertical: 8, minHeight: 44 },
  label: { letterSpacing: 0.6 },
  note: { paddingHorizontal: 18, paddingVertical: 12 },
});
