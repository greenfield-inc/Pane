import type { GestureResponderEvent } from 'react-native';

/** How far a finger goes before it scrolls rather than taps: what ends React Native's own long press. */
const MOVED_PT = 10;

/**
 * Tells a tap from a short scroll on a message, which keeps its press while the list moves (`messageMenu`).
 * `moved` is read in `onPress`, which runs before `onTouchEnd` clears it, so a screen reader's tap, with no
 * finger down, always counts.
 */
export function fingerMoved() {
  let from: { x: number; y: number } | undefined;
  let moved = false;
  const clear = () => { from = undefined; moved = false; };
  return {
    moved: () => moved,
    touch: {
      onTouchStart: ({ nativeEvent }: GestureResponderEvent) => { from = { x: nativeEvent.pageX, y: nativeEvent.pageY }; moved = false; },
      onTouchMove: ({ nativeEvent }: GestureResponderEvent) => { if (from && Math.hypot(nativeEvent.pageX - from.x, nativeEvent.pageY - from.y) > MOVED_PT) moved = true; },
      onTouchEnd: clear,
      onTouchCancel: clear,
    },
  };
}
