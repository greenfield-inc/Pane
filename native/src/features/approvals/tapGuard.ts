import { createContext, use, useCallback, useLayoutEffect, useRef } from 'react';

/** How long answers ignore a tap after what is under the finger may have changed: a second tap aimed at what was there. */
const SETTLE_MS = 500;

/** Whether what is on screen has stood still long enough to answer. Without a list around it, it always has. */
export const TapGuard = createContext<() => boolean>(() => true);

/**
 * Guards the answer buttons under it (`<TapGuard value={…}>`). `arrangement` names everything that
 * says where they are and what they answer: a row that came, left, moved or changed version changes it.
 */
export function useTapGuard(arrangement: string): () => boolean {
  const changedAt = useRef(-Infinity);
  useLayoutEffect(() => { changedAt.current = performance.now(); }, [arrangement]);
  return useCallback(() => performance.now() - changedAt.current >= SETTLE_MS, []);
}

/**
 * A button that answers. The moment the finger lands decides. A screen reader or a controller
 * activates the button it has chosen, not a place on the screen, so it has no such moment and always goes through.
 */
export function useGuardedPress(onPress: () => void): { onPressIn: () => void; onPress: () => void } {
  const settled = use(TapGuard);
  const early = useRef(false);
  return {
    onPressIn: () => { early.current = !settled(); },
    onPress: () => {
      const ignored = early.current;
      early.current = false;
      if (!ignored) onPress();
    },
  };
}
