import type { RemoteScreenClientMessage } from '../../../../shared/types/remoteScreen';

/**
 * The phone's keyboard on the computer's screen (screen-web/page.ts), with no DOM in it. Typed text goes to the
 * Mac as text, so any keyboard the phone has (emoji, other languages, dictation) types what it shows. The key row
 * above the keyboard sends keys, and its ⌘ ⌥ ⌃ are sticky: each holds for the next key, then lets go.
 */

export type Modifier = 'MetaLeft' | 'AltLeft' | 'ControlLeft';
type KeyMessage = Extract<RemoteScreenClientMessage, { t: 'key' | 'text' }>;

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
/** Characters the Mac's US layout types without Shift, and with it, by their `KeyboardEvent.code`. */
const PLAIN: Record<string, string> = {
  '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', ';': 'Semicolon', '\'': 'Quote',
  ',': 'Comma', '.': 'Period', '/': 'Slash', '`': 'Backquote', ' ': 'Space',
};
const SHIFTED: Record<string, string> = {
  '!': 'Digit1', '@': 'Digit2', '#': 'Digit3', '$': 'Digit4', '%': 'Digit5', '^': 'Digit6', '&': 'Digit7', '*': 'Digit8', '(': 'Digit9', ')': 'Digit0',
  '_': 'Minus', '+': 'Equal', '{': 'BracketLeft', '}': 'BracketRight', '|': 'Backslash', ':': 'Semicolon', '"': 'Quote',
  '<': 'Comma', '>': 'Period', '?': 'Slash', '~': 'Backquote',
};

/** The key that types `char` on a US layout, for a shortcut such as ⌘A; null for anything else (é, emoji). */
export function keyFor(char: string): { code: string; shift: boolean } | null {
  if (char.length !== 1) return null;
  const lower = char.toLowerCase();
  if (LETTERS.includes(lower)) return { code: `Key${lower.toUpperCase()}`, shift: char !== lower };
  if (char >= '0' && char <= '9') return { code: `Digit${char}`, shift: false };
  if (PLAIN[char]) return { code: PLAIN[char], shift: false };
  if (SHIFTED[char]) return { code: SHIFTED[char], shift: true };
  return null;
}

/** The phone's own keyboard sends some keys with no `code`; these are the ones it can. */
const NAMED: Record<string, string> = {
  Backspace: 'Backspace', Enter: 'Enter', Tab: 'Tab', Escape: 'Escape', Delete: 'Delete',
  ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown',
};

/** A key's `code`, from the key itself when the keyboard gave none. */
export function codeOf(code: string, key: string): string {
  return code || NAMED[key] || '';
}

/** Presses `code` once with the held modifiers (and Shift), and lets go of all of them. */
export function press(code: string, modifiers: readonly Modifier[], shift = false): KeyMessage[] {
  const held: string[] = [...modifiers, ...(shift ? ['ShiftLeft'] : [])];
  return [
    ...held.map(mod => ({ t: 'key' as const, code: mod, down: true })),
    { t: 'key', code, down: true },
    { t: 'key', code, down: false },
    ...[...held].reverse().map(mod => ({ t: 'key' as const, code: mod, down: false })),
  ];
}

/**
 * What one edit in the phone's typing box sends (`InputEvent.inputType` and `data`). With a sticky modifier on,
 * a typed character is a shortcut (⌘ then a is ⌘A); one with no key of its own goes as text.
 */
export function typed(inputType: string, data: string | null, modifiers: readonly Modifier[]): KeyMessage[] {
  if (inputType === 'deleteContentBackward') return press('Backspace', modifiers);
  if (inputType === 'insertLineBreak' || inputType === 'insertParagraph') return press('Enter', modifiers);
  if (!data) return [];
  const key = modifiers.length > 0 ? keyFor(data) : null;
  if (key) return press(key.code, modifiers, key.shift);
  return [{ t: 'text', text: data }];
}

/** Keys a keyboard names rather than types. */
const NAMED_KEYS = new Set(['Backspace', 'Enter', 'Tab', 'Escape', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Shift', 'Meta', 'Alt', 'Control', 'CapsLock', 'Fn', 'ContextMenu', 'Dead', 'Unidentified']);

/**
 * A key from a keyboard (paired, or the phone's own) that the typing box should get as text instead: anything that isn't
 * a named key, so a character, an emoji of several parts, or a whole swiped word.
 */
export function typesText(key: string, modifiers: { meta: boolean; ctrl: boolean; alt: boolean }): boolean {
  return key.length > 0 && !NAMED_KEYS.has(key) && !/^F\d{1,2}$/.test(key) && !modifiers.meta && !modifiers.ctrl && !modifiers.alt;
}
