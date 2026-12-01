import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedKeyboard, useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { bottomGap } from './keyboardLift';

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
 * own padding alone. `useAnimatedKeyboard` is deprecated in favour of react-native-keyboard-controller,
 * a native library: moving to it needs a store build, and only this file changes.
 */
export const KeyboardAvoider = Platform.OS === 'android' ? AndroidKeyboardAvoider : IosKeyboardAvoider;

/** The space under a screen's text box: the bottom safe area, or a hair above the keyboard. Goes last in a `KeyboardAvoider`. */
export const KeyboardBottomGap = Platform.OS === 'android' ? AndroidBottomGap : null;

function IosKeyboardAvoider({ enabled = true, children, ...view }: KeyboardAvoiderProps) {
  return <KeyboardAvoidingView behavior="padding" enabled={enabled} {...view}>{children}</KeyboardAvoidingView>;
}

function AndroidKeyboardAvoider({ enabled = true, style, children, ...view }: KeyboardAvoiderProps) {
  const keyboard = useAnimatedKeyboard();
  const lift = useAnimatedStyle(() => ({ paddingBottom: enabled ? keyboard.height.value : 0 }));
  return <Animated.View {...view} style={[style, lift]}>{children}</Animated.View>;
}

function AndroidBottomGap() {
  const insets = useSafeAreaInsets();
  const keyboard = useAnimatedKeyboard();
  const gap = useAnimatedStyle(() => ({ height: bottomGap(keyboard.height.value, insets.bottom) }));
  return <Animated.View style={gap} />;
}
