import { use, useEffect, useState } from 'react';
import { BackHandler, Pressable, StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { ScreenFocus } from '@/daemon';
import { useOwnsBack } from '@/features/app/backOwner';
import { ColumnActive } from '@/features/controller/focusContext';
import { HomeScreen } from '@/features/home/HomeScreen';
import { useTheme } from '@/theme';
import { GLASS_MOTION, pageStyle } from '@/ui';

import { ReachesColumn, StatusColumnWidth } from './BesideColumn';
import { OverPane, useWideLayout } from './wideLayout';

/** After a Pane opens, Home is mounted over it this much later, hidden, so opening it starts on the next frame. */
const MOUNT_AFTER_MS = 800;

/**
 * Home over a Pane, on a folded phone (round 2): Home slides in from the left over the open Pane,
 * which recedes (WideFrame) with a small edge of it still in view at the right. Tapping that edge,
 * Back, or the edge swipe closes Home and leaves the Pane as it was; picking another row replaces
 * the Pane (`useOpenFromHome`). `over` runs from 0 (closed) to 1 (open). With Reduce Motion on,
 * Home fades in over 120 ms instead of sliding.
 */
export function HomeOver({ over, width, reduced }: { over: SharedValue<number>; width: number; reduced: boolean }) {
  const theme = useTheme();
  const open = useWideLayout(state => state.homeOver);
  const setHomeOver = useWideLayout(state => state.setHomeOver);
  const paneOpen = useWideLayout(state => state.open !== null);
  const mounted = useMountedSoonAfter(paneOpen);
  const homeWidth = Math.max(0, width - GLASS_MOTION.homeOver.peek);
  const column = use(StatusColumnWidth);

  useOwnsBack(open);
  useEffect(() => {
    if (!open) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setHomeOver(false);
      return true;
    });
    return () => subscription.remove();
  }, [open, setHomeOver]);

  const slide = useAnimatedStyle(() => (reduced
    ? { opacity: over.value, transform: [{ translateX: over.value > 0 ? 0 : -width }] }
    : { opacity: 1, transform: [{ translateX: (over.value - 1) * (homeWidth + 24) }] }));

  if (!mounted && !open) return null;
  return (
    <>
      <Animated.View
        testID="home-over"
        pointerEvents={open ? 'auto' : 'none'}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
        accessibilityElementsHidden={!open}
        style={[styles.home, { width: homeWidth, borderTopRightRadius: theme.radius.hero, borderBottomRightRadius: theme.radius.hero, shadowColor: theme.colors.shadow }, pageStyle(theme.colors, true), slide]}
      >
        <OverPane value>
          <ColumnActive value={open}>
            <ScreenFocus value={open}>
              {/* Home stops short of the window's right edge: only the part of the iPhone Duo's status column over it is kept clear, and Settings stays in its bar. */}
              <StatusColumnWidth value={Math.max(0, column - GLASS_MOTION.homeOver.peek)}>
                <ReachesColumn value={false}>
                  <HomeScreen />
                </ReachesColumn>
              </StatusColumnWidth>
            </ScreenFocus>
          </ColumnActive>
        </OverPane>
      </Animated.View>
      {open ? (
        <Pressable
          testID="home-over-edge"
          accessibilityRole="button"
          accessibilityLabel="Back to the Pane"
          onPress={() => setHomeOver(false)}
          style={[styles.edge, { width: GLASS_MOTION.homeOver.peek }]}
        />
      ) : null}
    </>
  );
}

/** True a moment after `wanted` turns true, and false as soon as it turns false. */
function useMountedSoonAfter(wanted: boolean): boolean {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (!wanted) {
      setMounted(false);
      return undefined;
    }
    const timer = setTimeout(() => setMounted(true), MOUNT_AFTER_MS);
    return () => clearTimeout(timer);
  }, [wanted]);
  return mounted;
}

const styles = StyleSheet.create({
  home: {
    position: 'absolute', left: 0, top: 0, bottom: 0, overflow: 'hidden',
    elevation: 12, shadowOpacity: 0.22, shadowRadius: 16, shadowOffset: { width: 2, height: 0 },
  },
  edge: { position: 'absolute', right: 0, top: 0, bottom: 0 },
});
