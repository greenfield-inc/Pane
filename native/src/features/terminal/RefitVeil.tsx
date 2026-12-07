import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { useTheme, withAlpha } from '@/theme';

import { KeptScreen } from './TerminalSkeletons';

/**
 * While the terminal refits to a new width (a fold, collapsing Home, dragging the column),
 * the live page goes blank until the computer redraws. Instead of a hard cut to the plain background,
 * this veil shows a ghost of the screen it had (its rows, drawn natively, in the terminal's own colors,
 * so it follows any theme) and dissolves away once the redraw lands. In fast, out slow: the cover must
 * be up before the page blanks, and the reveal is what the eye follows.
 */
export function RefitVeil({ active, text, rows, height }: { active: boolean; text: string; rows: number; height: number }) {
  const { terminal } = useTheme();
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.value = active
      ? withTiming(1, { duration: 70, easing: Easing.out(Easing.quad) })
      : withTiming(0, { duration: 260, easing: Easing.bezier(0.23, 1, 0.32, 1) });
  }, [active, shown]);
  const style = useAnimatedStyle(() => ({
    opacity: shown.value,
    // A breath of depth: the ghost sits a hair back while the live screen is away.
    transform: [{ scale: 1 - shown.value * 0.012 }],
  }));
  return (
    // A stand-in for the eye only: screen readers keep the live terminal.
    <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, { backgroundColor: terminal.background }, style]}>
      {text ? <KeptScreen text={text} rows={rows} height={height} /> : null}
      {/* A faint frost over the ghost, so it reads as a stand-in, not the live screen. */}
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(terminal.background, 0.28) }]} />
    </Animated.View>
  );
}
