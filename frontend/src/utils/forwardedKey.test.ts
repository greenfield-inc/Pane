import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { forwardedKeydownInit, type ForwardedKey } from '../../../shared/utils/forwardedKey';
import { attachPaneTerminalKeys, paneTerminalKeyboardOptions, type TerminalKeyEvent } from './paneTerminal';

/**
 * Ctrl+W after Close Tab was given back to the terminal (#1928 review S2).
 *
 * The main process always takes Ctrl+W from the window, so it cannot close,
 * and forwards it as a keydown the preload dispatches on the focused element
 * (`forwardedKeydownInit`). This drives that keydown through the handler
 * `createPaneTerminal` attaches and real xterm's encoder, and checks the
 * bytes the program receives. It does not press a key in the built app.
 */
type KeyDown = TerminalKeyEvent & { keyCode: number };

/** The parts of xterm's core `_keyDown` runs in order: the custom handler, then the encoder. */
interface XtermCore {
  _customKeyEventHandler(event: KeyDown): boolean;
  _keyboardService: { evaluateKeyDown(event: KeyDown): { key?: string } };
}

const CTRL_W: ForwardedKey = { key: 'w', code: 'KeyW', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };

const keydown = (init: ForwardedKey & { keyCode: number }): KeyDown => ({
  ...init,
  code: init.code ?? '',
  type: 'keydown',
  getModifierState: () => false,
  preventDefault: () => {},
  stopPropagation: () => {},
});

/** A Windows terminal; `closeTabHasKey` is whether a Pane command still answers to Ctrl+W. */
function open(closeTabHasKey: boolean) {
  const keyboard = { kittyKeyboard: true, optionAsMeta: 'off', ctrlCCopiesSelection: true } as const;
  const terminal = new Terminal({ cols: 80, rows: 24, ...paneTerminalKeyboardOptions(keyboard) });
  attachPaneTerminalKeys(terminal, keyboard, {
    platform: 'windows',
    registry: {
      isCommandEnabled: () => closeTabHasKey,
      isReleasableFromTui: () => false,
      isSequencePending: () => false,
      startsSequence: () => false,
      armSequence: () => {},
    },
    bindings: () => ({
      'terminal-copy': 'mod+shift+c', 'terminal-paste': 'mod+v', 'terminal-paste-alternate': 'mod+shift+v', 'terminal-clear': 'mod+k', 'terminal-newline': 'shift+Enter',
    }),
    state: () => ({ shortcutsEnabled: true, isTuiActive: false, isCliPanel: false, findOpen: false }),
    copySelection: () => {},
    paste: () => false,
    clear: () => {},
    sendInput: () => {},
  });
  // SAFETY: `_core` is the terminal behind xterm's public wrapper; these are the two steps of its `_keyDown`.
  const core = (terminal as typeof terminal & { _core: XtermCore })._core;
  /** The bytes a key sends to the program, or undefined when the handler keeps it from xterm. */
  return (key: KeyDown): string | undefined => (core._customKeyEventHandler(key) ? core._keyboardService.evaluateKeyDown(key).key : undefined);
}

describe('a key the main process forwards to a terminal', () => {
  it('Ctrl+W given back to the terminal reaches the program as ^W', () => {
    const press = open(false);
    expect(press(keydown(forwardedKeydownInit(CTRL_W)))).toBe('\x17');
  });

  // #1928 re-check S5: main matches the press by the letter the layout types, so the key code follows it too.
  it.each([
    ['QWERTY', 'w', 'KeyW'],
    ['AZERTY, which types "w" at the Z position', 'w', 'KeyZ'],
    ['Dvorak, which types "w" at the comma position', 'w', 'Comma'],
    ['Russian, which types "ц" there: read by its position', 'ц', 'KeyW'],
  ])('Ctrl+W on %s reaches the program as ^W', (_layout, key, code) => {
    const press = open(false);
    const init = forwardedKeydownInit({ ...CTRL_W, key, code });
    expect(init.keyCode).toBe(87);
    expect(press(keydown(init))).toBe('\x17');
  });

  it('a shifted letter keeps its letter\'s key code', () => {
    expect(forwardedKeydownInit({ ...CTRL_W, key: 'W', code: 'KeyZ', shiftKey: true }).keyCode).toBe(87);
  });

  it('Ctrl+W still closes the tab while Close Tab has the key: xterm does not get it', () => {
    const press = open(true);
    expect(press(keydown(forwardedKeydownInit(CTRL_W)))).toBeUndefined();
  });

  it('without the key code, as it was forwarded before, xterm could not encode it', () => {
    const press = open(false);
    expect(press(keydown({ ...CTRL_W, keyCode: 0 }))).toBeUndefined();
  });

  it('gives a letter or digit key its key code and leaves other keys at 0', () => {
    expect(forwardedKeydownInit(CTRL_W)).toMatchObject({ keyCode: 87, which: 87, bubbles: true, cancelable: true });
    expect(forwardedKeydownInit({ ...CTRL_W, key: '1', code: 'Digit1' }).keyCode).toBe(49);
    expect(forwardedKeydownInit({ ...CTRL_W, key: 'Escape', code: 'Escape' }).keyCode).toBe(0);
    expect(forwardedKeydownInit({ ...CTRL_W, code: undefined }).keyCode).toBe(87);
    expect(forwardedKeydownInit({ ...CTRL_W, key: 'ц', code: undefined }).keyCode).toBe(0);
  });
});
