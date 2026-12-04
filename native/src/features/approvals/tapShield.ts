import { cancelAnimation, ReduceMotion, withDelay, withTiming, type SharedValue } from 'react-native-reanimated';

import { PARKED_X } from './approvalDeckMotion';

/**
 * Covers the deck with the tap shield now and parks it off the deck after `ms`, so a tap in that
 * moment reaches no card on its way out. `ReduceMotion.Never` on both: Reanimated's default skips
 * a delay while Reduce Motion is on, which would drop the shield on its first frame.
 */
export function raiseShield(x: SharedValue<number>, ms: number): void {
  'worklet';
  cancelAnimation(x);
  x.value = 0;
  x.value = withDelay(ms, withTiming(PARKED_X, { duration: 0, reduceMotion: ReduceMotion.Never }), ReduceMotion.Never);
}
