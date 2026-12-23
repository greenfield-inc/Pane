import type { GestureResponderEvent } from 'react-native';
import { describe, expect, it } from 'vitest';

import { fingerMoved } from './fingerMoved';

// SAFETY: fingerMoved reads only pageX and pageY.
const at = (pageX: number, pageY: number) => ({ nativeEvent: { pageX, pageY } }) as GestureResponderEvent;

describe('a press on a message', () => {
  it.each([
    ['a still finger', [], false],
    ['a finger that trembles', [[104, 196], [97, 203]], false],
    ['a short scroll', [[100, 190], [100, 175]], true],
    ['a scroll away and back', [[100, 100], [100, 200]], true],
    ['a sideways swipe', [[160, 200]], true],
  ] as const)('%s', (_, moves, moved) => {
    const finger = fingerMoved();
    finger.touch.onTouchStart(at(100, 200));
    for (const [x, y] of moves) finger.touch.onTouchMove(at(x, y));
    expect(finger.moved()).toBe(moved);
    // The next press, or a screen reader's tap with no finger down, starts fresh.
    finger.touch.onTouchEnd();
    expect(finger.moved()).toBe(false);
  });
});
