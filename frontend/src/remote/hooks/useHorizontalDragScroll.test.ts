import { describe, expect, it } from 'vitest';
import {
  dragPassedThreshold,
  horizontalScrollFromDrag,
  HORIZONTAL_DRAG_THRESHOLD_PX,
  pointerDragsHorizontally,
} from './useHorizontalDragScroll';

describe('horizontalScrollFromDrag', () => {
  it('scrolls left when the pointer moves right', () => {
    expect(horizontalScrollFromDrag(40, 100, 130)).toBe(10);
  });

  it('scrolls right when the pointer moves left', () => {
    expect(horizontalScrollFromDrag(10, 100, 70)).toBe(40);
  });
});

describe('dragPassedThreshold', () => {
  it('ignores jitter below the threshold', () => {
    expect(dragPassedThreshold(100, 100 + HORIZONTAL_DRAG_THRESHOLD_PX - 1)).toBe(false);
  });

  it('starts a drag once the pointer has moved far enough', () => {
    expect(dragPassedThreshold(100, 100 - HORIZONTAL_DRAG_THRESHOLD_PX)).toBe(true);
  });
});

describe('pointerDragsHorizontally', () => {
  it('lets a finger use native overflow pan', () => {
    expect(pointerDragsHorizontally('touch')).toBe(false);
  });

  it('lets a mouse drag the strip', () => {
    expect(pointerDragsHorizontally('mouse')).toBe(true);
  });
});
