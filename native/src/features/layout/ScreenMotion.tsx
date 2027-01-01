import { useEffect, type ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';

import { useReducedTransparency, useTheme } from '@/theme';
import { GLASS_MOTION } from '@/ui';

import { SteppedBack, useSteppedBack } from './steadyRows';
import { useWideLayout } from './wideLayout';

/**
 * Round 2's motion for one screen in the stack. Behind a sheet it steps back to 94% as the sheet
 * rises and comes forward as it drops. Beside the docked Home, a screen that replaces another
 * slides in 120 dp on a 0.28 s spring while the old one fades out under it; Home never moves. With
 * Reduce Motion on, neither moves: the new screen fades in over 120 ms instead. With Reduce
 * transparency on, a screen behind a sheet is also covered by a 92% scrim of the page.
 */
export function ScreenMotion({ routeKey, children }: { routeKey: string; children: ReactNode }) {
  const behind = useWideLayout(state => state.underSheet === routeKey);
  const steppedBack = useSteppedBack(behind);
  const reduced = useReducedMotion();
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const opacity = useSharedValue(1);
  const { colors } = useTheme();
  const solid = useReducedTransparency();
  const scrim = useSharedValue(0);

  useEffect(() => {
    if (!useWideLayout.getState().takeSwitch()) return;
    if (reduced) {
      opacity.value = 0;
      opacity.value = withTiming(1, { duration: GLASS_MOTION.crossfade, reduceMotion: ReduceMotion.Never });
      return;
    }
    x.value = GLASS_MOTION.switchPane.offset;
    x.value = withSpring(0, { duration: GLASS_MOTION.switchPane.duration, dampingRatio: 1 });
  }, [reduced, opacity, x]);

  useEffect(() => {
    const duration = reduced ? GLASS_MOTION.crossfade : behind ? GLASS_MOTION.sheet.in : GLASS_MOTION.sheet.out;
    scrim.value = withTiming(behind ? 1 : 0, { duration, reduceMotion: ReduceMotion.Never });
    if (reduced) {
      scale.value = 1;
      return;
    }
    scale.value = behind
      ? withSpring(GLASS_MOTION.sheet.scale, { duration: GLASS_MOTION.sheet.in, dampingRatio: 1 })
      : withTiming(1, { duration: GLASS_MOTION.sheet.out, easing: Easing.out(Easing.cubic) });
  }, [behind, reduced, scale, scrim]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ translateX: x.value }, { scale: scale.value }] }));
  const scrimStyle = useAnimatedStyle(() => ({ opacity: scrim.value }));
  return (
    <Animated.View style={[styles.fill, style]}>
      <SteppedBack value={steppedBack}>{children}</SteppedBack>
      {solid ? <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrimSolid }, scrimStyle]} /> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
