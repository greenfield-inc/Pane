import type { NativeStackHeaderProps } from 'expo-router/build/react-navigation/native-stack';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

/**
 * A screen's header where the window has a status column (the iPhone Duo: `hasStatusColumn`), drawn
 * here and not by iOS. A native header that runs under the column has its back button moved by iOS
 * to the right, below the column; this one keeps it at the top left, runs its background to both
 * edges and keeps what it holds clear of the column. It reads the screen's own header options.
 */
export function StatusColumnHeader({ back, options, navigation }: NativeStackHeaderProps) {
  const theme = useTheme();
  const { colors } = theme;
  const insets = useSafeAreaInsets();
  const item = { canGoBack: back !== undefined, tintColor: colors.accent };
  const left = options.headerLeft?.(item);
  const right = options.headerRight?.(item);
  const showsBack = back !== undefined && options.headerBackVisible !== false;
  const title = options.title ?? '';
  const large = options.headerLargeTitle === true;
  return (
    <View
      testID="status-column-header"
      style={[
        { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right, backgroundColor: colors.surface },
        options.headerShadowVisible === false ? null : { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth },
        options.headerStyle,
      ]}
    >
      <View style={styles.bar}>
        {left ?? (showsBack ? (
          <Pressable
            testID="header-back"
            accessibilityRole="button"
            accessibilityLabel="Back"
            hitSlop={6}
            onPress={navigation.goBack}
            style={({ pressed }) => [styles.square, { borderRadius: theme.radius.md, backgroundColor: pressed ? colors.surfacePressed : 'transparent' }]}
          >
            <Icon ios="chevron.left" android="arrow_back" size={20} color={colors.text} />
          </Pressable>
        ) : null)}
        {large ? <View style={styles.fill} /> : <Text variant="title" accessibilityRole="header" numberOfLines={1} style={styles.fill}>{title}</Text>}
        {right}
      </View>
      {large ? <Text variant="largeTitle" accessibilityRole="header" numberOfLines={1} style={styles.large}>{title}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // The app's own top bars (Autopilot's, a Pane's) have this height and inset.
  bar: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, paddingVertical: 4 },
  square: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  large: { paddingHorizontal: 20, paddingBottom: 8 },
});
