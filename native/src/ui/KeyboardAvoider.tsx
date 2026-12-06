import { useEffect, useState, type ReactNode } from 'react';
import { AppState, Keyboard, KeyboardAvoidingView, Platform, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedKeyboard, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { bottomGap, KEYBOARD_GAP, liftHeight } from './keyboardLift';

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
 * iPhone: React Native's own view. iOS announces the keyboard before it moves, so the screen and
 * the keyboard travel together.
 *
 * Android: Android announces the keyboard only once it has stopped, so that view moves the screen
 * in one jump afterwards. Here the screen follows the keyboard's own animation frame by frame, on
 * the UI thread. The app draws edge to edge, which Reanimated detects, so it leaves the window's
 * own padding alone. `useAnimatedKeyboard` is deprecated in favour of react-native-keyboard-controller.
 * That native library is in the build from runtime 1.8 on and nothing uses it yet, so the move can
 * ship over the air: only `useKeyboardHeight` below calls the deprecated hook (Home's search bar
 * reads the height through that hook too).
 */
export const KeyboardAvoider = Platform.OS === 'android' ? AndroidKeyboardAvoider : IosKeyboardAvoider;

/** The space under a screen's last row: the bottom safe area, or a hair above the keyboard while it is up. Goes last in a `KeyboardAvoider`. */
export const BottomGap = Platform.OS === 'android' ? AndroidBottomGap : IosBottomGap;

function IosKeyboardAvoider({ enabled = true, children, ...view }: KeyboardAvoiderProps) {
  return <KeyboardAvoidingView behavior="padding" enabled={enabled} {...view}>{children}</KeyboardAvoidingView>;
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
  // iPhone announces every keyboard move, so its height needs no settling and is passed through.
  return useDerivedValue(() => (ANDROID ? liftHeight({ height: keyboard.height.value, state: keyboard.state.value, reportedHidden: reportedHidden.value }) : keyboard.height.value));
}

/** Reanimated's `KeyboardState.OPENING`. */
const KEYBOARD_OPENING = 1;
const ANDROID = Platform.OS === 'android';

function AndroidKeyboardAvoider({ enabled = true, style, children, ...view }: KeyboardAvoiderProps) {
  const height = useKeyboardHeight();
  const lift = useAnimatedStyle(() => ({ paddingBottom: enabled ? height.value : 0 }));
  return <Animated.View {...view} style={[style, lift]}>{children}</Animated.View>;
}

function AndroidBottomGap() {
  const insets = useSafeAreaInsets();
  const height = useKeyboardHeight();
  const gap = useAnimatedStyle(() => ({ height: bottomGap(height.value, insets.bottom) }));
  return <Animated.View style={gap} />;
}

function IosBottomGap() {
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
  return <View style={{ height: keyboardVisible ? KEYBOARD_GAP : insets.bottom }} />;
}
