import type { ComponentProps } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, ListRow } from '@/ui';

import { useStripHosted } from './ControlStrip';
import { STRIP_BUTTON, STRIP_GAP, STRIP_TOP, STRIP_TRAILING } from './statusColumn';

/** One row of a screen's "…" menu. */
export interface StripMenuItem {
  id: string;
  title: string;
  subtitle?: string;
  ios: ComponentProps<typeof Icon>['ios'];
  android: ComponentProps<typeof Icon>['android'];
  onPress: () => void;
}

/**
 * The menu of a strip button on the iPhone Duo: a small card beside the button that opened it, as a
 * system pull-down menu opens beside its button, instead of a sheet from the far edge of the screen.
 * `index` is the button's place in the strip (Back is 0). A row runs at once and closes the menu; a
 * tap anywhere else closes it. Render it as a direct child of the screen's root view, like the strip.
 */
export function StripMenu({ visible, onClose, items, index, testID }: {
  visible: boolean;
  onClose: () => void;
  items: readonly StripMenuItem[];
  index: number;
  testID?: string;
}) {
  const theme = useTheme();
  const { colors } = theme;
  // Unfolded, the strip is in the window's padding and the screen ends beside it.
  const hosted = useStripHosted();
  if (!visible) return null;
  return (
    <View style={styles.layer}>
      <Pressable testID={testID ? `${testID}-scrim` : undefined} accessibilityRole="button" accessibilityLabel="Close menu" style={StyleSheet.absoluteFill} onPress={onClose} />
      <View
        testID={testID}
        accessibilityViewIsModal
        accessibilityRole="menu"
        style={[styles.card, {
          top: STRIP_TOP + index * (STRIP_BUTTON + STRIP_GAP),
          right: hosted ? STRIP_GAP : STRIP_TRAILING + STRIP_BUTTON + STRIP_GAP,
          borderRadius: theme.radius.lg,
          backgroundColor: colors.surfaceRaised,
          borderColor: colors.border,
          shadowColor: colors.shadow,
        }]}
      >
        {items.map(item => (
          <ListRow
            key={item.id}
            testID={testID ? `${testID}-${item.id}` : undefined}
            title={item.title}
            subtitle={item.subtitle}
            leading={<Icon ios={item.ios} android={item.android} size={18} color={colors.textSecondary} />}
            onPress={() => {
              onClose();
              item.onPress();
            }}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Over the whole screen and its strip, so a tap outside the card closes the menu.
  layer: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 20 },
  card: {
    position: 'absolute', width: 264, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth,
    elevation: 12, shadowOpacity: 0.22, shadowRadius: 18, shadowOffset: { width: 0, height: 6 },
  },
});
