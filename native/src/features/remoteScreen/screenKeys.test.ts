import { describe, expect, it } from 'vitest';

import { codeOf, keyFor, press, typed, typesText } from './screenKeys';

describe('the phone keyboard on the computer’s screen', () => {
  it('types what the keyboard shows as text: letters, other languages and emoji', () => {
    for (const text of ['a', 'é', 'こんにちは', '👍🏽', 'Hello there']) expect(typed('insertText', text, [])).toEqual([{ t: 'text', text }]);
  });

  it('turns Delete and Return into keys', () => {
    expect(typed('deleteContentBackward', null, [])).toEqual([{ t: 'key', code: 'Backspace', down: true }, { t: 'key', code: 'Backspace', down: false }]);
    expect(typed('insertLineBreak', null, []).map(key => 'code' in key && key.code)).toEqual(['Enter', 'Enter']);
    expect(typed('insertParagraph', null, []).map(key => 'code' in key && key.code)).toEqual(['Enter', 'Enter']);
  });

  it('makes ⌘ then a into ⌘A, holding ⌘ around the key and letting go after', () => {
    expect(typed('insertText', 'a', ['MetaLeft'])).toEqual([
      { t: 'key', code: 'MetaLeft', down: true },
      { t: 'key', code: 'KeyA', down: true },
      { t: 'key', code: 'KeyA', down: false },
      { t: 'key', code: 'MetaLeft', down: false },
    ]);
  });

  it('adds Shift for a capital or shifted character, and types one with no key of its own as text', () => {
    expect(typed('insertText', 'Z', ['MetaLeft', 'AltLeft']).map(key => 'code' in key && `${key.code}${key.down ? '↓' : '↑'}`))
      .toEqual(['MetaLeft↓', 'AltLeft↓', 'ShiftLeft↓', 'KeyZ↓', 'KeyZ↑', 'ShiftLeft↑', 'AltLeft↑', 'MetaLeft↑']);
    expect(keyFor('?')).toEqual({ code: 'Slash', shift: true });
    expect(typed('insertText', 'é', ['ControlLeft'])).toEqual([{ t: 'text', text: 'é' }]);
  });

  it('presses a key from the row with the held modifiers, or alone', () => {
    expect(press('Tab', [])).toEqual([{ t: 'key', code: 'Tab', down: true }, { t: 'key', code: 'Tab', down: false }]);
    expect(press('ArrowLeft', ['AltLeft']).map(key => key.t === 'key' && key.code)).toEqual(['AltLeft', 'ArrowLeft', 'ArrowLeft', 'AltLeft']);
  });

  it('names keys the phone’s keyboard sends without a code', () => {
    expect(codeOf('', 'Backspace')).toBe('Backspace');
    expect(codeOf('KeyQ', 'q')).toBe('KeyQ');
    expect(codeOf('', 'Unidentified')).toBe('');
  });

  it('lets a plain character from a paired keyboard type as text, and a shortcut go as keys', () => {
    expect(typesText('a', { meta: false, ctrl: false, alt: false })).toBe(true);
    expect(typesText('👍', { meta: false, ctrl: false, alt: false })).toBe(true);
    expect(typesText('a', { meta: true, ctrl: false, alt: false })).toBe(false);
    expect(typesText('ArrowLeft', { meta: false, ctrl: false, alt: false })).toBe(false);
    expect(typesText('Shift', { meta: false, ctrl: false, alt: false })).toBe(false);
    expect(typesText('F5', { meta: false, ctrl: false, alt: false })).toBe(false);
    // Emoji of several parts and a whole swiped word come as one key, and still go as text.
    for (const key of ['❤️', '👍🏽', '🇯🇵', '👨‍👩‍👧', 'hello', 'Hello']) expect(typesText(key, { meta: false, ctrl: false, alt: false })).toBe(true);
  });
});
