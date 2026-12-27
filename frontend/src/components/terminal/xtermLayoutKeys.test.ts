import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

/**
 * Checks Pane's @xterm/xterm patch (patches/README.md) against the installed
 * bundle:
 *
 * - A Ctrl, Alt or Meta shortcut whose key types a letter of a non-Latin
 *   script (Russian, Greek, Hebrew) is described to the program by the key's
 *   US position, in the Kitty and win32-input-mode encoders. Unpatched,
 *   Ctrl+C on a Russian layout was sent as "Ctrl plus с" and did not
 *   interrupt. Every other key is left as xterm sends it: a Latin-script
 *   letter (German ü, French é, Spanish ñ, Turkish ı) and a symbol (Swedish §,
 *   Danish ½, French ², Spanish ¡, German °).
 * - Mouse reports require finite coordinates. Unpatched, a
 *   touch scroll that kept gliding typed "NaN;NaNM" into the program.
 */
interface KeyInit {
  key: string;
  code: string;
  keyCode: number;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}

interface MouseReport { col: number; row: number; x: number; y: number; button: number; action: number; ctrl: boolean; alt: boolean; shift: boolean }

/** The parts of xterm's core these tests reach; they are not in its public typings. */
interface XtermCore {
  _keyboardService: {
    useKitty: boolean;
    useWin32InputMode: boolean;
    evaluateKeyDown(event: Required<KeyInit> & { type: 'keydown'; repeat: boolean; getModifierState(): boolean }): { key?: string };
  };
  mouseStateService: {
    restrictMouseEvent(event: MouseReport): boolean;
    encodeMouseEvent(event: MouseReport): string;
  };
}

function open() {
  const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true, vtExtensions: { kittyKeyboard: true, win32InputMode: true } });
  // SAFETY: `_core` is the terminal behind xterm's public wrapper; the fields read are the ones the patch changes.
  const core = (terminal as Terminal & { _core: XtermCore })._core;
  return {
    core,
    write: (data: string) => new Promise<void>(resolve => terminal.write(data, resolve)),
    press: (init: KeyInit) => core._keyboardService.evaluateKeyDown({
      type: 'keydown', repeat: false, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
      getModifierState: () => false,
      ...init,
    }).key,
    dispose: () => terminal.dispose(),
  };
}

const ESC = '\x1b';
const RU_C = { key: 'с', code: 'KeyC', keyCode: 67 };
const US_C = { key: 'c', code: 'KeyC', keyCode: 67 };

/** Keys that type a Latin-script character outside ASCII, with the code point xterm reports for each. */
const LATIN_KEYS = [
  ['German ü', { key: 'ü', code: 'BracketLeft', keyCode: 186 }, 252],
  ['German ö', { key: 'ö', code: 'Semicolon', keyCode: 192 }, 246],
  ['French é', { key: 'é', code: 'Digit2', keyCode: 50 }, 233],
  ['Spanish ñ', { key: 'ñ', code: 'Semicolon', keyCode: 192 }, 241],
  ['Turkish ı', { key: 'ı', code: 'KeyI', keyCode: 73 }, 305],
  ['Danish å', { key: 'å', code: 'BracketLeft', keyCode: 221 }, 229],
] as const;

/** Symbol keys of Latin layouts: not letters, so they are left alone too. `mods` is the Kitty modifier field with Ctrl. */
const SYMBOL_KEYS = [
  ['Swedish §', { key: '§', code: 'Backquote', keyCode: 220 }, 167, 5],
  ['Danish ½', { key: '½', code: 'Backquote', keyCode: 220 }, 189, 5],
  ['French ²', { key: '²', code: 'Backquote', keyCode: 222 }, 178, 5],
  ['Spanish ¡', { key: '¡', code: 'Equal', keyCode: 221 }, 161, 5],
  ['German ° (Shift)', { key: '°', code: 'Backquote', keyCode: 220, shiftKey: true }, 176, 6],
] as const;

describe('xterm keys on a non-Latin layout (patched)', () => {
  it('classic encoding already sends the control character by position', () => {
    const terminal = open();
    expect(terminal.press({ ...RU_C, ctrlKey: true })).toBe('\x03');
    terminal.dispose();
  });

  it('Kitty: Ctrl and Alt shortcuts are reported by US position, as on a US layout', async () => {
    const terminal = open();
    await terminal.write(`${ESC}[>1u`);
    expect(terminal.core._keyboardService.useKitty).toBe(true);
    expect(terminal.press({ ...US_C, ctrlKey: true })).toBe(`${ESC}[99;5u`);
    expect(terminal.press({ ...RU_C, ctrlKey: true })).toBe(`${ESC}[99;5u`);
    expect(terminal.press({ ...RU_C, altKey: true })).toBe(`${ESC}[99;3u`);
    expect(terminal.press({ key: 'ж', code: 'Semicolon', keyCode: 186, ctrlKey: true })).toBe(`${ESC}[59;5u`);
    expect(terminal.press({ key: 'ψ', code: 'KeyC', keyCode: 67, ctrlKey: true })).toBe(`${ESC}[99;5u`);
    terminal.dispose();
  });

  // #1929 review S1: only a character outside the Latin script is replaced.
  it.each(LATIN_KEYS)('Kitty: Ctrl and Alt with %s keep the layout\'s key', async (_name, key, codePoint) => {
    const terminal = open();
    await terminal.write(`${ESC}[>1u`);
    expect(terminal.press({ ...key, ctrlKey: true })).toBe(`${ESC}[${codePoint};5u`);
    expect(terminal.press({ ...key, altKey: true })).toBe(`${ESC}[${codePoint};3u`);
    terminal.dispose();
  });

  it.each(LATIN_KEYS)('Kitty with alternate keys: %s gets no base-layout key', async (_name, key, codePoint) => {
    const terminal = open();
    await terminal.write(`${ESC}[>5u`);
    expect(terminal.press({ ...key, ctrlKey: true })).toBe(`${ESC}[${codePoint};5u`);
    terminal.dispose();
  });

  it.each(LATIN_KEYS)('win32-input-mode: Ctrl with %s still sends that character', async (_name, key, codePoint) => {
    const terminal = open();
    await terminal.write(`${ESC}[?9001h`);
    const sent = terminal.press({ ...key, ctrlKey: true })?.slice(2).split(';');
    expect(sent?.[2]).toBe(String(codePoint));
    terminal.dispose();
  });

  // #1929 re-check R1: a symbol is not a letter, so its key is not replaced either.
  it.each(SYMBOL_KEYS)('Kitty: Ctrl with %s keeps the layout\'s key', async (_name, key, codePoint, mods) => {
    const terminal = open();
    await terminal.write(`${ESC}[>1u`);
    expect(terminal.press({ ...key, ctrlKey: true })).toBe(`${ESC}[${codePoint};${mods}u`);
    terminal.dispose();
  });

  it.each(SYMBOL_KEYS)('Kitty with alternate keys: %s gets no base-layout key', async (_name, key) => {
    const terminal = open();
    await terminal.write(`${ESC}[>5u`);
    const sent = terminal.press({ ...key, ctrlKey: true }) ?? '';
    // The base-layout key would be a third sub-field after "::" or a second ":".
    expect(sent.slice(2).split(';')[0].split(':').length).toBeLessThan(3);
    terminal.dispose();
  });

  it.each(SYMBOL_KEYS)('win32-input-mode: Ctrl with %s still sends that character', async (_name, key, codePoint) => {
    const terminal = open();
    await terminal.write(`${ESC}[?9001h`);
    expect(terminal.press({ ...key, ctrlKey: true })?.slice(2).split(';')[2]).toBe(String(codePoint));
    terminal.dispose();
  });

  it('Kitty: Hebrew and Greek shortcuts are reported by US position too', async () => {
    const terminal = open();
    await terminal.write(`${ESC}[>1u`);
    // Hebrew types "ב" at the C position; Greek types "ω" at the V position.
    expect(terminal.press({ key: 'ב', code: 'KeyC', keyCode: 67, ctrlKey: true })).toBe(`${ESC}[99;5u`);
    expect(terminal.press({ key: 'ω', code: 'KeyV', keyCode: 86, ctrlKey: true })).toBe(`${ESC}[118;5u`);
    terminal.dispose();
  });

  it('Kitty: typing is untouched', async () => {
    const terminal = open();
    await terminal.write(`${ESC}[>1u`);
    expect(terminal.press(RU_C)).toBe('с');
    expect(terminal.press({ key: 'é', code: 'Digit2', keyCode: 50 })).toBe('é');
    terminal.dispose();
  });

  it('Kitty: a layout that types an ASCII character keeps it (Dvorak, German)', async () => {
    const terminal = open();
    await terminal.write(`${ESC}[>1u`);
    // Dvorak types "j" at the C position.
    expect(terminal.press({ key: 'j', code: 'KeyC', keyCode: 74, ctrlKey: true })).toBe(`${ESC}[106;5u`);
    // German types "z" at the Y position.
    expect(terminal.press({ key: 'z', code: 'KeyY', keyCode: 90, ctrlKey: true })).toBe(`${ESC}[122;5u`);
    terminal.dispose();
  });

  it('Kitty: AltGr (Ctrl+Alt) typing a non-ASCII character is not turned into a shortcut', async () => {
    const terminal = open();
    await terminal.write(`${ESC}[>1u`);
    // Polish AltGr+A types "ą" (261).
    expect(terminal.press({ key: 'ą', code: 'KeyA', keyCode: 65, ctrlKey: true, altKey: true })).toBe(`${ESC}[261;7u`);
    terminal.dispose();
  });

  it('Kitty with alternate keys: keeps the layout\'s key and adds the base-layout key', async () => {
    const terminal = open();
    // Flags 1 (disambiguate) + 4 (report alternate keys).
    await terminal.write(`${ESC}[>5u`);
    expect(terminal.press({ ...RU_C, ctrlKey: true })).toBe(`${ESC}[1089::99;5u`);
    expect(terminal.press({ ...US_C, ctrlKey: true })).toBe(`${ESC}[99;5u`);
    terminal.dispose();
  });

  it('win32-input-mode: Ctrl with a non-Latin letter sends the control character of its position', async () => {
    const terminal = open();
    await terminal.write(`${ESC}[?9001h`);
    expect(terminal.core._keyboardService.useWin32InputMode).toBe(true);
    const us = terminal.press({ ...US_C, ctrlKey: true });
    // Vk 67, scan code, character 3 (ETX), key down, left Ctrl, repeat 1.
    expect(us?.startsWith(`${ESC}[`)).toBe(true);
    expect(us?.slice(2)).toMatch(/^67;\d+;3;1;8;1_$/);
    expect(terminal.press({ ...RU_C, ctrlKey: true })).toBe(us);
    terminal.dispose();
  });

  it('win32-input-mode: Ctrl with a non-Latin letter on a bracket key sends what a US layout sends', async () => {
    const terminal = open();
    await terminal.write(`${ESC}[?9001h`);
    // Russian types "х" at the "[" position, and Hebrew "ב" at the C position.
    const us = terminal.press({ key: '[', code: 'BracketLeft', keyCode: 219, ctrlKey: true });
    expect(us?.slice(2).split(';')[2]).toBe('91');
    expect(terminal.press({ key: 'х', code: 'BracketLeft', keyCode: 219, ctrlKey: true })).toBe(us);
    expect(terminal.press({ key: 'ב', code: 'KeyC', keyCode: 67, ctrlKey: true })).toBe(terminal.press({ ...US_C, ctrlKey: true }));
    terminal.dispose();
  });

  it('win32-input-mode: typing a non-Latin letter still sends that letter', async () => {
    const terminal = open();
    await terminal.write(`${ESC}[?9001h`);
    expect(terminal.press(RU_C)?.slice(2)).toMatch(/^67;\d+;1089;1;0;1_$/);
    terminal.dispose();
  });
});

describe('xterm mouse reports without a position (patched)', () => {
  const wheel = (col: number, row: number): MouseReport => ({ col, row, x: col * 8, y: row * 16, button: 4, action: 0, ctrl: false, alt: false, shift: false });

  it('requires finite cell coordinates for SGR wheel reports', async () => {
    const terminal = open();
    // Any-event mouse tracking with SGR encoding, as an agent's interface asks for.
    await terminal.write(`${ESC}[?1003h${ESC}[?1006h`);
    const mouse = terminal.core.mouseStateService;
    expect(mouse.restrictMouseEvent(wheel(5, 7))).toBe(true);
    expect(mouse.encodeMouseEvent(wheel(5, 7))).toBe(`${ESC}[<64;5;7M`);
    expect(mouse.restrictMouseEvent(wheel(Number.NaN, Number.NaN))).toBe(false);
    expect(mouse.restrictMouseEvent(wheel(5, Number.NaN))).toBe(false);
    expect(mouse.restrictMouseEvent(wheel(Infinity, 7))).toBe(false);
    expect(mouse.restrictMouseEvent(wheel(5, -Infinity))).toBe(false);
    terminal.dispose();
  });

  it('checks pixel coordinates too when an application requests SGR pixels', async () => {
    const terminal = open();
    await terminal.write('\x1b[?1003h\x1b[?1016h');
    const mouse = terminal.core.mouseStateService;
    expect(mouse.restrictMouseEvent(wheel(5, 7))).toBe(true);
    expect(mouse.encodeMouseEvent(wheel(5, 7))).toBe('\x1b[<64;40;112M');
    expect(mouse.restrictMouseEvent({ ...wheel(5, 7), x: NaN })).toBe(false);
    expect(mouse.restrictMouseEvent({ ...wheel(5, 7), y: Infinity })).toBe(false);
    terminal.dispose();
  });
});
