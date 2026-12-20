import { createContext, use, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Keyboard, PixelRatio, Platform, useWindowDimensions, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { Easing, useAnimatedKeyboard, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useReducedMotion, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnUI } from 'react-native-worklets';

import { keyboardEndNow, listenKeyboardEnd } from '@/features/layout/useKeyboardEnd';

import { bottomGap, coveredHeight, followedHeight, liftHeight, listOverhang, restingGap, rowTaken } from './keyboardLift';

interface KeyboardAvoiderProps {
  /** False while another part of the window owns the keyboard (the docked Home's search). */
  enabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  onLayout?: (event: LayoutChangeEvent) => void;
  children: ReactNode;
}

/** How far the screen around this has risen, and the height its `BottomGap` rests at (null without one). */
const Lift = createContext<{ lift: SharedValue<number>; resting: SharedValue<number | null> } | null>(null);

function useLift() {
  const lift = use(Lift);
  if (!lift) throw new Error('This goes inside a KeyboardAvoider.');
  return lift;
}

/** To a whole pixel: what moves together is then rounded alike, and a list that should keep its size does. */
function toPixel(value: number): number {
  'worklet';
  return Math.round(value * PIXELS) / PIXELS;
}
const PIXELS = PixelRatio.get();

/**
 * A screen that rises and falls with the keyboard, frame by frame on the UI thread, so the keyboard,
 * the box above it and the conversation make one movement. (iOS's `LayoutAnimation` can't: its
 * `keyboard` type runs at an even speed on the new architecture, and it never carries a scroll position.)
 *
 * Android draws edge to edge, which Reanimated detects, so it leaves the window's own padding alone.
 * `useAnimatedKeyboard` is deprecated in favour of react-native-keyboard-controller. That native library
 * is in the build from runtime 1.8 on and nothing uses it yet, so the move can ship over the air: only
 * `useKeyboardHeight` below calls the deprecated hook (also the iPhone Duo's control strip, which rides above the keyboard).
 */
export function KeyboardAvoider({ enabled = true, style, onLayout, children, ...view }: KeyboardAvoiderProps) {
  const height = useKeyboardHeight();
  const window = useWindowDimensions();
  const box = useRef<View>(null);
  // How far the screen's bottom edge sits above the window's: the keyboard covers that much less of it.
  const [above, setAbove] = useState(0);
  const measure = (event: LayoutChangeEvent) => {
    if (Platform.OS === 'ios') box.current?.measureInWindow((_x, y, _width, tall) => setAbove(Math.max(0, window.height - y - tall)));
    onLayout?.(event);
  };
  const lift = useDerivedValue(() => (enabled ? toPixel(Math.max(0, height.value - above)) : 0));
  const resting = useSharedValue<number | null>(null);
  const rise = useAnimatedStyle(() => ({ paddingBottom: lift.value }));
  return <Lift value={{ lift, resting }}><Animated.View ref={box} {...view} onLayout={measure} style={[style, rise]}>{children}</Animated.View></Lift>;
}

/** The space under a screen's last row: the bottom safe area, or a hair above the keyboard while it is up. `low` sits the row lower on an iPhone (`restingGap`). Goes last in a `KeyboardAvoider`. */
export function BottomGap({ low = false }: { low?: boolean }) {
  const insets = useSafeAreaInsets();
  const { lift, resting } = useLift();
  const rest = toPixel(restingGap(insets, low, Platform.OS));
  useEffect(() => {
    resting.value = rest;
    return () => {
      resting.value = null;
    };
  }, [resting, rest]);
  const gap = useAnimatedStyle(() => ({ height: toPixel(bottomGap(lift.value, rest)) }));
  return <Animated.View style={gap} />;
}

/** A chat's list, which keeps its size and place while the keyboard moves (`listOverhang`). `content` is the height of all its rows. */
export function KeyboardList({ content, children }: { content: SharedValue<number>; children: ReactNode }) {
  const { lift, resting } = useLift();
  const covered = useDerivedValue(() => toPixel(coveredHeight(lift.value, resting.value)));
  const space = useSharedValue(0);
  const reach = useAnimatedStyle(() => ({ top: -listOverhang({ content: content.value, space: space.value, covered: covered.value }) }));
  return (
    <View
      style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
      onLayout={({ nativeEvent: { layout } }) => scheduleOnUI(tall => {
        'worklet';
        // Not while the keyboard moves: this height is then a frame or two old.
        if (space.value === 0 || covered.value === 0) space.value = tall + covered.value;
      }, layout.height)}
    >
      <Animated.View style={[{ position: 'absolute', left: 0, right: 0, bottom: 0 }, reach]}>{children}</Animated.View>
    </View>
  );
}

/** The left padding of a bottom row's box: `beside` the switch button, and `alone` once the keyboard is up. */
export function useRowPadding(beside: number, alone: number) {
  const { lift } = useLift();
  return useAnimatedStyle(() => ({ paddingLeft: beside + (alone - beside) * rowTaken(lift.value) }));
}

/** Fades the switch button as the box takes its place. */
export function useRowFade() {
  const { lift } = useLift();
  return useAnimatedStyle(() => ({ opacity: 1 - rowTaken(lift.value) }));
}

/** The keyboard's height, frame by frame, and zero whenever the keyboard is really down. */
export const useKeyboardHeight = Platform.OS === 'android' ? useAndroidKeyboardHeight : useIosKeyboardHeight;

function useIosKeyboardHeight(): SharedValue<number> {
  const keyboard = useAnimatedKeyboard();
  const announced = useSharedValue(keyboardEndNow());
  useEffect(() => listenKeyboardEnd(end => {
    announced.value = withTiming(end, KEYBOARD_MOTION);
  }), [announced]);
  const rested = useSharedValue(0);
  useAnimatedReaction(() => ({ state: keyboard.state.value, height: keyboard.height.value }), ({ state, height }) => {
    if (state !== KEYBOARD_OPENING && state !== KEYBOARD_CLOSING) rested.value = height;
  });
  const reduceMotion = useReducedMotion();
  return useDerivedValue(() => (reduceMotion ? announced.value : followedHeight({ frame: keyboard.height.value, rested: rested.value, state: keyboard.state.value, announced: announced.value })));
}

/** Close to the keyboard's own curve on iOS. With Reduce Motion on, Reanimated goes straight to the end. */
const KEYBOARD_MOTION = { duration: 380, easing: Easing.bezier(0.38, 0.7, 0.125, 1) };

/**
 * Reanimated
 * alone keeps the last height when Android takes the keyboard away without animating it (a fold
 * that restarts the screen with the keyboard up, for one), which left the screen lifted over an
 * empty band. React Native's own report of the keyboard settles it (`liftHeight`).
 */
function useAndroidKeyboardHeight(): SharedValue<number> {
  const keyboard = useAnimatedKeyboard();
  const reportedHidden = useSharedValue(!Keyboard.isVisible());
  useEffect(() => {
    const settle = () => {
      reportedHidden.value = !Keyboard.isVisible();
    };
    // A screen the restart remounts, and a return to the app, read it again.
    settle();
    const show = Keyboard.addListener('keyboardDidShow', settle);
    const hide = Keyboard.addListener('keyboardDidHide', settle);
    const app = AppState.addEventListener('change', state => {
      if (state === 'active') settle();
    });
    return () => {
      show.remove();
      hide.remove();
      app.remove();
    };
  }, [reportedHidden]);
  // The keyboard starts to open before React Native reports it shown: follow it from its first frame.
  useAnimatedReaction(() => keyboard.state.value, state => {
    if (state === KEYBOARD_OPENING) reportedHidden.value = false;
  });
  return useDerivedValue(() => liftHeight({ height: keyboard.height.value, state: keyboard.state.value, reportedHidden: reportedHidden.value }));
}

/** Reanimated's `KeyboardState`. */
const KEYBOARD_OPENING = 1;
const KEYBOARD_CLOSING = 3;
