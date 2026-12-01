import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { brandColors, useTheme, withAlpha } from '@/theme';

import { PULSE_MS } from './motion';

const BAR = 'M158 120h8c12 0 20 8 20 20v218c0 18-15 33-33 33h-3c-11 0-20-9-20-20V148c0-16 12-28 28-28Z';
const BOWL = 'M201 120h88c49 0 85 33 85 77s-36 78-85 78h-88c-4 0-6-3-6-7v-38c0-4 2-7 6-7h88c19 0 30-10 30-26s-11-25-30-25h-88c-4 0-6-3-6-7v-38c0-4 2-7 6-7Z';

/** When each part of the logo lands, from mount. The intro times its tagline after `LOGO_SETTLED_MS`. */
const TILE_AT = 0;
const BAR_AT = 260;
const BOWL_AT = 420;
const DOT_AT = 640;
export const LOGO_SETTLED_MS = 900;

function Silver({ id }: { id: string }) {
  return (
    <Defs>
      <LinearGradient id={id} x1="0" y1="0" x2="0.85" y2="1">
        <Stop offset="0" stopColor={brandColors.silver[0]} />
        <Stop offset="0.55" stopColor={brandColors.silver[1]} />
        <Stop offset="1" stopColor={brandColors.silver[2]} />
      </LinearGradient>
    </Defs>
  );
}

/**
 * The Pane logo assembling itself: the tile springs up, the bar drops in, the bowl slides
 * across and the dot pops into place, then a halo breathes behind it. Each part is its own
 * layer over the same 512 viewBox, so the parts move without redrawing the SVG.
 * Under Reduce Motion it fades in whole and holds still.
 */
export function AnimatedPaneLogo({ size = 132 }: { size?: number }) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const tile = useSharedValue(0);
  const bar = useSharedValue(0);
  const bowl = useSharedValue(0);
  const dot = useSharedValue(0);
  const halo = useSharedValue(0);
  const ripple = useSharedValue(0);

  useEffect(() => {
    if (reduceMotion) {
      for (const part of [tile, bar, bowl, dot]) part.value = withTiming(1, { duration: 300 });
      halo.value = withTiming(1, { duration: 300 });
      return;
    }
    tile.value = withDelay(TILE_AT, withSpring(1, { damping: 11, stiffness: 140 }));
    bar.value = withDelay(BAR_AT, withSpring(1, { damping: 13, stiffness: 160 }));
    bowl.value = withDelay(BOWL_AT, withSpring(1, { damping: 14, stiffness: 150 }));
    dot.value = withDelay(DOT_AT, withSpring(1, { damping: 6, stiffness: 220 }));
    halo.value = withDelay(LOGO_SETTLED_MS - 300, withTiming(1, { duration: 600, easing: Easing.out(Easing.quad) }));
    // Two rings share one loop, half a period apart: a ring leaves the logo every PULSE_MS.
    ripple.value = withDelay(LOGO_SETTLED_MS, withRepeat(withTiming(2, { duration: PULSE_MS * 2, easing: Easing.linear }), -1, false));
  }, [reduceMotion, tile, bar, bowl, dot, halo, ripple]);

  const tileStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, tile.value * 1.5),
    transform: [{ scale: 0.4 + tile.value * 0.6 }, { rotate: `${(1 - tile.value) * -12}deg` }],
  }));
  const barStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, bar.value * 2),
    transform: [{ translateY: (1 - bar.value) * -size * 0.35 }],
  }));
  const bowlStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, bowl.value * 2),
    transform: [{ translateX: (1 - bowl.value) * -size * 0.25 }],
  }));
  const dotStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, dot.value * 3),
    transform: [{ scale: dot.value }],
  }));
  const haloStyle = useAnimatedStyle(() => ({ opacity: halo.value, transform: [{ scale: 0.9 + halo.value * 0.5 }] }));
  const ringA = useAnimatedStyle(() => {
    const t = ripple.value % 1;
    return { opacity: halo.value * (1 - t) * 0.7, transform: [{ scale: 1.05 + t * 0.9 }] };
  });
  const ringB = useAnimatedStyle(() => {
    const t = (ripple.value + 0.5) % 1;
    return { opacity: reduceMotion ? 0 : halo.value * (1 - t) * 0.7, transform: [{ scale: 1.05 + t * 0.9 }] };
  });

  const layer = { width: size, height: size };
  // The logo's dot: a circle at (374, 346), radius 45, in the 512 viewBox.
  const dotBox = { left: ((374 - 45) / 512) * size, top: ((346 - 45) / 512) * size, size: (90 / 512) * size };
  return (
    <View style={layer} accessibilityRole="image" accessibilityLabel="Pane">
      {/* A soft disc and two rings rippling out: drawn shapes, since Android draws no colored shadows. */}
      <Animated.View style={[StyleSheet.absoluteFill, { borderRadius: size / 2, backgroundColor: withAlpha(theme.colors.accent, 0.16) }, haloStyle]} />
      <Animated.View style={[StyleSheet.absoluteFill, { borderRadius: size * 0.28, borderWidth: 1.5, borderColor: withAlpha(theme.colors.accentText, 0.55) }, ringA]} />
      <Animated.View style={[StyleSheet.absoluteFill, { borderRadius: size * 0.28, borderWidth: 1.5, borderColor: withAlpha(theme.colors.accentText, 0.55) }, ringB]} />
      <Animated.View style={[StyleSheet.absoluteFill, tileStyle]}>
        <Svg width={size} height={size} viewBox="0 0 512 512">
          <Rect width="512" height="512" rx="100" fill={brandColors.tile} />
        </Svg>
        {/* A hairline edge keeps the black tile apart from a black background. */}
        <View style={[StyleSheet.absoluteFill, { borderRadius: (100 / 512) * size, borderWidth: 1, borderColor: withAlpha(theme.colors.text, 0.18) }]} />
        <Animated.View style={[StyleSheet.absoluteFill, barStyle]}>
          <Svg width={size} height={size} viewBox="0 0 512 512">
            <Silver id="onboarding-bar" />
            <Path d={BAR} fill="url(#onboarding-bar)" />
          </Svg>
        </Animated.View>
        <Animated.View style={[StyleSheet.absoluteFill, bowlStyle]}>
          <Svg width={size} height={size} viewBox="0 0 512 512">
            <Silver id="onboarding-bowl" />
            <Path d={BOWL} fill="url(#onboarding-bowl)" />
          </Svg>
        </Animated.View>
        {/* The dot is its own small layer over its circle, so it scales from its own center. */}
        <Animated.View style={[styles.dot, { left: dotBox.left, top: dotBox.top, width: dotBox.size, height: dotBox.size }, dotStyle]}>
          <Svg width={dotBox.size} height={dotBox.size} viewBox="0 0 90 90">
            <Silver id="onboarding-dot" />
            <Circle cx="45" cy="45" r="45" fill="url(#onboarding-dot)" />
          </Svg>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  dot: { position: 'absolute' },
});
