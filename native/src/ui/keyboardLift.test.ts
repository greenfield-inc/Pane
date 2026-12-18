import { describe, expect, it } from 'vitest';

import { bottomGap, KEYBOARD_GAP, keyboardCover, liftHeight } from './keyboardLift';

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

  it('is the safe area itself when that is smaller than a hair, and a hair once the keyboard is up', () => {
    expect(bottomGap(0, 4)).toBe(4);
    expect(bottomGap(2, 4)).toBe(KEYBOARD_GAP);
  });

  it('stays a hair on a phone with no bottom safe area', () => {
    expect(bottomGap(0, 0)).toBe(0);
    expect(bottomGap(300, 0)).toBe(KEYBOARD_GAP);
  });
});

describe('how far a screen is lifted for the keyboard', () => {
  // Reanimated's keyboard states.
  const OPENING = 1;
  const OPEN = 2;
  const CLOSING = 3;
  const CLOSED = 4;

  it('follows the keyboard while it opens, before Android reports it shown', () => {
    expect(liftHeight({ height: 120, state: OPENING, reportedHidden: true })).toBe(120);
  });

  it('is the height of the keyboard while it is up', () => {
    expect(liftHeight({ height: 332, state: OPEN, reportedHidden: false })).toBe(332);
  });

  it('follows the keyboard down while it closes, though Android already reports it hidden', () => {
    expect(liftHeight({ height: 200, state: CLOSING, reportedHidden: true })).toBe(200);
  });

  it('is nothing once the keyboard is down', () => {
    expect(liftHeight({ height: 0, state: CLOSED, reportedHidden: true })).toBe(0);
  });

  it('drops a height left behind when the keyboard went without its animation, as in a fold', () => {
    expect(liftHeight({ height: 332, state: OPEN, reportedHidden: true })).toBe(0);
  });

  it('never lifts below the bottom edge', () => {
    expect(liftHeight({ height: -4, state: OPEN, reportedHidden: false })).toBe(0);
  });
});

describe('keyboardCover', () => {
  it('reads a docked keyboard from its frame', () => {
    // An iPhone 17 upright: an 874 pt window, the keyboard 332 pt tall from y = 542.
    expect(keyboardCover({ height: 332, screenY: 542 }, 874)).toBe(332);
  });

  it('reads a keyboard whose height came through as 0 from its top edge', () => {
    expect(keyboardCover({ height: 0, screenY: 500 }, 669)).toBe(169);
  });

  it('never covers the whole window when the top edge reads 0 (Prefer Cross-Fade Transitions)', () => {
    expect(keyboardCover({ height: 332, screenY: 0 }, 874)).toBe(332);
    expect(keyboardCover({ height: 0, screenY: 0 }, 874)).toBe(1);
    expect(keyboardCover({ height: 874, screenY: 0 }, 874)).toBe(1);
  });

  it('reads a keyboard that is up with no frame as up', () => {
    expect(keyboardCover(undefined, 874)).toBe(1);
  });
});
