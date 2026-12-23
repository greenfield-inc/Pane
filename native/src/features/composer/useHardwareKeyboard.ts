import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

import { HARDWARE_KEYBOARD_WAIT_MS, returnSends } from './hardwareKeyboard';
import { useReturnSends } from './returnSendsPreference';

/**
 * For a multi-line message box: whether Return should send. Only with the person's setting on
 * (`returnSendsPreference`) and no on-screen keyboard up, which is how a hardware keyboard looks
 * (Shift+Return still adds a line on Android). Otherwise Return adds a line. Spread `inputProps`
 * on the box.
 */
export function useHardwareKeyboard(): { hardware: boolean; inputProps: { onFocus: () => void; onBlur: () => void } } {
  const enabled = useReturnSends(state => state.enabled);
  const [focused, setFocused] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  // Set once the box has stayed focused with no on-screen keyboard for the wait.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', event => setKeyboardHeight(event.endCoordinates.height));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboardHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  useEffect(() => {
    setSettled(false);
    if (!focused) return;
    const timer = setTimeout(() => setSettled(true), HARDWARE_KEYBOARD_WAIT_MS);
    return () => clearTimeout(timer);
  }, [focused, keyboardHeight]);
  return {
    hardware: returnSends({ enabled, focused, keyboardHeight, sinceChangeMs: settled ? HARDWARE_KEYBOARD_WAIT_MS : 0 }),
    inputProps: { onFocus: () => setFocused(true), onBlur: () => setFocused(false) },
  };
}
