import type { ComponentProps } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { STRIP_BOTTOM, STRIP_TRAILING } from './statusColumn';

/** One row of a screen's "…" menu: a symbol and a short title, one line. */
export interface StripMenuItem {
  id: string;
  title: string;
  ios: ComponentProps<typeof Icon>['ios'];
  android: ComponentProps<typeof Icon>['android'];
  onPress: () => void;
}

/** A strip menu's scrim and card, filling its parent: a tap on a row runs it and closes, a tap outside closes. */
export function StripMenuLayer({ onClose, items, testID }: { onClose: () => void; items: readonly StripMenuItem[]; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.layer}>
      <Pressable testID={testID ? `${testID}-scrim` : undefined} accessibilityRole="button" accessibilityLabel="Close menu" style={StyleSheet.absoluteFill} onPress={onClose} />
      <View testID={testID} accessibilityViewIsModal accessibilityRole="menu" style={[styles.card, { backgroundColor: colors.surfaceRaised, borderColor: colors.glassEdge, shadowColor: colors.shadow }]}>
        {items.map(item => (
          <Pressable
            key={item.id}
            testID={testID ? `${testID}-${item.id}` : undefined}
            accessibilityRole="menuitem"
            accessibilityLabel={item.title}
            onPress={() => {
              onClose();
              item.onPress();
            }}
            style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.surfacePressed : 'transparent' }]}
          >
            <View style={styles.symbol}><Icon ios={item.ios} android={item.android} size={19} color={colors.text} /></View>
            <Text variant="rowTitle" numberOfLines={1} style={styles.title}>{item.title}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Over the whole screen and its strip, so a tap outside the card closes the menu.
  layer: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 20 },
  // The system menu's measures on the Duo: 250pt wide, its edge on the strip's, 28pt corners.
  card: {
    position: 'absolute', right: STRIP_TRAILING, bottom: STRIP_BOTTOM, width: 250, paddingVertical: 8, borderRadius: 28,
    borderWidth: StyleSheet.hairlineWidth * 2,
    elevation: 12, shadowOpacity: 0.28, shadowRadius: 24, shadowOffset: { width: 0, height: 8 },
  },
  row: { height: 44, flexDirection: 'row', alignItems: 'center', paddingLeft: 22, paddingRight: 18 },
  symbol: { width: 30, alignItems: 'flex-start' },
  title: { flex: 1 },
});
