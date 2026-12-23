import { Platform, StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';

import { useTheme } from '@/theme';

import { NativeGlass } from '../../modules/pane-glass';
import { useGlass } from './glass';

export interface GlassProps extends ViewProps {
  /** `clear` is more see-through (Liquid Glass only). Default `regular`. */
  variant?: 'regular' | 'clear';
  /** Glass that reacts to touch, for buttons. */
  interactive?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * A floating surface (Layers, muted). On iOS it is the system's material, Liquid Glass on iOS 26
 * and later and a system blur before that, tinted with the theme's control glass and edged with its
 * hairline. On Android, in builds without the native module, and with Reduce transparency on, it
 * is `useGlass()`'s flat fill. Corners come from `borderRadius` in `style`.
 */
export function Glass({ variant = 'regular', interactive = false, style, children, ...rest }: GlassProps) {
  const glass = useGlass();
  const { colors, scheme } = useTheme();
  if (Platform.OS !== 'ios' || !NativeGlass || glass.solid) {
    return <View {...rest} style={[style, glass.style]}>{children}</View>;
  }
  const flat = StyleSheet.flatten(style) ?? {};
  const radius = typeof flat.borderRadius === 'number' ? flat.borderRadius : 0;
  return (
    <NativeGlass {...rest} variant={variant} interactive={interactive} tint={colors.glassControl} scheme={scheme} cornerRadius={radius} style={style}>
      {children}
      <View pointerEvents="none" style={[styles.edge, { borderRadius: radius, borderColor: colors.glassEdge }]} />
    </NativeGlass>
  );
}

const styles = StyleSheet.create({
  edge: { ...StyleSheet.absoluteFill, borderWidth: StyleSheet.hairlineWidth * 2 },
});
