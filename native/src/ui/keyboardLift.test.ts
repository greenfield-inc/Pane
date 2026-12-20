import { describe, expect, it } from 'vitest';

import { bottomGap, coveredHeight, followedHeight, KEYBOARD_GAP, keyboardCover, liftHeight, listOverhang, rowTaken } from './keyboardLift';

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

describe('an iPhone keyboard\'s height while it moves', () => {
  const OPENING = 1;
  const OPEN = 2;
  const CLOSING = 3;

  it('is the keyboard\'s own frames, not the slightly later announced move', () => {
    expect(followedHeight({ frame: 210, rested: 0, state: OPENING, announced: 150 })).toBe(210);
    expect(followedHeight({ frame: 120, rested: 336, state: CLOSING, announced: 170 })).toBe(120);
  });

  it('is the announced move when the keyboard gives no frames, as the Duo\'s split keyboard has', () => {
    expect(followedHeight({ frame: 0, rested: 0, state: OPENING, announced: 150 })).toBe(150);
    expect(followedHeight({ frame: 0, rested: 0, state: CLOSING, announced: 150 })).toBe(150);
  });

  it('is the settled height once it rests, whatever the last frame said', () => {
    expect(followedHeight({ frame: 80, rested: 80, state: OPEN, announced: 336 })).toBe(336);
  });
});

describe('a chat\'s list while the keyboard moves', () => {
  it('is covered by the keyboard less what the gap under the box gives up', () => {
    expect(coveredHeight(0, 12)).toBe(0);
    expect(coveredHeight(336, 12)).toBe(332);
    expect(coveredHeight(336, null)).toBe(336);
  });

  it('keeps its height at every step, so it is never scrolled to its end again', () => {
    for (const covered of [0, 40, 180, 332]) {
      const shown = 600 - covered;
      expect(shown + listOverhang({ content: 4000, space: 600, covered })).toBe(600);
    }
  });

  it('stays where it is when all of it still fits above the keyboard', () => {
    expect(listOverhang({ content: 200, space: 600, covered: 332 })).toBe(0);
  });

  it('goes up only as far as the keyboard would cover it', () => {
    expect(listOverhang({ content: 400, space: 600, covered: 332 })).toBe(132);
  });

  it('stays put until its space is measured', () => {
    expect(listOverhang({ content: 100, space: 0, covered: 332 })).toBe(0);
  });
});

describe('the bottom row\'s box beside the switch button', () => {
  it('takes the row as the keyboard comes up, and gives it back the same way', () => {
    expect(rowTaken(0)).toBe(0);
    expect(rowTaken(80)).toBe(0.5);
    expect(rowTaken(336)).toBe(1);
  });
});
