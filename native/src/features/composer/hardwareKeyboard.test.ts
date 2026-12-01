import { describe, expect, it } from 'vitest';

import { HARDWARE_KEYBOARD_WAIT_MS, hardwareKeyboardLikely } from './hardwareKeyboard';

describe('telling a hardware keyboard from the on-screen one', () => {
  const settled = HARDWARE_KEYBOARD_WAIT_MS;

  it('assumes the on-screen keyboard until a focused box has gone a moment without one', () => {
    expect(hardwareKeyboardLikely({ focused: true, keyboardHeight: 0, sinceChangeMs: 0 })).toBe(false);
    expect(hardwareKeyboardLikely({ focused: true, keyboardHeight: 0, sinceChangeMs: settled - 1 })).toBe(false);
    expect(hardwareKeyboardLikely({ focused: true, keyboardHeight: 0, sinceChangeMs: settled })).toBe(true);
  });

  it('never says so while the on-screen keyboard is up, or the box is not focused', () => {
    expect(hardwareKeyboardLikely({ focused: true, keyboardHeight: 291, sinceChangeMs: settled * 10 })).toBe(false);
    expect(hardwareKeyboardLikely({ focused: false, keyboardHeight: 0, sinceChangeMs: settled * 10 })).toBe(false);
  });

  it('counts the short bar an iPhone shows above a hardware keyboard as no keyboard', () => {
    expect(hardwareKeyboardLikely({ focused: true, keyboardHeight: 55, sinceChangeMs: settled })).toBe(true);
  });
});
