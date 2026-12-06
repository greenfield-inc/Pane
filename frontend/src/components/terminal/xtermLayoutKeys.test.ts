import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

/**
 * Checks Pane's @xterm/xterm patch (patches/README.md) against the installed
 * bundle:
 *
 * - A Ctrl, Alt or Meta shortcut pressed on a layout that types a non-ASCII
 *   character (Russian, Greek, Hebrew) is described to the program by the
 *   key's US position, in the Kitty and win32-input-mode encoders. Unpatched,
 *   Ctrl+C on a Russian layout was sent as "Ctrl plus с" and did not interrupt.
 * - A mouse report whose position is not a number is not sent. Unpatched, a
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

  it('win32-input-mode: typing a non-Latin letter still sends that letter', async () => {
    const terminal = open();
    await terminal.write(`${ESC}[?9001h`);
    expect(terminal.press(RU_C)?.slice(2)).toMatch(/^67;\d+;1089;1;0;1_$/);
    terminal.dispose();
  });
});

describe('xterm mouse reports without a position (patched)', () => {
  const wheel = (col: number, row: number): MouseReport => ({ col, row, x: col * 8, y: row * 16, button: 4, action: 0, ctrl: false, alt: false, shift: false });

  it('sends a wheel report with a position and drops one whose position is not a number', async () => {
    const terminal = open();
    // Any-event mouse tracking with SGR encoding, as an agent's interface asks for.
    await terminal.write(`${ESC}[?1003h${ESC}[?1006h`);
    const mouse = terminal.core.mouseStateService;
    expect(mouse.restrictMouseEvent(wheel(5, 7))).toBe(true);
    expect(mouse.encodeMouseEvent(wheel(5, 7))).toBe(`${ESC}[<64;5;7M`);
    expect(mouse.restrictMouseEvent(wheel(Number.NaN, Number.NaN))).toBe(false);
    expect(mouse.restrictMouseEvent(wheel(5, Number.NaN))).toBe(false);
    terminal.dispose();
  });
});
