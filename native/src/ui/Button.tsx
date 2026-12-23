import * as Haptics from 'expo-haptics';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { useTheme, withAlpha } from '@/theme';

import { pressedOpacity } from './feedback';
import { Text } from './Text';
import { Focusable } from '@/features/controller/Focusable';

type ButtonVariant = 'primary' | 'secondary' | 'plain' | 'destructive';

export interface ButtonProps {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  loading?: boolean;
  disabled?: boolean;
  icon?: React.ReactNode;
  /** Drawn after the title, such as Next's chevron. */
  trailingIcon?: React.ReactNode;
  /** Draws the icons alone, for a bar too narrow for words. The title is still what a screen reader says. */
  iconOnly?: boolean;
  /** Fully round ends. */
  pill?: boolean;
  /** What a screen reader says in place of the title. */
  accessibilityLabel?: string;
  testID?: string;
  accessibilityHint?: string;
}

export function Button({ title, onPress, variant = 'primary', loading, disabled, icon, trailingIcon, iconOnly, pill, accessibilityLabel, testID, accessibilityHint }: ButtonProps) {
  const theme = useTheme();
  const inactive = disabled || loading;
  const borderRadius = pill ? 22 : theme.radius.md;
  const background = {
    primary: theme.colors.accent,
    secondary: theme.colors.surface,
    plain: 'transparent',
    destructive: theme.colors.surface,
  }[variant];
  // PWA buttons: blue filled primary; bordered white secondary with body-colored text.
  const tone = variant === 'primary' ? 'onAccent' : variant === 'destructive' ? 'danger' : variant === 'secondary' ? 'primary' : 'accent';

  return (
    <Focusable enabled={!inactive} onActivate={onPress}>
    {/* The wrapper clips Android's ripple to the rounded corners; a Pressable's own radius doesn't. */}
    <View style={[styles.frame, { borderRadius }]}>
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      onPress={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        onPress();
      }}
      // Android ripples from the touch; iPhone dims.
      android_ripple={{ color: variant === 'primary' ? withAlpha(theme.colors.onAccent, 0.28) : theme.colors.surfacePressed }}
      style={({ pressed }) => [
        styles.base,
        {
          backgroundColor: background,
          borderRadius,
          borderColor: variant === 'secondary' || variant === 'destructive' ? theme.colors.border : 'transparent',
          opacity: inactive ? 0.5 : pressedOpacity(pressed, 0.75),
        },
      ]}
    >
      <View style={styles.content}>
        {loading ? <ActivityIndicator color={variant === 'primary' ? theme.colors.onAccent : theme.colors.accentText} /> : icon}
        {iconOnly ? null : <Text variant="callout" tone={tone} style={styles.label}>{title}</Text>}
        {trailingIcon}
      </View>
    </Pressable>
    </View>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  // PWA: rounded-md px-4 py-2.5 text-sm font-semibold, 1px border on outlined buttons.
  frame: { overflow: 'hidden' },
  base: { minHeight: 44, paddingHorizontal: 16, justifyContent: 'center', borderWidth: 1 },
  label: { fontWeight: '600', flexShrink: 1 },
  content: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
});
