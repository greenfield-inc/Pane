import { useEffect, useRef, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { useModalOpen } from '@/features/app/openModals';
import { useTheme } from '@/theme';
import { ToastHost } from '@/ui/FeedbackHost';
import { SHEET_MAX_WIDTH } from '@/ui/Sheet';
import { tapOutsideDismisses } from '@/ui/tapOutside';

import { dragOffset, dragScrimOpacity, shouldDismiss } from './sheetDrag';

export interface ComposerSheetProps {
  visible: boolean;
  onClose: () => void;
  /** After the sheet has fully closed (iOS); system pickers can only open then. */
  onDismiss?: () => void;
  children: ReactNode;
  testID?: string;
}

/** The handle's touch target: the grabber is 5 dp tall, and a thumb needs more. */
const HANDLE_HEIGHT = 28;
const SETTLE_MS = 180;

/**
 * A short sheet that rises over the terminal for a composer action (attach,
 * shortcuts, copy, voice setup). It stays on the pane's screen, so what it
 * picks goes straight into the draft. Tapping outside closes it, and so does
 * dragging its handle down (`sheetDrag.ts`); the sheet's own lists keep their
 * scroll. It turns with the phone, as the screen under it does.
 */
export function ComposerSheet({ visible, onClose, onDismiss, children, testID }: ComposerSheetProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  /** How far the drag has pulled the sheet below its resting place. */
  const offset = useSharedValue(0);
  const height = useSharedValue(0);
  // Each opening starts at rest, whichever way the last one closed.
  useEffect(() => {
    if (visible) offset.value = 0;
  }, [visible, offset]);

  const drag = Gesture.Pan()
    .activeOffsetY(6)
    .failOffsetY(-12)
    .onUpdate(event => {
      offset.value = dragOffset(event.translationY);
    })
    .onEnd((event, success) => {
      if (success && shouldDismiss({ translationY: event.translationY, velocityY: event.velocityY, height: height.value })) {
        // Slide the rest of the way out, then close; the Modal takes the emptied scrim away.
        offset.value = withTiming(height.value, { duration: SETTLE_MS }, () => scheduleOnRN(onClose));
      } else {
        offset.value = withTiming(0, { duration: SETTLE_MS });
      }
    });
  const tap = Gesture.Tap().onEnd((_event, success) => {
    if (success) scheduleOnRN(onClose);
  });
  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));
  const scrimStyle = useAnimatedStyle(() => ({ opacity: dragScrimOpacity(offset.value, height.value) }));
  useModalOpen(visible);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      onDismiss={onDismiss}
      statusBarTranslucent
      // iOS holds a modal in portrait unless told otherwise.
      supportedOrientations={['portrait', 'landscape']}
    >
      {/* A Modal is its own window on Android: gestures inside it need their own root. */}
      <GestureHandlerRootView style={styles.fill} {...tapOutsideDismisses}>
        <KeyboardAvoidingView behavior="padding" style={styles.stage}>
          {/* Behind the whole sheet, so the strip a drag uncovers stays dimmed. */}
          <Animated.View style={[StyleSheet.absoluteFill, scrimStyle]}>
            <Pressable
              testID={testID ? `${testID}-scrim` : undefined}
              accessibilityRole="button"
              accessibilityLabel="Close"
              style={[styles.fill, { backgroundColor: theme.colors.scrim }]}
              onPress={onClose}
            />
          </Animated.View>
          <Animated.View
            testID={testID}
            accessibilityViewIsModal
            onLayout={({ nativeEvent: { layout } }) => {
              height.value = layout.height;
            }}
            style={[
              styles.sheet,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                borderTopLeftRadius: theme.radius.lg + 4,
                borderTopRightRadius: theme.radius.lg + 4,
                paddingBottom: Math.max(insets.bottom, 16),
                // Sideways, the sheet stays clear of the camera cutout and the home indicator's corners.
                paddingLeft: insets.left,
                paddingRight: insets.right,
              },
              sheetStyle,
            ]}
          >
            <GestureDetector gesture={Gesture.Exclusive(drag, tap)}>
              <View
                testID={testID ? `${testID}-handle` : undefined}
                style={styles.handle}
                accessible
                accessibilityRole="button"
                accessibilityLabel="Close sheet"
                accessibilityHint="Closes the sheet. You can also drag it down"
                // VoiceOver's and TalkBack's double tap: neither can drag.
                accessibilityActions={[{ name: 'activate' }]}
                onAccessibilityAction={onClose}
              >
                <View style={[styles.grabber, { backgroundColor: theme.colors.border }]} />
              </View>
            </GestureDetector>
            {children}
          </Animated.View>
        </KeyboardAvoidingView>
        {/* A failure under this sheet (Share, a paste) shows over it, not behind it. */}
        <ToastHost />
      </GestureHandlerRootView>
    </Modal>
  );
}

/**
 * For an action that presents something new (a picker, a screen): iOS can't
 * present while a sheet is still sliding away. `afterClose(action)` runs it
 * from the sheet's `onDismiss` on iOS and right away elsewhere; close the
 * sheet in the same handler.
 */
export function useAfterSheetCloses() {
  const pending = useRef<(() => void) | null>(null);
  return {
    afterClose: (action: () => void) => {
      if (Platform.OS === 'ios') pending.current = action;
      else action();
    },
    onDismiss: () => {
      const action = pending.current;
      pending.current = null;
      action?.();
    },
  };
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  stage: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopWidth: 1, maxHeight: '85%', width: '100%', maxWidth: SHEET_MAX_WIDTH, alignSelf: 'center' },
  // The grabber sits where it did (8 dp from the top, 8 dp above the content) inside a taller touch target.
  handle: { height: HANDLE_HEIGHT, alignItems: 'center', paddingTop: 8, marginBottom: -7 },
  grabber: { width: 36, height: 5, borderRadius: 3 },
});
