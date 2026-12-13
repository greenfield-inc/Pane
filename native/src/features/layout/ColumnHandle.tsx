import * as Haptics from 'expo-haptics';
import { StyleSheet } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useTheme } from '@/theme';
import { SPRING } from '@/ui';

import { nearestStop } from './windowRule';

/** The touch target, centered on the column's edge. */
const HIT_WIDTH = 24;
/** How far ahead of the finger a flick is taken to be aiming, in seconds of its speed. */
const THROW = 0.12;
/** How far past a limit the edge can be pulled before it stops giving. */
const STRETCH = 90;

function rubber(over: number) {
  'worklet';
  // Soft wall: the further past the limit, the less the edge follows (Apple's scroll-view curve).
  return (1 - 1 / ((Math.abs(over) * 0.55) / STRETCH + 1)) * STRETCH * Math.sign(over);
}

/**
 * The grab handle on Home's column edge. The guide follows the finger one to one; past a limit it stretches
 * instead of stopping dead, with the tick as it starts to stretch. On release the column lands on the
 * nearest of its standard widths (`stops`), carrying the finger's speed, and the guide goes with it.
 * A double tap goes back to the default width.
 */
export function ColumnHandle({ inset, edge, width, min, max, stops, onRelease, onReset }: {
  inset: number;
  edge: SharedValue<number>;
  width: number; min: number; max: number;
  /** The widths the column rests at, narrowest first. */
  stops: readonly number[];
  onRelease(width: number, velocity: number): void;
  onReset(): void;
}) {
  const theme = useTheme();
  const guide = useSharedValue(width);
  const dragging = useSharedValue(false);
  const settling = useSharedValue(0);
  const atLimit = useSharedValue(false);

  const pan = Gesture.Pan()
    .activeOffsetX([-4, 4])
    .onStart(() => {
      dragging.value = true;
      settling.value = 1;
      guide.value = edge.value;
    })
    .onUpdate(event => {
      const wanted = width + event.translationX;
      const limit = wanted < min ? min : wanted > max ? max : null;
      const over = limit === null ? 0 : wanted - limit;
      if (limit !== null && !atLimit.value) scheduleOnRN(tick);
      atLimit.value = limit !== null;
      guide.value = limit === null ? wanted : limit + rubber(over);
    })
    .onEnd((event, success) => {
      // A pan the system cancelled leaves the column as it was: the guide goes back to its edge.
      if (!success) {
        guide.value = withSpring(edge.value, SPRING.snap);
        return;
      }
      // A flick aims past where the finger left: the stop nearest that point wins.
      const landed = nearestStop(stops, Math.min(max, Math.max(min, guide.value + event.velocityX * THROW)));
      // The guide goes to the stop with the finger's speed; the column follows the same curve.
      guide.value = withSpring(landed, { ...SPRING.thrown, velocity: event.velocityX });
      scheduleOnRN(onRelease, Math.round(landed), event.velocityX);
    })
    .onFinalize(() => {
      dragging.value = false;
      atLimit.value = false;
      settling.value = withTiming(0, { duration: 420 });
    });
  const doubleTap = Gesture.Tap().numberOfTaps(2).onEnd(() => scheduleOnRN(onReset));

  // At rest the handle rides the column's edge; while held and settling, the guide leads it.
  const handleStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: inset + (settling.value > 0 ? guide.value : edge.value) - HIT_WIDTH / 2 }],
  }));
  const guideStyle = useAnimatedStyle(() => ({ opacity: dragging.value ? 1 : settling.value }));
  const gripStyle = useAnimatedStyle(() => ({
    backgroundColor: dragging.value ? theme.colors.accent : theme.colors.textMuted,
    opacity: dragging.value ? 1 : 0.7,
    transform: [{ scaleY: dragging.value ? withSpring(1.25, SPRING.snap) : withSpring(1, SPRING.snap) }],
  }));

  return (
    <GestureDetector gesture={Gesture.Exclusive(pan, doubleTap)}>
      <Animated.View
        testID="home-column-handle"
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Home width"
        accessibilityHint="Swipe up or down for the next width"
        accessibilityValue={{ min, max, now: width }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={event => {
          // Each adjustment moves to the next standard width.
          const at = stops.indexOf(nearestStop(stops, width));
          const next = stops[at + (event.nativeEvent.actionName === 'increment' ? 1 : -1)];
          if (next !== undefined) onRelease(next, 0);
        }}
        style={[styles.handle, handleStyle]}
      >
        <Animated.View style={[styles.guide, { backgroundColor: theme.colors.accent }, guideStyle]} />
        <Animated.View style={[styles.grip, gripStyle]} />
      </Animated.View>
    </GestureDetector>
  );
}

function tick() {
  void Haptics.selectionAsync();
}

const styles = StyleSheet.create({
  handle: { position: 'absolute', top: 0, bottom: 0, left: 0, width: HIT_WIDTH, alignItems: 'center', justifyContent: 'center' },
  guide: { position: 'absolute', top: 0, bottom: 0, width: 2 },
  grip: { width: 5, height: 44, borderRadius: 2.5 },
});
