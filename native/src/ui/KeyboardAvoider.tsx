import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Keyboard, LayoutAnimation, Platform, useWindowDimensions, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedKeyboard, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useKeyboardEnd } from '@/features/layout/useKeyboardEnd';

import { bottomGap, KEYBOARD_GAP, liftHeight, restingGap } from './keyboardLift';

interface KeyboardAvoiderProps {
  /** False while another part of the window owns the keyboard (the docked Home's search). */
  enabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  onLayout?: (event: LayoutChangeEvent) => void;
  children: ReactNode;
}

/**
 * A screen that rises with the keyboard, the way each platform moves it.
 *
 * iPhone: iOS announces the keyboard before it moves, so the screen and the keyboard travel together.
 * The height is `useKeyboardEnd`'s: it reads the keyboard's height as well as its top edge, and again
 * once the keyboard has settled, so an announcement that places the keyboard wrongly still lifts the screen.
 *
 * Android: Android announces the keyboard only once it has stopped, so that view moves the screen
 * in one jump afterwards. Here the screen follows the keyboard's own animation frame by frame, on
 * the UI thread. The app draws edge to edge, which Reanimated detects, so it leaves the window's
 * own padding alone. `useAnimatedKeyboard` is deprecated in favour of react-native-keyboard-controller.
 * That native library is in the build from runtime 1.8 on and nothing uses it yet, so the move can
 * ship over the air: only `useKeyboardHeight` below calls the deprecated hook (also the iPhone Duo's
 * control strip, which rides above the keyboard).
 */
export const KeyboardAvoider = Platform.OS === 'android' ? AndroidKeyboardAvoider : IosKeyboardAvoider;

/** The space under a screen's last row: the bottom safe area, or a hair above the keyboard while it is up. `low` sits the row lower on an iPhone (`restingGap`). Goes last in a `KeyboardAvoider`. */
export const BottomGap = Platform.OS === 'android' ? AndroidBottomGap : IosBottomGap;

/** The keyboard's own curve and length on iOS. */
const KEYBOARD_MOTION = LayoutAnimation.create(250, LayoutAnimation.Types.keyboard, LayoutAnimation.Properties.scaleY);

function IosKeyboardAvoider({ enabled = true, style, onLayout, children, ...view }: KeyboardAvoiderProps) {
  const end = useKeyboardEnd();
  const window = useWindowDimensions();
  const box = useRef<View>(null);
  // How far the screen's bottom edge sits above the window's: the keyboard covers that much less of it.
  const [above, setAbove] = useState(0);
  useEffect(() => {
    // The padding moves with the keyboard, as each announcement of it is applied.
    const move = () => LayoutAnimation.configureNext(KEYBOARD_MOTION);
    const show = Keyboard.addListener('keyboardWillShow', move);
    const hide = Keyboard.addListener('keyboardWillHide', move);
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const measure = (event: LayoutChangeEvent) => {
    box.current?.measureInWindow((_x, y, _width, height) => setAbove(Math.max(0, window.height - y - height)));
    onLayout?.(event);
  };
  const lift = enabled ? Math.max(0, end - above) : 0;
  return <View ref={box} {...view} onLayout={measure} style={[style, { paddingBottom: lift }]}>{children}</View>;
}

/**
 * The keyboard's height, frame by frame, and zero whenever the keyboard is really down. Reanimated
 * alone keeps the last height when Android takes the keyboard away without animating it (a fold
 * that restarts the screen with the keyboard up, for one), which left the screen lifted over an
 * empty band. React Native's own report of the keyboard settles it (`liftHeight`).
 */
export function useKeyboardHeight(): SharedValue<number> {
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

/** Reanimated's `KeyboardState.OPENING`. */
const KEYBOARD_OPENING = 1;

function AndroidKeyboardAvoider({ enabled = true, style, children, ...view }: KeyboardAvoiderProps) {
  const height = useKeyboardHeight();
  const lift = useAnimatedStyle(() => ({ paddingBottom: enabled ? height.value : 0 }));
  return <Animated.View {...view} style={[style, lift]}>{children}</Animated.View>;
}

function AndroidBottomGap(_props: { low?: boolean }) {
  const insets = useSafeAreaInsets();
  const height = useKeyboardHeight();
  const gap = useAnimatedStyle(() => ({ height: bottomGap(height.value, insets.bottom) }));
  return <Animated.View style={gap} />;
}

function IosBottomGap({ low = false }: { low?: boolean }) {
  const insets = useSafeAreaInsets();
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardWillShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener('keyboardWillHide', () => setKeyboardVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return <View style={{ height: keyboardVisible ? KEYBOARD_GAP : restingGap(insets.bottom, low, Platform.OS) }} />;
}
