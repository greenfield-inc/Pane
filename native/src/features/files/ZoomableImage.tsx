import { Image, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useTheme } from '@/theme';

const MAX_ZOOM = 6;
/** How far down a drag goes before letting go counts as a swipe down. */
const SWIPE_DOWN = 70;

interface ZoomableImageProps {
  uri: string;
  label: string;
  testID: string;
  /**
   * For a picture inside a pager: told when zooming starts and ends. With it, one finger moves the
   * zoomed picture. On iPhone the picture is a scroll view, which hands the drag to the pager at its edge by itself.
   */
  onZoomed?: (zoomed: boolean) => void;
  /** Behind the picture, when it isn't the theme's own. */
  backdrop?: string;
  onTap?: () => void;
  /** A fitted picture dragged down and let go. With `onZoomed` only. */
  onSwipeDown?: () => void;
}

/** A picture to pinch: two fingers zoom it. A double tap fits it again, except on iPhone in a pager. */
export function ZoomableImage(props: ZoomableImageProps) {
  return props.onZoomed && Platform.OS === 'ios' ? <ScrolledImage {...props} /> : <PinchedImage {...props} />;
}

function ScrolledImage({ uri, label, testID, backdrop, onTap, onSwipeDown }: ZoomableImageProps) {
  const { colors } = useTheme();
  return (
    <ScrollView
      testID={testID}
      maximumZoomScale={MAX_ZOOM}
      minimumZoomScale={1}
      centerContent
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      contentInsetAdjustmentBehavior="never"
      onScrollEndDrag={({ nativeEvent: { contentOffset, zoomScale } }) => { if (zoomScale <= 1 && contentOffset.y < -SWIPE_DOWN) onSwipeDown?.(); }}
      style={[styles.fill, { backgroundColor: backdrop ?? colors.surfaceRaised }]}
      contentContainerStyle={styles.whole}
    >
      <Pressable disabled={!onTap} onPress={onTap} accessible accessibilityLabel={label} style={styles.whole}>
        <Image source={{ uri }} resizeMode="contain" style={styles.sharp} />
      </Pressable>
    </ScrollView>
  );
}

function PinchedImage({ uri, label, testID, backdrop, onZoomed, onTap, onSwipeDown }: ZoomableImageProps) {
  const { colors } = useTheme();
  const scale = useSharedValue(1);
  const startScale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const pinch = Gesture.Pinch()
    .onStart(() => { startScale.value = scale.value; })
    .onUpdate(event => { scale.value = Math.min(MAX_ZOOM, Math.max(1, startScale.value * event.scale)); })
    .onEnd(() => {
      if (onZoomed) scheduleOnRN(onZoomed, scale.value > 1);
      if (scale.value > 1) return;
      x.value = withTiming(0);
      y.value = withTiming(0);
    });
  const drag = onZoomed
    ? Gesture.Pan().manualActivation(true).onTouchesMove((_event, state) => {
      // Fitted, a drag belongs to the pager.
      if (scale.value > 1) state.activate();
      else state.fail();
    })
    // Two fingers, so a one-finger swipe still moves between tabs.
    : Gesture.Pan().minPointers(2);
  const pan = drag
    .onStart(() => {
      startX.value = x.value;
      startY.value = y.value;
    })
    .onUpdate(event => {
      if (scale.value <= 1) return;
      x.value = startX.value + event.translationX;
      y.value = startY.value + event.translationY;
    });
  const fit = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      scale.value = withTiming(1);
      x.value = withTiming(0);
      y.value = withTiming(0);
      if (onZoomed) scheduleOnRN(onZoomed, false);
    });
  const tap = Gesture.Tap().enabled(onTap !== undefined).onEnd(() => { if (onTap) scheduleOnRN(onTap); });
  // Zoomed, `drag` takes the finger first.
  const down = Gesture.Pan()
    .enabled(onSwipeDown !== undefined)
    .maxPointers(1)
    .activeOffsetY(20)
    .failOffsetY(-20)
    .failOffsetX([-20, 20])
    .onUpdate(event => { y.value = Math.max(0, event.translationY); })
    .onEnd(event => {
      if (onSwipeDown && event.translationY > SWIPE_DOWN) scheduleOnRN(onSwipeDown);
      else y.value = withTiming(0);
    });
  const zoomed = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));
  return (
    <GestureDetector gesture={Gesture.Race(Gesture.Exclusive(fit, tap), Gesture.Simultaneous(pinch, pan), down)}>
      <View testID={testID} collapsable={false} style={[styles.content, { backgroundColor: backdrop ?? colors.surfaceRaised }]}>
        <Animated.View style={[styles.whole, zoomed]}>
          <Image source={{ uri }} resizeMode="contain" style={styles.whole} accessibilityLabel={label} />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  whole: { width: '100%', height: '100%' },
  // iOS decodes a picture at the size it is laid out, so one laid out larger stays sharp when zoomed.
  sharp: { position: 'absolute', left: '-100%', top: '-100%', width: '300%', height: '300%', transform: [{ scale: 1 / 3 }] },
  content: { flex: 1, overflow: 'hidden' },
});
