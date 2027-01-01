import { Pressable, StyleSheet, View } from 'react-native';

import { formatBytes } from '@shared/utils/formatBytes';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

/** A file attached to a message, beside the image thumbnails in a chat's or New Session's box. */
export function FileChip({ name, size, disabled = false, onRemove, testID }: { name: string; size: number; disabled?: boolean; onRemove: () => void; testID: string }) {
  const { chat } = useTheme();
  return (
    <View style={styles.space}>
      <View testID={testID} accessible accessibilityLabel={`Attached file ${name}, ${formatBytes(size)}`} style={[styles.chip, { backgroundColor: chat.muted }]}>
        <Icon ios="doc" android="description" size={20} color={chat.mutedForeground} />
        <View style={styles.words}>
          <Text variant="footnote" maxScale={1.3} numberOfLines={1} ellipsizeMode="middle" style={{ color: chat.foreground }}>{name}</Text>
          <Text variant="footnote" maxScale={1.3} numberOfLines={1} style={{ color: chat.mutedForeground }}>{formatBytes(size)}</Text>
        </View>
      </View>
      <Pressable testID={`${testID}-remove`} accessibilityRole="button" accessibilityLabel={`Remove ${name}`} disabled={disabled} onPress={onRemove} style={styles.remove}>
        <View style={[styles.badge, { backgroundColor: chat.primary }]}><Icon ios="xmark" android="close" size={10} color={chat.onPrimary} /></View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  // The thumbnails' measures (ChatTabComposer, NewComposer), so both sit on one line.
  space: { width: 188, height: 64 },
  chip: { width: 180, height: 56, borderRadius: 8, marginTop: 8, paddingLeft: 10, paddingRight: 16, flexDirection: 'row', alignItems: 'center', gap: 8 },
  words: { flex: 1, minWidth: 0 },
  remove: { position: 'absolute', top: -4, right: -6, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  badge: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
