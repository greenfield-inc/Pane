import * as Haptics from 'expo-haptics';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Focusable } from '@/features/controller/Focusable';
import { useTheme, withAlpha } from '@/theme';

import { Icon } from './Icon';
import { Text } from './Text';

/** The control is one height: its text stops growing here. */
const MAX_TEXT_SCALE = 1.3;
/** Four parts have room for less. */
const MAX_TEXT_SCALE_OF_FOUR = 1.15;

export interface SegmentItem<T extends string> {
  id: T;
  title: string;
  /** Beside the title; nothing at 0. */
  count?: number;
  /** The count is what waits on the person: an amber badge. */
  alert?: boolean;
  /** An amber clock beside the count: something there has waited too long. */
  late?: boolean;
  /** What the count counts, for a screen reader: "Waiting, 3 approvals". */
  counts?: string;
}

/** A row of parts, one of them open. Its testIDs are `<testIDPrefix>-<id>`, and `-count` after a badge's. */
export function Segments<T extends string>({ items, selected, onSelect, testIDPrefix }: {
  items: readonly SegmentItem<T>[];
  selected: T | null;
  /** Left out, the control only shows. */
  onSelect?: (id: T) => void;
  testIDPrefix: string;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const { fontScale } = useWindowDimensions();
  const four = items.length > 3;
  const maxScale = four ? MAX_TEXT_SCALE_OF_FOUR : MAX_TEXT_SCALE;
  // In larger text four names need the counts' room; a screen reader still says them.
  const showsCounts = !four || fontScale <= 1.1;
  return (
    <View accessibilityRole="tablist" style={[styles.track, { backgroundColor: colors.skeleton }]}>
      {items.map(({ id, title, count = 0, alert = false, late = false, counts = 'waiting' }) => {
        const on = id === selected;
        const press = () => {
          if (on) return;
          void Haptics.selectionAsync();
          onSelect?.(id);
        };
        return (
          <Focusable key={id} onActivate={press} style={items.length > 2 ? styles.fitted : styles.equal}>
            <Pressable
              testID={`${testIDPrefix}-${id}`}
              accessibilityRole="tab"
              accessibilityLabel={count > 0 ? `${title}, ${count} ${counts}${late ? ', no answer yet' : ''}` : title}
              accessibilityState={{ selected: on }}
              // 34 drawn, 44 to touch.
              hitSlop={{ top: 5, bottom: 5 }}
              onPress={press}
              style={({ pressed }) => [styles.segment, on && { backgroundColor: theme.scheme === 'dark' ? withAlpha(colors.text, 0.16) : colors.card, shadowColor: colors.shadow, ...styles.raised }, { opacity: pressed && !on ? 0.6 : 1 }]}
            >
              <Text variant="callout" maxScale={maxScale} numberOfLines={1} tone={on ? 'primary' : 'secondary'} style={[styles.title, on && styles.bold]}>{title}</Text>
              {late ? <Icon ios="clock" android="schedule" size={14} color={colors.warning} /> : null}
              {count > 0 ? alert ? (
                <View style={[styles.badge, { backgroundColor: colors.warning }]}>
                  <Text testID={`${testIDPrefix}-${id}-count`} variant="caption" maxScale={maxScale} style={[styles.badgeText, { color: colors.onWarning }]}>{count > 99 ? '99+' : String(count)}</Text>
                </View>
              ) : showsCounts ? (
                <Text testID={`${testIDPrefix}-${id}-count`} variant="rowDetail" tone="muted" maxScale={maxScale} style={styles.count}>{String(count)}</Text>
              ) : null : null}
            </Pressable>
          </Focusable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', marginHorizontal: 16, marginTop: 4, padding: 3, borderRadius: 22 },
  equal: { flex: 1 },
  // Three or four parts share the width by how much they say.
  fitted: { flexGrow: 1, flexShrink: 1, flexBasis: 'auto' },
  segment: { minHeight: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, borderRadius: 17, paddingHorizontal: 8 },
  raised: { shadowOpacity: 0.12, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
  title: { flexShrink: 1 },
  bold: { fontWeight: '600' },
  badge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  count: { fontVariant: ['tabular-nums'] },
});
