import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

/**
 * New's one collapsed section for everything a form doesn't need to be started: the row says
 * what is chosen inside it ("Claude · default"), and a tap shows the fields. It opens collapsed
 * every time; the fields keep their values in the form, open or closed.
 */
export function AdvancedSection({ testID, summary, children }: { testID: string; summary: string; children: ReactNode }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.section}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`Advanced, ${summary}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.row, {
          borderRadius: theme.radius.md,
          borderColor: theme.colors.border,
          backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.surface,
        }]}
      >
        <Icon ios={open ? 'chevron.down' : 'chevron.right'} android={open ? 'expand_more' : 'chevron_right'} size={14} />
        <Text variant="callout" style={styles.bold}>Advanced</Text>
        <Text variant="subhead" tone="secondary" numberOfLines={1} style={styles.summary}>{summary}</Text>
      </Pressable>
      {open ? <View testID={`${testID}-fields`} style={styles.fields}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 16 },
  bold: { fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, borderWidth: 1 },
  summary: { flex: 1, textAlign: 'right' },
  fields: { gap: 20 },
});
