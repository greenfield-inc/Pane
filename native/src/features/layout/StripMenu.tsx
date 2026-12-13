import type { ComponentProps } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { useWindowOverlay } from './ControlStrip';
import { STRIP_BOTTOM, STRIP_TRAILING } from './statusColumn';

/** One row of a screen's "…" menu: a symbol and a short title, one line. */
export interface StripMenuItem {
  id: string;
  title: string;
  ios: ComponentProps<typeof Icon>['ios'];
  android: ComponentProps<typeof Icon>['android'];
  onPress: () => void;
}

/**
 * The menu of the strip's "…" button on the iPhone Duo, drawn like the system's pull-down menu: a
 * rounded card that rises from the button over the sidebar, one compact row per action with its
 * symbol first. A row runs at once and closes the menu; a tap anywhere else closes it. Render it as
 * a direct child of the screen's root view, like the strip.
 */
export function StripMenu({ visible, onClose, items, testID }: {
  visible: boolean;
  onClose: () => void;
  items: readonly StripMenuItem[];
  testID?: string;
}) {
  const { colors } = useTheme();
  const layer = !visible ? null : (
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
  // Unfolded, the screen ends at the sidebar: the window draws the menu, over the sidebar too.
  const drawnByWindow = useWindowOverlay(layer);
  return drawnByWindow ? null : layer;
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
