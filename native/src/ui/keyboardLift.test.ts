import { describe, expect, it } from 'vitest';

import { bottomGap, KEYBOARD_GAP } from './keyboardLift';

describe('the gap under a screen\'s text box while the keyboard moves', () => {
  it('is the bottom safe area with the keyboard away', () => {
    expect(bottomGap(0, 34)).toBe(34);
  });

  it('is a hair once the keyboard has risen past the safe area', () => {
    expect(bottomGap(34, 34)).toBe(KEYBOARD_GAP);
    expect(bottomGap(320, 34)).toBe(KEYBOARD_GAP);
  });

  it('shrinks in step with the keyboard, so the box never jumps', () => {
    expect(bottomGap(17, 34)).toBe(21);
  });

  it('stays a hair on a phone with no bottom safe area', () => {
    expect(bottomGap(0, 0)).toBe(0);
    expect(bottomGap(300, 0)).toBe(KEYBOARD_GAP);
  });
});
