import type { ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';


import { Text } from './Text';
import { ScopeRing } from '@/features/controller/FocusScope';

/** A sheet's content stops this wide, so a tablet or an unfolded phone keeps a readable line. */
export const SHEET_MAX_WIDTH = 640;

export interface SheetProps {
  title?: string;
  children: ReactNode;
  /** Sits at the bottom of the sheet, e.g. the confirm button. */
  footer?: ReactNode;
  testID?: string;
}

/**
 * Body of a native sheet. Present it by declaring the route with
 * `presentation: 'formSheet'` (see src/app/_layout.tsx); this component only
 * lays out the content so every sheet looks the same. Its glass is the route's own background
 * (`contentStyle` in _layout.tsx), so the screen behind shows through. The ScrollView must be
 * the sheet's root view: react-native-screens collapses one nested in a View.
 * On iOS the footer sits at the bottom of the current detent. Android lays
 * the sheet out at full height and shows only the detent's part of it, so
 * there the footer follows the content to stay on screen.
 */
export function Sheet({ title, children, footer, testID }: SheetProps) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      testID={testID}
      contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 20) }]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
    >
      {title ? <Text variant="title">{title}</Text> : null}
      {children}
      {footer ? <View style={styles.footer}>{footer}</View> : null}
      <ScopeRing />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, padding: 20, paddingTop: 28, gap: 16, width: '100%', maxWidth: SHEET_MAX_WIDTH, alignSelf: 'center' },
  footer: { marginTop: Platform.OS === 'ios' ? 'auto' : 8, gap: 8 },
});
