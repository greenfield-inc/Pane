import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { formatSize } from '../files/files';

/** A file attached to a message being written, beside the image thumbnails: its name, its size and an X. */
export function FileChip({ name, size, disabled = false, onRemove }: { name: string; size?: number; disabled?: boolean; onRemove: () => void }) {
  const { chat } = useTheme();
  return (
    <View testID="file-chip" style={styles.frame}>
      <View accessible accessibilityLabel={`Attached file ${name}`} style={[styles.chip, { backgroundColor: chat.muted }]}>
        <Icon ios="doc" android="description" size={20} color={chat.mutedForeground} />
        <View style={styles.words}>
          <Text variant="footnote" maxScale={1.3} numberOfLines={1} ellipsizeMode="middle" style={{ color: chat.foreground }}>{name}</Text>
          {size === undefined ? null : <Text variant="footnote" maxScale={1.3} numberOfLines={1} style={{ color: chat.mutedForeground }}>{formatSize(size)}</Text>}
        </View>
      </View>
      <Pressable testID="file-chip-remove" accessibilityRole="button" accessibilityLabel={`Remove ${name}`} disabled={disabled} onPress={onRemove} style={styles.remove}>
        <View style={[styles.badge, { backgroundColor: chat.primary }]}><Icon ios="xmark" android="close" size={10} color={chat.onPrimary} /></View>
      </Pressable>
    </View>
  );
}

// The thumbnails' height and X (ChatTabComposer, NewComposer), so a row of both lines up.
const styles = StyleSheet.create({
  frame: { height: 64, paddingRight: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 56, maxWidth: 200, marginTop: 8, paddingLeft: 10, paddingRight: 22, borderRadius: 8 },
  words: { flexShrink: 1 },
  remove: { position: 'absolute', top: -4, right: -6, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  badge: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
