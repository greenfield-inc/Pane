import { Image, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useTheme } from '@/theme';

const MAX_ZOOM = 6;

interface ZoomableImageProps {
  uri: string;
  label: string;
  testID: string;
  /**
   * For a picture inside a pager: told when zooming starts and ends. With it, one finger moves the
   * zoomed picture. On iPhone the picture is a scroll view, which hands the drag to the pager at its edge by itself.
   */
  onZoomed?: (zoomed: boolean) => void;
}

/** A picture to pinch: two fingers zoom it. A double tap fits it again, except on iPhone in a pager. */
export function ZoomableImage(props: ZoomableImageProps) {
  return props.onZoomed && Platform.OS === 'ios' ? <ScrolledImage {...props} /> : <PinchedImage {...props} />;
}

function ScrolledImage({ uri, label, testID }: ZoomableImageProps) {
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
      style={[styles.fill, { backgroundColor: colors.surfaceRaised }]}
      contentContainerStyle={styles.whole}
    >
      <Image source={{ uri }} resizeMode="contain" style={styles.whole} accessible accessibilityLabel={label} />
    </ScrollView>
  );
}

function PinchedImage({ uri, label, testID, onZoomed }: ZoomableImageProps) {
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
  const zoomed = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));
  return (
    <GestureDetector gesture={Gesture.Race(fit, Gesture.Simultaneous(pinch, pan))}>
      <View testID={testID} collapsable={false} style={[styles.content, { backgroundColor: colors.surfaceRaised }]}>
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
  content: { flex: 1, overflow: 'hidden' },
});
