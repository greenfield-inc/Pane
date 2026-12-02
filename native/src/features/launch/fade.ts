import { ReduceMotion, type EasingFunction, type WithTimingConfig } from 'react-native-reanimated';

/**
 * A fade's timing. Reanimated finishes any animation on its first frame while the phone's Reduce
 * Motion is on (`ReduceMotion.System`, its default). A fade is the motion Reduce Motion keeps, so
 * without this a short fade turns into a hard cut.
 */
export function fade(duration: number, easing?: EasingFunction): WithTimingConfig {
  return easing ? { duration, easing, reduceMotion: ReduceMotion.Never } : { duration, reduceMotion: ReduceMotion.Never };
}
