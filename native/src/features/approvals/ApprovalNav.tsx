import { useNavigation, useRoute } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { goBack } from '@/features/app/goBack';
import { Focusable } from '@/features/controller/Focusable';
import { StripThumb, type Thumb } from '@/features/duo/ThumbRail';
import { ControlStrip, StripBack, useControlStrip } from '@/features/layout/ControlStrip';
import { useKeyboardEnd } from '@/features/layout/useKeyboardEnd';
import { useShowsBack } from '@/features/layout/wideLayout';
import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';
import type { IconProps } from '@/ui/Icon';

import { backLabel } from './approvalWalk';
import { useFooterBar } from './ReplyVoice';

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

/** The iPhone Duo's sidebar for Approvals and one approval: Back under the status column, or at the bottom with `low`, under the approval's `parts` in one capsule. Render it as a child of the screen's root view. */
export function ApprovalStrip({ testID, low = false, parts = [] }: { testID: string; low?: boolean; parts?: readonly Thumb[] }) {
  const showsBack = useShowsBack();
  const label = useBackLabel();
  const back = showsBack ? <StripBack testID={testID} label={label === 'Back' ? 'Back' : `Back to ${label}`} onPress={goBack} /> : null;
  // The strip puts its group away while the keyboard is up; Back stays, above the button that hides the keyboard.
  const typing = useKeyboardEnd() > 0;
  if (parts.length > 0 && !typing) return <ControlStrip group={[...parts.map(part => <StripThumb key={part.key} testID={`approval-part-${part.key}`} thumb={part} />), back]} />;
  return <ControlStrip more={low ? back : null}>{low ? null : back}</ControlStrip>;
}

/**
 * The bar's Back again, in the bottom right corner, where a thumb reaches: last in an approval's
 * bottom bar, or floating (`floats`) in the same spot where it has none. The iPhone Duo has its own (`ApprovalStrip`).
 */
export function CornerClose({ floats = false }: { floats?: boolean }) {
  const showsBack = useShowsBack();
  const strip = useControlStrip();
  if (!showsBack || strip) return null;
  return floats ? <FloatingClose /> : <CloseButton />;
}

function FloatingClose() {
  // A recording's floating button rises above it, as above a bottom bar.
  useFooterBar();
  return <View style={styles.corner}><CloseButton /></View>;
}

function CloseButton() {
  const { colors } = useTheme();
  const label = useBackLabel();
  return (
    <Focusable onActivate={goBack}>
      <Pressable testID="approval-leave" accessibilityRole="button" accessibilityLabel={label === 'Back' ? 'Back' : `Back to ${label}`} onPress={goBack}
        style={({ pressed }) => [styles.close, { backgroundColor: colors.card, borderColor: colors.border, opacity: pressedOpacity(pressed) }]}>
        <Icon ios="xmark" android="close" size={18} color={colors.text} />
      </Pressable>
    </Focusable>
  );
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
  // The bottom bar's own padding, so the button stays put from part to part.
  corner: { position: 'absolute', right: 16, bottom: 10 },
  close: { width: 50, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth * 2 },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
