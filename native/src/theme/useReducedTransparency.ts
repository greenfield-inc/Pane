import { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

import { useDisplayPreferences } from './displayPreferences';

/**
 * Whether glass draws solid: Pane's own switch (Settings › Display), or iOS's Reduce Transparency.
 * Android has no such system setting, so there the switch alone decides.
 */
export function useReducedTransparency(): boolean {
  const chosen = useDisplayPreferences(state => state.reduceTransparency);
  const [system, setSystem] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    let live = true;
    void AccessibilityInfo.isReduceTransparencyEnabled().then(enabled => {
      if (live) setSystem(enabled);
    }).catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceTransparencyChanged', setSystem);
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);
  return chosen || system;
}
