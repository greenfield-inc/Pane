import { useEffect } from 'react';

/**
 * Screens that answer Android's Back themselves (close a viewer, say) without a navigator knowing.
 * While any is active the app must keep Back, even on the first screen: see `AndroidChrome`.
 */
let owners = 0;
const listeners = new Set<() => void>();

/** Marks one more thing that takes Back; call the result when it no longer does. */
export function ownBack(): () => void {
  owners += 1;
  notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    owners -= 1;
    notify();
  };
}

export function backIsOwned(): boolean {
  return owners > 0;
}

/**
 * For an owner's own handler: true when something else takes Back too. Listeners run newest first,
 * so an owner that registered after a viewer opened returns false to let the viewer close first.
 */
export function othersOwnBack(): boolean {
  return owners > 1;
}

export function onBackOwnersChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * True when Back would leave the app, so Android may answer the gesture itself and show the home
 * screen behind the app: nothing to go back to, and nothing of the app's own to close first.
 */
export function backLeavesApp(canGoBack: boolean, owned: boolean): boolean {
  return !canGoBack && !owned;
}

/** For a screen with its own `hardwareBackPress` handler that returns true: pass whether it is live. */
export function useOwnsBack(active: boolean): void {
  useEffect(() => (active ? ownBack() : undefined), [active]);
}

function notify(): void {
  for (const listener of listeners) listener();
}
