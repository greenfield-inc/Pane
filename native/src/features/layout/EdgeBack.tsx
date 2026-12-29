import * as Haptics from 'expo-haptics';
import { useNavigationContainerRef } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { DeviceEventEmitter, Platform, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useTheme } from '@/theme';
import { Icon } from '@/ui';

import { usePageFull } from '../browser/pageFull';
import { completesBack, EDGE_WIDTH, indicatorProgress } from './edgeBackRule';

/** The arrow's circle, and how far past the edge it rests when fully out. */
const ARROW_SIZE = 36;
const ARROW_REST = 10;
/** Rightward travel that claims the touch. Android's own slop is 8 dp, so a sideways list under the strip yields. */
const CLAIM_AFTER = 8;
/** A drag this far up or down is a scroll, not a swipe back. */
const VERTICAL_LIMIT = 16;

/**
 * Swipe right from the window's left edge to go back, on Android. With gesture navigation the
 * system takes that edge first and cancels the touch here, so only one of them ever goes back;
 * with 3-button navigation this is the only edge swipe there is. It does what the Back button
 * does, on any screen or sheet with something under it: the first screen beside the docked Home,
 * which has no back arrow, included. iPhone has its own swipe back.
 */
export function EdgeBack({ children }: { children: ReactNode }) {
  if (Platform.OS !== 'android') return children;
  return <AndroidEdgeBack>{children}</AndroidEdgeBack>;
}

function AndroidEdgeBack({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const navigation = useNavigationContainerRef();
  const [canGoBack, setCanGoBack] = useState(false);
  const pageFull = usePageFull(state => state.panelId !== null);
  useEffect(() => {
    const note = () => setCanGoBack(navigation.isReady() && navigation.canGoBack());
    note();
    return navigation.addListener('state', note);
  }, [navigation]);

  const pull = useSharedValue(0);
  const touchY = useSharedValue(0);
  const goBack = () => {
    // Read again at release: a Back that nothing handles closes the app.
    if (!navigation.isReady() || !navigation.canGoBack()) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    pressBack();
  };

  const pan = Gesture.Pan()
    .enabled(canGoBack && !pageFull)
    .maxPointers(1)
    .hitSlop({ left: 0, width: EDGE_WIDTH })
    .activeOffsetX(CLAIM_AFTER)
    .failOffsetY([-VERTICAL_LIMIT, VERTICAL_LIMIT])
    .onStart(event => {
      touchY.value = event.absoluteY;
      pull.value = 0;
    })
    .onUpdate(event => {
      pull.value = event.translationX;
    })
    .onEnd((event, success) => {
      // A touch the system took for its own back gesture ends cancelled, and goes back there.
      if (success && completesBack(event.translationX, event.velocityX)) scheduleOnRN(goBack);
    })
    .onFinalize(() => {
      pull.value = withTiming(0, { duration: 140 });
    });

  const arrowStyle = useAnimatedStyle(() => {
    const progress = indicatorProgress(pull.value);
    return {
      opacity: progress,
      transform: [
        { translateY: touchY.value - ARROW_SIZE / 2 },
        { translateX: -ARROW_SIZE + progress * (ARROW_SIZE + ARROW_REST) },
        { scale: 0.7 + 0.3 * progress },
      ],
    };
  });

  return (
    <GestureDetector gesture={pan}>
      <View testID="edge-back" collapsable={false} style={styles.fill}>
        {children}
        <Animated.View
          pointerEvents="none"
          style={[styles.arrow, { backgroundColor: theme.colors.surfaceRaised, borderColor: theme.colors.border }, arrowStyle]}
        >
          <Icon ios="chevron.left" android="arrow_back" size={18} color={theme.colors.text} />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

/**
 * Presses Android's Back for the app: React Native hears the system button as this event, so every
 * Back listener runs in its usual order (a chat closes its open file, a sheet closes, the stack pops).
 */
function pressBack() {
  DeviceEventEmitter.emit('hardwareBackPress');
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  arrow: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: ARROW_SIZE,
    height: ARROW_SIZE,
    borderRadius: ARROW_SIZE / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
