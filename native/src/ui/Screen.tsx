import { Children, use, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';

import { BesideColumn, ScrollRest, StatusColumnWidth, useScrolledBy } from '@/features/layout/BesideColumn';
import { useTheme } from '@/theme';

import { pageStyle } from './wash';

export interface ScreenProps {
  children: ReactNode;
  /** Scrollable content that sits under a native (large-title) header. */
  scroll?: boolean;
  /** Safe-area edges to pad. Screens under a native header need the bottom, and the sides for a phone held sideways. */
  edges?: Edge[];
  padded?: boolean;
  /** Grouped page (Settings): the page colour behind ListSection cards. */
  grouped?: boolean;
  style?: ViewStyle;
  testID?: string;
}

/**
 * Screen background (the page with its wash, Layers muted) and safe areas. Long data lists should
 * render a Legend List directly instead of passing `scroll`.
 */
export function Screen({ children, scroll, edges = ['bottom', 'left', 'right'], padded = true, grouped, style, testID }: ScreenProps) {
  const theme = useTheme();
  const padding = padded ? theme.spacing.lg : 0;
  const page = pageStyle(theme.colors, grouped);
  // On the folded iPhone Duo the page runs the full width; each block that rests beside the status column keeps clear of it.
  const column = use(StatusColumnWidth);
  const rest = useScrolledBy();

  if (scroll) {
    return (
      <ScrollView
        testID={testID}
        style={page}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[{ padding, gap: theme.spacing.lg }, style]}
        onScroll={column > 0 ? event => rest.onOffset(event.nativeEvent.contentOffset.y) : undefined}
        scrollEventThrottle={16}
      >
        <ScrollRest scrolledBy={rest.scrolledBy} epoch={rest.epoch}>
        {column > 0 ? Children.map(children, child => (child == null || typeof child === 'boolean' ? child : <BesideColumn style={{ gap: theme.spacing.lg }}>{child}</BesideColumn>)) : children}
        </ScrollRest>
      </ScrollView>
    );
  }

  return (
    <SafeAreaView testID={testID} edges={column > 0 ? edges.filter(edge => edge !== 'left' && edge !== 'right') : edges} style={[styles.fill, page]}>
      <BesideColumn style={[styles.fill, { padding }, style]}>{children}</BesideColumn>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
