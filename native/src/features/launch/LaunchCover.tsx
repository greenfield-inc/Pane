import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { launchColors } from '@/theme';

import { fade } from './fade';
import { useLaunch } from './launchStore';
import { Sheen } from './LaunchMark';
import { MARK_SIZE } from './launchTimeline';
import { PaneMark } from './PaneMark';

/** How long the cover takes to leave over the first screen. */
const LEAVE_MS = 180;
/** A launch still covered this long gets a sheen across the mark, so a slow start reads as alive. */
const SHEEN_AFTER_MS = 600;
const SHEEN_MS = 750;
const SHEEN_EVERY_MS = 1_800;
/** The cover never outstays this, whatever the screen under it does. */
const MAX_COVER_MS = 6_000;

/**
 * The splash screen, drawn by the app: the same dark background and the same mark at the same size,
 * centered in the window. It is on screen from the app's first frame, so the native splash can leave
 * the moment React draws anything (Android holds the app's drawing until then) and no black or blank
 * frame shows between them. It stays until `ready` (the first screen has drawn), then fades, or leaves
 * at once when a screen continues the launch from this frame itself (onboarding's Launch D).
 */
export function LaunchCover({ ready }: { ready: boolean }) {
  const handoff = useLaunch(state => state.handoff);
  const reveal = useLaunch(state => state.reveal);
  const uncover = useLaunch(state => state.uncover);
  const [gone, setGone] = useState(false);
  const shown = useSharedValue(1);
  const sheen = useSharedValue<number | null>(null);
  const splashHidden = useRef(false);
  const leaving = useRef(false);

  // The native splash leaves only once this frame is drawn: a frame after the first layout.
  const onLayout = () => {
    if (splashHidden.current) return;
    splashHidden.current = true;
    requestAnimationFrame(() => {
      SplashScreen.setOptions({ duration: 120, fade: true });
      void SplashScreen.hideAsync().catch(() => undefined);
    });
  };

  useEffect(() => {
    sheen.value = withDelay(
      SHEEN_AFTER_MS,
      withRepeat(withSequence(withTiming(-380, { duration: 0 }), withTiming(900, { duration: SHEEN_MS, easing: Easing.inOut(Easing.cubic) }), withTiming(900, { duration: SHEEN_EVERY_MS - SHEEN_MS })), -1),
    );
    const cap = setTimeout(() => leave(false), MAX_COVER_MS);
    return () => clearTimeout(cap);
  }, []);

  const finish = () => {
    setGone(true);
    uncover();
  };
  const leave = (instant: boolean) => {
    if (leaving.current) return;
    leaving.current = true;
    reveal();
    if (instant) {
      shown.value = 0;
      finish();
      return;
    }
    shown.value = withTiming(0, fade(LEAVE_MS, Easing.out(Easing.quad)), done => {
      if (done) scheduleOnRN(finish);
    });
  };
  useEffect(() => {
    if (ready) leave(handoff);
  }, [ready, handoff]);

  const style = useAnimatedStyle(() => ({ opacity: shown.value }));
  if (gone) return null;
  return (
    <Animated.View
      testID="launch-cover"
      onLayout={onLayout}
      pointerEvents={ready ? 'none' : 'auto'}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, styles.cover, style]}
    >
      <PaneMark size={MARK_SIZE} id="launch-cover" />
      <Animated.View style={styles.mark} pointerEvents="none">
        <Sheen x={sheen} id="launch-cover-sheen" />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  cover: { backgroundColor: launchColors.background, alignItems: 'center', justifyContent: 'center' },
  mark: { position: 'absolute', width: MARK_SIZE, height: MARK_SIZE },
});
