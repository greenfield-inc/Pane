import { useEffect, useState } from 'react';
import { AppState, Dimensions, Keyboard, type KeyboardMetrics } from 'react-native';

import { keyboardCover } from '@/ui/keyboardLift';

function covered(frame: KeyboardMetrics | undefined): number {
  return keyboardCover(frame, Dimensions.get('window').height);
}

/** The height the keyboard is at now, or on its way to once it has said so. */
export function keyboardEndNow(): number {
  return Keyboard.isVisible() ? covered(Keyboard.metrics()) : 0;
}

/** Tells `onEnd` the height the keyboard is on its way to: 0 as it starts down. Returns how to stop. */
export function listenKeyboardEnd(onEnd: (end: number) => void): () => void {
  // iOS says where the keyboard is going before it moves, and again when its height changes (the bar of suggestions).
  const show = Keyboard.addListener('keyboardWillShow', event => onEnd(covered(event.endCoordinates)));
  const hide = Keyboard.addListener('keyboardWillHide', () => onEnd(0));
  // Another app's keyboard can announce itself here and never say it left: what is true once it has
  // settled, and when the app comes back to the front, wins.
  const settled = () => onEnd(keyboardEndNow());
  const shown = Keyboard.addListener('keyboardDidShow', settled);
  const hidden = Keyboard.addListener('keyboardDidHide', () => onEnd(0));
  const active = AppState.addEventListener('change', state => {
    if (state === 'active') settled();
  });
  // A keyboard that left after the screen read it and before it listened (a fold rebuilds the screen) says nothing more.
  settled();
  return () => {
    show.remove();
    hide.remove();
    shown.remove();
    hidden.remove();
    active.remove();
  };
}

/** The height the keyboard is at or on its way to, and 0 while it is down or on its way down. */
export function useKeyboardEnd(): number {
  const [end, setEnd] = useState(keyboardEndNow);
  useEffect(() => listenKeyboardEnd(setEnd), []);
  return end;
}
