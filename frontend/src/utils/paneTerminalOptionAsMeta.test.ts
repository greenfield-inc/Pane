import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TerminalOptionAsMeta } from '../../../shared/terminal/terminalKeyPolicy';
import {
  applyPaneTerminalKeyboard,
  attachPaneTerminalKeys,
  noteFocusMoved,
  paneTerminalKeyboardOptions,
  type PaneTerminalHost,
  type TerminalKeyEvent,
} from './paneTerminal';

/**
 * Option as Meta, end to end on a Mac: real xterm, the key handler
 * `createPaneTerminal` attaches (`attachPaneTerminalKeys`), and the bytes
 * xterm then sends for the key.
 *
 * xterm decides once, when it loads, whether it runs on a Mac, from
 * `navigator.platform`, and treats Node as neither Mac nor browser. So this
 * file loads its own copy of xterm under a Mac `navigator` and a `process`
 * that hides the one field xterm tells Node by (`title`); the copy every
 * other test file shares is left as it was. Nothing here presses a real Mac
 * keyboard.
 */
type KeyDown = TerminalKeyEvent & { keyCode: number; repeat: boolean };

/** The parts of xterm's core `_keyDown` runs in order: the custom handler, then the encoder. */
interface XtermCore {
  _customKeyEventHandler(event: KeyDown): boolean;
  _keyboardService: { evaluateKeyDown(event: KeyDown): { key?: string } };
}

let macXterm: typeof import('@xterm/xterm');

beforeAll(() => {
  const require = createRequire(import.meta.url);
  const id = require.resolve('@xterm/xterm');
  const shared = require.cache[id];
  vi.stubGlobal('navigator', { platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', language: 'en-US' });
  vi.stubGlobal('process', new Proxy(process, { has: (target, key) => key !== 'title' && key in target }));
  try {
    delete require.cache[id];
    // SAFETY: the same package the import type names, evaluated a second time.
    macXterm = require('@xterm/xterm') as typeof import('@xterm/xterm');
  } finally {
    if (shared) require.cache[id] = shared;
    else delete require.cache[id];
    vi.unstubAllGlobals();
  }
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const event = (init: Pick<KeyDown, 'type' | 'key' | 'code' | 'keyCode' | 'altKey'>): KeyDown => ({
  ctrlKey: false, metaKey: false, shiftKey: false, repeat: false,
  getModifierState: () => false,
  preventDefault: () => {},
  stopPropagation: () => {},
  ...init,
});

const OPTION = { left: 'AltLeft', right: 'AltRight' } as const;
type Side = keyof typeof OPTION;
const optionDown = (side: Side) => event({ type: 'keydown', key: 'Alt', code: OPTION[side], keyCode: 18, altKey: true });
const optionUp = (side: Side) => event({ type: 'keyup', key: 'Alt', code: OPTION[side], keyCode: 18, altKey: false });
/** Option+B: macOS types "∫" for it on a US layout. */
const optionB = () => event({ type: 'keydown', key: '∫', code: 'KeyB', keyCode: 66, altKey: true });

const ESC = '\x1b';

function open(optionAsMeta: TerminalOptionAsMeta, intercept?: PaneTerminalHost['intercept']) {
  const keyboard = { kittyKeyboard: true, optionAsMeta, ctrlCCopiesSelection: false };
  const terminal = new macXterm.Terminal({ cols: 80, rows: 24, ...paneTerminalKeyboardOptions(keyboard) });
  attachPaneTerminalKeys(terminal, keyboard, {
    platform: 'mac',
    registry: null,
    bindings: () => ({
      'terminal-copy': 'mod+c', 'terminal-paste': 'mod+v', 'terminal-paste-alternate': null, 'terminal-clear': 'mod+k', 'terminal-newline': 'shift+Enter',
    }),
    state: () => ({ shortcutsEnabled: true, isTuiActive: false, isCliPanel: false, findOpen: false }),
    copySelection: () => {},
    paste: () => false,
    clear: () => {},
    sendInput: () => {},
    intercept,
  });
  // SAFETY: `_core` is the terminal behind xterm's public wrapper; these are the two steps of its `_keyDown`.
  const core = (terminal as typeof terminal & { _core: XtermCore })._core;
  /** What xterm does with a key: the attached handler first, then, unless it withheld the key, the encoder. */
  const press = (key: KeyDown): string | undefined => (core._customKeyEventHandler(key) ? core._keyboardService.evaluateKeyDown(key).key : undefined);
  /** Holds one Option key, presses B, and releases: the bytes B sent. */
  const optionBWith = (side: Side): string | undefined => {
    press(optionDown(side));
    const sent = press(optionB());
    core._customKeyEventHandler(optionUp(side));
    return sent;
  };
  return { terminal, press, optionBWith, handler: core._customKeyEventHandler };
}

describe('Option as Meta on a Mac: the bytes Option+B sends', () => {
  it.each([
    ['off', undefined, undefined],
    ['both', `${ESC}b`, `${ESC}b`],
    ['left', `${ESC}b`, undefined],
    ['right', undefined, `${ESC}b`],
  ] as const)('%s: left Option+B sends %j, right Option+B sends %j', (setting, left, right) => {
    // Undefined means xterm sends nothing for the keydown: the layout's character ("∫") arrives as typed text.
    const { optionBWith, terminal } = open(setting);
    expect(optionBWith('left')).toBe(left);
    expect(optionBWith('right')).toBe(right);
    // And again, in the other order: nothing is left over from the last chord.
    expect(optionBWith('right')).toBe(right);
    expect(optionBWith('left')).toBe(left);
    terminal.dispose();
  });

  it('follows the Option keys even when the view withholds the key from xterm', () => {
    // A view's own rule answers before the policy (a Mission Control tile's Escape rule does).
    const { handler, terminal } = open('right', () => false);
    handler(optionDown('right'));
    handler(optionB());
    expect(terminal.options.macOptionIsMeta).toBe(true);
    handler(optionUp('right'));
    expect(terminal.options.macOptionIsMeta).toBe(false);
    terminal.dispose();
  });

  it('follows a bare right Option, which the policy gives to nobody', () => {
    const { press, terminal } = open('right');
    expect(press(optionDown('right'))).toBeUndefined();
    expect(press(optionB())).toBe(`${ESC}b`);
    terminal.dispose();
  });

  // #1927 review S1.
  it('forgets an Option key that was released while focus was elsewhere', () => {
    const { press, handler, terminal } = open('left');
    // Left Option+Space opens a launcher: the terminal sees Option go down, never up.
    press(optionDown('left'));
    noteFocusMoved();
    // Back in the terminal, right Option+B must type the layout's character, not send Escape b.
    press(optionDown('right'));
    expect(press(optionB())).toBeUndefined();
    handler(optionUp('right'));
    // The left key still works as Meta once it is pressed again.
    press(optionDown('left'));
    expect(press(optionB())).toBe(`${ESC}b`);
    terminal.dispose();
  });

  it('applies a changed setting to an open terminal', () => {
    const { optionBWith, terminal } = open('off');
    expect(optionBWith('left')).toBeUndefined();
    applyPaneTerminalKeyboard(terminal, { kittyKeyboard: true, optionAsMeta: 'both', ctrlCCopiesSelection: false });
    expect(optionBWith('left')).toBe(`${ESC}b`);
    terminal.dispose();
  });
});
