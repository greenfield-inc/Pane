import { useRef } from 'react';
import { View, type GestureResponderEvent, type ViewProps } from 'react-native';

/** How far a finger moves before a drag is one, the same as a row's swipe. */
const DRAG = 10;

/**
 * The outer view of a list row: a sideways drag that starts on the row is never a tap on it. The
 * view takes such a touch from the row's Pressable, which ends the press. A swipe does that by
 * itself, but not from the left edge (that is left to the system's Back, which Home hasn't got),
 * nor on a row that has no swipes. Only JavaScript's touch moves over, so Back, the row's swipes
 * and the list's scrolling win as before.
 */
export function RowTouch(props: ViewProps) {
  const start = useRef({ x: 0, y: 0 });
  return (
    <View
      {...props}
      onStartShouldSetResponderCapture={({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
        start.current = { x: pageX, y: pageY };
        return false;
      }}
      onMoveShouldSetResponderCapture={({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
        const across = Math.abs(pageX - start.current.x);
        return across > DRAG && across > Math.abs(pageY - start.current.y);
      }}
    />
  );
}
