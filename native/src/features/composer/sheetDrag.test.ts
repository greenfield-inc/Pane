import { describe, expect, it } from 'vitest';

import { dragOffset, dragScrimOpacity, shouldDismiss } from './sheetDrag';

describe('dragging a composer sheet down', () => {
  it('follows the finger down, and stays put when pulled up', () => {
    expect(dragOffset(120)).toBe(120);
    expect(dragOffset(0)).toBe(0);
    expect(dragOffset(-200)).toBe(0);
  });

  it('closes when let go past a third of its height', () => {
    expect(shouldDismiss({ translationY: 101, velocityY: 0, height: 300 })).toBe(true);
    expect(shouldDismiss({ translationY: 99, velocityY: 0, height: 300 })).toBe(false);
  });

  it('closes on a quick downward flick, however short', () => {
    expect(shouldDismiss({ translationY: 20, velocityY: 900, height: 300 })).toBe(true);
  });

  it('stays open when the finger was moving back up at release', () => {
    expect(shouldDismiss({ translationY: 200, velocityY: -500, height: 300 })).toBe(false);
  });

  it('holds its thresholds at the edge: a third exactly stays, 800 dp/s closes, -200 dp/s still counts as down', () => {
    expect(shouldDismiss({ translationY: 100, velocityY: 0, height: 300 })).toBe(false);
    expect(shouldDismiss({ translationY: 20, velocityY: 800, height: 300 })).toBe(true);
    expect(shouldDismiss({ translationY: 20, velocityY: 799, height: 300 })).toBe(false);
    expect(shouldDismiss({ translationY: 200, velocityY: -200, height: 300 })).toBe(true);
    expect(shouldDismiss({ translationY: 200, velocityY: -201, height: 300 })).toBe(false);
  });

  it('stays open before the sheet has been measured', () => {
    expect(shouldDismiss({ translationY: 50, velocityY: 0, height: 0 })).toBe(false);
  });

  it('fades the scrim out as the sheet leaves', () => {
    expect(dragScrimOpacity(0, 300)).toBe(1);
    expect(dragScrimOpacity(150, 300)).toBe(0.5);
    expect(dragScrimOpacity(300, 300)).toBe(0);
    expect(dragScrimOpacity(450, 300)).toBe(0);
    expect(dragScrimOpacity(10, 0)).toBe(1);
  });
});
