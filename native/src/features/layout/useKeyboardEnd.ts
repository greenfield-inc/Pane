import { useEffect, useState } from 'react';
import { AppState, Dimensions, Keyboard, type KeyboardMetrics } from 'react-native';

import { keyboardCover } from '@/ui/keyboardLift';

function covered(frame: KeyboardMetrics | undefined): number {
  return keyboardCover(frame, Dimensions.get('window').height);
}

/** The height the keyboard is at or on its way to, and 0 while it is down or on its way down. */
export function useKeyboardEnd(): number {
  const [end, setEnd] = useState(() => (Keyboard.isVisible() ? covered(Keyboard.metrics()) : 0));
  useEffect(() => {
    // iOS says where the keyboard is going before it moves, and again when its height changes (the bar of suggestions).
    const show = Keyboard.addListener('keyboardWillShow', event => setEnd(covered(event.endCoordinates)));
    const hide = Keyboard.addListener('keyboardWillHide', () => setEnd(0));
    // Another app's keyboard can announce itself here and never say it left: what is true once it has
    // settled, and when the app comes back to the front, wins.
    const settled = () => setEnd(Keyboard.isVisible() ? covered(Keyboard.metrics()) : 0);
    const shown = Keyboard.addListener('keyboardDidShow', settled);
    const hidden = Keyboard.addListener('keyboardDidHide', () => setEnd(0));
    const active = AppState.addEventListener('change', state => {
      if (state === 'active') settled();
    });
    return () => {
      show.remove();
      hide.remove();
      shown.remove();
      hidden.remove();
      active.remove();
    };
  }, []);
  return end;
}
