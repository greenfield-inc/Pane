import { describe, expect, it } from 'vitest';

import { completesBack, indicatorProgress } from './edgeBackRule';

describe('the left-edge swipe back', () => {
  it('goes back once the finger has travelled 56 dp from the edge', () => {
    expect(completesBack(56, 0)).toBe(true);
    expect(completesBack(140, 300)).toBe(true);
  });

  it('goes back on a short flick: 20 dp at 600 dp a second', () => {
    expect(completesBack(20, 600)).toBe(true);
    expect(completesBack(32, 1400)).toBe(true);
  });

  it('stays put for a short, slow drag', () => {
    expect(completesBack(55, 0)).toBe(false);
    expect(completesBack(19, 2000)).toBe(false);
    expect(completesBack(30, 599)).toBe(false);
  });

  it('stays put when the finger is heading back to the edge on release', () => {
    expect(completesBack(120, -300)).toBe(false);
    expect(completesBack(120, -201)).toBe(false);
    expect(completesBack(120, -200)).toBe(true);
    // A still finger wobbles a little either way.
    expect(completesBack(120, -40)).toBe(true);
  });

  it('draws the arrow in step with the drag, full at the distance that goes back', () => {
    expect(indicatorProgress(-10)).toBe(0);
    expect(indicatorProgress(0)).toBe(0);
    expect(indicatorProgress(28)).toBe(0.5);
    expect(indicatorProgress(56)).toBe(1);
    expect(indicatorProgress(300)).toBe(1);
  });
});
