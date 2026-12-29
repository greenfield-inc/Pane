import { type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useModalOpen } from '@/features/app/openModals';
import { useTheme } from '@/theme';

/** Where a card stands: its lower or upper edge and one side, in points from the window's edges. */
export interface CardPlace {
  bottom?: number;
  top?: number;
  left?: number;
  right?: number;
}

/** A card that opens beside a control, upward from `bottom` or down from `top`; a tap outside closes it. */
export function FloatingCard({ visible, place, width, onClose, onDismiss, testID, children }: {
  visible: boolean;
  place: CardPlace;
  width: number;
  onClose: () => void;
  /** After it has gone (iOS): a sheet can only open then (`useAfterSheetCloses`). */
  onDismiss?: () => void;
  testID: string;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  useModalOpen(visible);
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      onDismiss={onDismiss}
      statusBarTranslucent
      // iOS holds a modal in portrait unless told otherwise.
      supportedOrientations={['portrait', 'landscape']}
    >
      <View style={styles.fill} accessibilityViewIsModal onAccessibilityEscape={onClose}>
        <Pressable testID={`${testID}-scrim`} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim, opacity: 0.4 }]} />
        <View testID={testID} style={[styles.card, place, { width, maxHeight: window.height - (place.top === undefined ? (place.bottom ?? 0) + insets.top : place.top + insets.bottom) - 8, backgroundColor: colors.card, borderColor: colors.glassEdge, shadowColor: colors.shadow }]}>
          <ScrollView alwaysBounceVertical={false} style={styles.clip}>{children}</ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  card: { position: 'absolute', borderRadius: 18, borderWidth: StyleSheet.hairlineWidth * 2, elevation: 12, shadowOpacity: 0.22, shadowRadius: 24, shadowOffset: { width: 0, height: 8 } },
  // The rows are clipped to the corners; the card itself is not, or it would lose its shadow.
  clip: { borderRadius: 18 },
});
