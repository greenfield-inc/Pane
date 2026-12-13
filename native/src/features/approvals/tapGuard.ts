import { createContext, use, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { AccessibilityInfo } from 'react-native';

/** How long answers ignore a tap after what is under the finger may have changed: a second tap aimed at what was there. */
const SETTLE_MS = 500;

/**
 * When what is on screen last changed, or null until it has stood still long enough to answer.
 * Without a list around it, nothing changes.
 */
export const TapGuard = createContext<() => number | null>(() => 0);

/**
 * Guards the answer buttons under it (`<TapGuard value={…}>`). `arrangement` names everything that
 * says where they are and what they answer: a row that came, left, moved or was reworded changes it.
 * A screen reader's user picks a button, not a spot on the screen, so with one on there is no wait.
 */
export function useTapGuard(arrangement: string): () => number | null {
  const changedAt = useRef(-Infinity);
  const spoken = useRef(false);
  useLayoutEffect(() => { changedAt.current = performance.now(); }, [arrangement]);
  useEffect(() => {
    const hear = (on: boolean) => { spoken.current = on; };
    const changes = AccessibilityInfo.addEventListener('screenReaderChanged', hear);
    void AccessibilityInfo.isScreenReaderEnabled().then(hear);
    return () => changes.remove();
  }, []);
  return useCallback(() => (spoken.current || performance.now() - changedAt.current >= SETTLE_MS ? changedAt.current : null), []);
}

/**
 * A button that answers. The finger must land on something that has stood still, and lift before it
 * changes: the handler that runs is the newest one, and would answer what the person hasn't read.
 * VoiceOver taps like a finger. A controller, or a reader that presses without a touch, always goes through.
 * `guard`: what watches this button, when it isn't the list around it.
 */
export function useGuardedPress(onPress: () => void, guard?: () => number | null): { onPressIn: () => void; onPressOut: () => void; onPress: () => void } {
  const around = use(TapGuard);
  const stoodSince = guard ?? around;
  const landed = useRef<{ on: number | null } | null>(null);
  return {
    onPressIn: () => { landed.current = { on: stoodSince() }; },
    // A touch that became a scroll never presses: forgotten, so it can't speak for a later activation that
    // has no touch. One step later, since an ordinary lift also comes here, just before its press.
    onPressOut: () => {
      const touch = landed.current;
      setTimeout(() => { if (landed.current === touch) landed.current = null; }, 0);
    },
    onPress: () => {
      const touch = landed.current;
      landed.current = null;
      if (touch && (touch.on === null || touch.on !== stoodSince())) return;
      onPress();
    },
  };
}
