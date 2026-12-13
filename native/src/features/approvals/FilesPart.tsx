import { Pressable, StyleSheet, View } from 'react-native';

import type { NotifyItem, NotifyLink } from '@shared/types/notify';

import { Focusable } from '@/features/controller/Focusable';
import { Empty } from '@/features/home/HomeNotes';
import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { linkKind } from './approvalLinks';
import { linkIcon } from './approvals';

/** The files, pages, tabs and other approvals the asker attached. */
export function FilesPart({ item, onOpen }: { item: NotifyItem; onOpen: (link: NotifyLink) => void }) {
  const { colors } = useTheme();
  const links = item.links ?? [];
  if (links.length === 0) return <Empty testID="approval-files-empty" icon={{ ios: 'doc.text', android: 'description' }} title="No files" message="Nothing is attached to this approval." />;
  return (
    <View testID="approval-files" style={[styles.card, { borderColor: colors.cardBorder, backgroundColor: colors.card }]}>
      {links.map((link, index) => (
        <Focusable key={`${index}:${link.label}`} onActivate={() => onOpen(link)}>
          <Pressable
            testID={`approval-link-${index}`}
            accessibilityRole="link"
            accessibilityLabel={`Open ${link.label}, ${linkKind(link)}`}
            onPress={() => onOpen(link)}
            style={({ pressed }) => [styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }, { opacity: pressedOpacity(pressed) }]}
          >
            <View style={[styles.icon, { backgroundColor: colors.skeleton }]}><Icon {...linkIcon(link)} size={18} color={colors.textSecondary} /></View>
            <View style={styles.fill}>
              <Text variant="rowValue" numberOfLines={2} style={styles.name}>{link.label}</Text>
              <Text variant="rowDetail" tone="muted" numberOfLines={1}>{linkKind(link)}</Text>
            </View>
            <Icon ios="chevron.right" android="chevron_right" size={13} />
          </Pressable>
        </Focusable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  card: { marginHorizontal: 16, marginTop: 14, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth * 2, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingHorizontal: 14, paddingVertical: 10 },
  icon: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  name: { fontWeight: '500' },
});
