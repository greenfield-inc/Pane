import { useNavigation, useRoute } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { goBack } from '@/features/app/goBack';
import { Focusable } from '@/features/controller/Focusable';
import { ControlStrip, StripBack, useControlStrip } from '@/features/layout/ControlStrip';
import { useShowsBack } from '@/features/layout/wideLayout';
import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';
import type { IconProps } from '@/ui/Icon';

import { backLabel } from './approvalWalk';

/** The bar is one height: its text stops growing here. */
const MAX_TEXT_SCALE = 1.3;

/** Where Back goes: where this screen was opened from, which stays under it for as long as it shows. */
function useBackLabel(): string {
  const navigation = useNavigation();
  const { key } = useRoute();
  const [label] = useState(() => {
    const routes = navigation.getState()?.routes ?? [];
    // Its own place, not the top one's: coming from another machine opens Approvals and an approval together.
    return backLabel(routes[routes.findIndex(route => route.key === key) - 1]?.name);
  });
  return label;
}

/**
 * The bar over Approvals and over one approval: Back, named for where it goes, then the screen's own
 * controls. On the iPhone Duo, Back is in the sidebar instead (`ApprovalStrip`).
 */
export function ApprovalNav({ testID, children }: { testID: string; children?: ReactNode }) {
  const { colors } = useTheme();
  const showsBack = useShowsBack();
  const strip = useControlStrip();
  const label = useBackLabel();
  return (
    <View style={styles.bar}>
      {showsBack && !strip ? (
        <Focusable onActivate={goBack}>
          <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label === 'Back' ? 'Back' : `Back to ${label}`} onPress={goBack} style={({ pressed }) => [styles.back, { opacity: pressedOpacity(pressed) }]}>
            <Icon ios="chevron.left" android="arrow_back" size={22} color={colors.accentText} />
            <Text variant="body" tone="accent" maxScale={MAX_TEXT_SCALE} numberOfLines={1}>{label}</Text>
          </Pressable>
        </Focusable>
      ) : null}
      <View style={styles.fill} />
      {children}
    </View>
  );
}

/** The iPhone Duo's sidebar for Approvals and one approval: Back under the status column. Render it as a child of the screen's root view. */
export function ApprovalStrip({ testID }: { testID: string }) {
  const showsBack = useShowsBack();
  const label = useBackLabel();
  return <ControlStrip>{showsBack ? <StripBack testID={testID} label={label === 'Back' ? 'Back' : `Back to ${label}`} onPress={goBack} /> : null}</ControlStrip>;
}

export function NavButton({ label, disabled = false, onPress, testID, ...icon }: Pick<IconProps, 'ios' | 'android'> & { label: string; disabled?: boolean; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  return (
    <Focusable enabled={!disabled} onActivate={onPress}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.button, { opacity: disabled ? 0.3 : pressedOpacity(pressed) }]}>
        <Icon {...icon} size={20} color={colors.accentText} />
      </Pressable>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 8, gap: 4 },
  back: { flexDirection: 'row', alignItems: 'center', gap: 1, minHeight: 44, paddingLeft: 4, paddingRight: 8 },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
