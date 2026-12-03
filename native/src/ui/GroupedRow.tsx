import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/theme';

import { groupCorners } from './groupShape';
import { RowShape } from './RowShape';

/**
 * Row `index` of a grouped list of `count` rows: it touches its neighbours and clips what it draws
 * (pressed tint, open mark, a computer's wash) to the group's shape, rounded only on the group's
 * outer corners. Controls inside read the shape through RowShape.
 */
export function GroupedRow({ index, count, background, style, testID, children }: {
  index: number;
  count: number;
  /** The platform's colour under the row. */
  background?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  // Kept the same object while the row keeps its place (the compiler memoizes it), so a focusable
  // inside registers once.
  const corners = groupCorners(index, count, theme.radius.card);
  return (
    <RowShape value={corners}>
      <View testID={testID} style={[styles.clip, corners, background ? { backgroundColor: background } : null, style]}>{children}</View>
    </RowShape>
  );
}

const styles = StyleSheet.create({ clip: { overflow: 'hidden' } });
