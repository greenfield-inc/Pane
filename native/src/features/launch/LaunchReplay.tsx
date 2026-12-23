import { useEffect, useRef, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useOwnsBack } from '@/features/app/backOwner';
import { launchColors } from '@/theme';

import { fade } from './fade';
import { useLaunch } from './launchStore';
import { LaunchMark } from './LaunchMark';
import { replayPlan, SKIP_FADE_MS } from './replayPlan';

/**
 * Launch D again, over whatever is on screen, when the machine menu's logo is tapped. It never navigates and
 * never touches the launch's startup state; a tap anywhere or Back skips it, and every way out hands
 * the status bar back to the theme.
 */
export function LaunchReplay() {
  const replaying = useLaunch(state => state.replaying);
  return replaying ? <Replay /> : null;
}

function Replay() {
  const reduceMotion = useReducedMotion();
  const setReplayDark = useLaunch(state => state.setReplayDark);
  const endReplay = useLaunch(state => state.endReplay);
  const plan = replayPlan(reduceMotion);
  const shown = useSharedValue(0);
  const [started, setStarted] = useState(plan.markStartsMs === 0);
  const [leaving, setLeaving] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const left = useRef(false);

  const later = (ms: number, run: () => void) => {
    timers.current.push(setTimeout(run, ms));
  };
  const clearTimers = () => {
    for (const timer of timers.current) clearTimeout(timer);
    timers.current = [];
  };

  const leave = (fadeMs: number) => {
    if (left.current) return;
    left.current = true;
    clearTimers();
    setLeaving(true);
    // The status bar turns back with the dark half gone, as onboarding's does.
    later(fadeMs / 2, () => setReplayDark(false));
    shown.value = withTiming(0, fade(fadeMs, Easing.out(Easing.quad)), () => scheduleOnRN(endReplay));
  };

  useEffect(() => {
    shown.value = withTiming(1, fade(plan.fadeInMs, Easing.out(Easing.quad)));
    later(plan.fadeInMs / 2, () => setReplayDark(true));
    if (plan.markStartsMs > 0) later(plan.markStartsMs, () => setStarted(true));
    later(plan.leaveAtMs, () => leave(plan.fadeOutMs));
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      leave(SKIP_FADE_MS);
      return true;
    });
    return () => {
      back.remove();
      clearTimers();
      endReplay();
    };
  }, []);
  // On Home, Back would otherwise leave the app (Android's predictive back) instead of skipping.
  useOwnsBack(true);

  const style = useAnimatedStyle(() => ({ opacity: shown.value }));
  return (
    <Animated.View
      testID="launch-replay"
      pointerEvents={leaving ? 'none' : 'auto'}
      onStartShouldSetResponder={() => true}
      onResponderGrant={() => leave(SKIP_FADE_MS)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, styles.replay, style]}
    >
      <View pointerEvents="none">
        <LaunchMark started={started} />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  replay: { backgroundColor: launchColors.background, alignItems: 'center', justifyContent: 'center' },
});
