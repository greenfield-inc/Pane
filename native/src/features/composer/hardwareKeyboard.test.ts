import { describe, expect, it } from 'vitest';

import { HARDWARE_KEYBOARD_WAIT_MS, returnSends } from './hardwareKeyboard';

describe('whether Return sends a chat message', () => {
  const settled = HARDWARE_KEYBOARD_WAIT_MS;
  const on = { enabled: true, focused: true, keyboardHeight: 0, sinceChangeMs: settled };

  it('never sends until the person turns the setting on, whatever is on screen', () => {
    // A floating or split on-screen keyboard reports no height: it looks like a hardware one.
    expect(returnSends({ ...on, enabled: false })).toBe(false);
    expect(returnSends({ ...on, enabled: false, sinceChangeMs: settled * 10 })).toBe(false);
    expect(returnSends({ ...on, enabled: false, keyboardHeight: 55 })).toBe(false);
  });

  it('with the setting on, waits for a focused box to go a moment without an on-screen keyboard', () => {
    expect(returnSends({ ...on, sinceChangeMs: 0 })).toBe(false);
    expect(returnSends({ ...on, sinceChangeMs: settled - 1 })).toBe(false);
    expect(returnSends(on)).toBe(true);
  });

  it('with the setting on, never sends while the on-screen keyboard is up or the box is not focused', () => {
    expect(returnSends({ ...on, keyboardHeight: 291, sinceChangeMs: settled * 10 })).toBe(false);
    expect(returnSends({ ...on, focused: false, sinceChangeMs: settled * 10 })).toBe(false);
  });

  it('counts the short bar an iPhone shows above a hardware keyboard as no keyboard', () => {
    expect(returnSends({ ...on, keyboardHeight: 55 })).toBe(true);
  });
});
