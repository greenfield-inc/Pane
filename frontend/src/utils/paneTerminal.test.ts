import { describe, expect, it, vi } from 'vitest';
import { resolveTerminalActionBindings } from '../../../shared/utils/keyboardBindings';
import { TERMINAL_NEWLINE_SEQUENCE, terminalKeyboardSettings, type TerminalKeyboardConfig, type TerminalOptionAsMeta } from '../../../shared/terminal/terminalKeyPolicy';
import {
  applyPaneTerminalKeyboard,
  handleTerminalKey,
  paneTerminalKeyboardOptions,
  syncOptionAsMeta,
  trackPaneTerminalKeyboard,
  type PaneKeyRegistry,
  type PaneTerminalHost,
  type TerminalKeyEvent,
} from './paneTerminal';
import type { KeyboardEventLike } from '../../../shared/utils/keyboardChords';

interface KeyInit { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean }

/** Tests run without a DOM: a key event is the fields the handler and the policy read. */
function keyEvent(type: 'keydown' | 'keyup', key: string, code: string, init: KeyInit = {}) {
  const event = {
    type, key, code,
    ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
    ...init,
    defaultPrevented: false,
    getModifierState: () => false,
    preventDefault() { event.defaultPrevented = true; },
    stopPropagation() {},
  };
  return event;
}

function registry(overrides: Partial<PaneKeyRegistry> = {}): PaneKeyRegistry {
  return {
    isCommandEnabled: () => false,
    isReleasableFromTui: () => false,
    isSequencePending: () => false,
    startsSequence: () => false,
    armSequence: vi.fn(),
    ...overrides,
  };
}

function setup(overrides: Partial<PaneTerminalHost> = {}, selection = '', config: TerminalKeyboardConfig = {}) {
  const host = {
    platform: 'windows',
    registry: registry(),
    bindings: () => resolveTerminalActionBindings({}, 'other'),
    state: () => ({ shortcutsEnabled: true, isTuiActive: false, isCliPanel: false, findOpen: false }),
    copySelection: vi.fn(),
    paste: vi.fn(() => true),
    clear: vi.fn(),
    sendInput: vi.fn(),
    ...overrides,
  } satisfies PaneTerminalHost;
  const terminal = {
    selection,
    hasSelection: () => terminal.selection.length > 0,
    getSelection: () => terminal.selection,
    clearSelection: () => { terminal.selection = ''; },
  };
  // As createPaneTerminal does: the handler reads the keyboard settings in force for its terminal.
  trackPaneTerminalKeyboard(terminal, terminalKeyboardSettings(config, host.platform));
  return { host, terminal, handle: (event: TerminalKeyEvent) => handleTerminalKey(event, terminal, host) };
}

describe('handleTerminalKey', () => {
  it('lets xterm encode a key that is the program\'s', () => {
    const { host, handle } = setup();
    const event = keyEvent('keydown', 'c', 'KeyC', { ctrlKey: true });
    expect(handle(event)).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    expect(host.copySelection).not.toHaveBeenCalled();
  });

  it('withholds a Pane command\'s key from xterm and leaves it for the hotkey registry', () => {
    const { handle } = setup({ registry: registry({ isCommandEnabled: () => true }) });
    const event = keyEvent('keydown', 'b', 'KeyB', { ctrlKey: true });
    const stop = vi.spyOn(event, 'stopPropagation');
    expect(handle(event)).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('copies the selection on the copy key, once, on keydown', () => {
    const { host, handle } = setup({}, 'picked text');
    expect(handle(keyEvent('keydown', 'C', 'KeyC', { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(handle(keyEvent('keyup', 'C', 'KeyC', { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(host.copySelection).toHaveBeenCalledTimes(1);
    expect(host.copySelection).toHaveBeenCalledWith('picked text');
  });

  it('consumes the copy key with nothing selected, without copying', () => {
    const { host, handle } = setup();
    expect(handle(keyEvent('keydown', 'C', 'KeyC', { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(host.copySelection).not.toHaveBeenCalled();
  });

  it('pastes from the clipboard and stops the browser\'s own paste (no double paste, #68)', () => {
    const { host, handle } = setup();
    const event = keyEvent('keydown', 'v', 'KeyV', { ctrlKey: true });
    expect(handle(event)).toBe(false);
    expect(host.paste).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('pastes on a Russian layout, where Ctrl+V types "м" (#1805)', () => {
    const { host, handle } = setup();
    expect(handle(keyEvent('keydown', 'м', 'KeyV', { ctrlKey: true }))).toBe(false);
    expect(host.paste).toHaveBeenCalledTimes(1);
  });

  it('leaves the paste key to the browser when the view cannot read the clipboard', () => {
    const { host, handle } = setup({ paste: vi.fn(() => false) });
    const event = keyEvent('keydown', 'v', 'KeyV', { ctrlKey: true });
    // Withheld from xterm (no ^V), and not prevented, so the browser raises its paste event.
    expect(handle(event)).toBe(false);
    expect(host.paste).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
  });

  it('sends the new-line sequence for Shift+Enter', () => {
    const { host, handle } = setup();
    expect(handle(keyEvent('keydown', 'Enter', 'Enter', { shiftKey: true }))).toBe(false);
    expect(host.sendInput).toHaveBeenCalledWith(TERMINAL_NEWLINE_SEQUENCE);
  });

  it('clears at once when the clear key starts no two-step key', () => {
    const { host, handle } = setup();
    expect(handle(keyEvent('keydown', 'k', 'KeyK', { ctrlKey: true }))).toBe(false);
    expect(host.clear).toHaveBeenCalledTimes(1);
  });

  it('waits for a second step when the clear key starts a two-step key, and clears when none comes (D-250)', () => {
    const waiting: Array<() => void> = [];
    const armSequence = vi.fn((_event: KeyboardEventLike, onUnmatched: () => void) => { waiting.push(onUnmatched); });
    const { host, handle } = setup({ registry: registry({ startsSequence: () => true, armSequence }) });
    const event = keyEvent('keydown', 'k', 'KeyK', { ctrlKey: true });
    const stop = vi.spyOn(event, 'stopPropagation');
    expect(handle(event)).toBe(false);
    expect(armSequence).toHaveBeenCalledTimes(1);
    // The hotkey registry listens on window and must not arm the same key again.
    expect(stop).toHaveBeenCalled();
    expect(host.clear).not.toHaveBeenCalled();
    waiting[0]();
    expect(host.clear).toHaveBeenCalledTimes(1);
  });

  it('keeps macOS Control+Backslash from the hotkey registry', () => {
    const { handle } = setup({ platform: 'mac', bindings: () => resolveTerminalActionBindings({}, 'mac') });
    const event = keyEvent('keydown', '\\', 'Backslash', { ctrlKey: true });
    const stop = vi.spyOn(event, 'stopPropagation');
    expect(handle(event)).toBe(true);
    expect(stop).toHaveBeenCalled();
  });

  it('asks the view\'s own rule first, and the policy only when it defers', () => {
    const intercept = vi.fn((event: TerminalKeyEvent) => (event.key === 'Escape' ? false : undefined));
    const { host, handle } = setup({ intercept });
    expect(handle(keyEvent('keydown', 'Escape', 'Escape'))).toBe(false);
    expect(handle(keyEvent('keydown', 'v', 'KeyV', { ctrlKey: true }))).toBe(false);
    expect(host.paste).toHaveBeenCalledTimes(1);
  });

  it('with no hotkey registry, no key is a Pane command', () => {
    const { host, handle } = setup({ registry: null });
    // Toggle Sidebar's key goes to the program; the terminal's own keys still work.
    expect(handle(keyEvent('keydown', 'b', 'KeyB', { ctrlKey: true }))).toBe(true);
    expect(handle(keyEvent('keydown', 'k', 'KeyK', { ctrlKey: true }))).toBe(false);
    expect(host.clear).toHaveBeenCalledTimes(1);
  });

  it('reports each decision to the view', () => {
    const onDecision = vi.fn();
    const { handle } = setup({ onDecision });
    const event = keyEvent('keydown', 'a', 'KeyA');
    handle(event);
    expect(onDecision).toHaveBeenCalledWith(event, { owner: 'program', keepFromPane: false });
  });
});

describe('Ctrl+C with text selected', () => {
  const ctrlC = () => keyEvent('keydown', 'c', 'KeyC', { ctrlKey: true });

  it('Windows: copies the selection and clears it, so the next Ctrl+C interrupts', () => {
    const { host, terminal, handle } = setup({ platform: 'windows' }, 'picked text');
    const first = ctrlC();
    expect(handle(first)).toBe(false);
    expect(first.defaultPrevented).toBe(true);
    expect(host.copySelection).toHaveBeenCalledWith('picked text');
    expect(terminal.selection).toBe('');

    const second = ctrlC();
    expect(handle(second)).toBe(true);
    expect(second.defaultPrevented).toBe(false);
    expect(host.copySelection).toHaveBeenCalledTimes(1);
  });

  // #1928 review, nits 1 and 2.
  it('Windows: holding Ctrl+C after the copy does not interrupt, and its release stays out of the program', () => {
    const { host, handle } = setup({ platform: 'windows' }, 'picked text');
    expect(handle(ctrlC())).toBe(false);

    const held = { ...ctrlC(), repeat: true };
    expect(handle(held)).toBe(false);
    expect(handle({ ...ctrlC(), repeat: true })).toBe(false);
    expect(handle(keyEvent('keyup', 'c', 'KeyC', { ctrlKey: true }))).toBe(false);
    expect(host.copySelection).toHaveBeenCalledTimes(1);

    // Pressed again, with nothing selected now: the interrupt, and its release with it.
    expect(handle(ctrlC())).toBe(true);
    expect(handle(keyEvent('keyup', 'c', 'KeyC', { ctrlKey: true }))).toBe(true);
  });

  it('Windows, Russian layout: the key at C copies too', () => {
    const { host, handle } = setup({ platform: 'windows' }, 'picked text');
    expect(handle(keyEvent('keydown', 'с', 'KeyC', { ctrlKey: true }))).toBe(false);
    expect(host.copySelection).toHaveBeenCalledWith('picked text');
  });

  it('Windows with the setting off: Ctrl+C interrupts and the selection stays', () => {
    const { host, terminal, handle } = setup({ platform: 'windows' }, 'picked text', { terminalCtrlCCopiesSelection: false });
    expect(handle(ctrlC())).toBe(true);
    expect(host.copySelection).not.toHaveBeenCalled();
    expect(terminal.selection).toBe('picked text');
  });

  it('Linux: Ctrl+C interrupts whatever is selected', () => {
    const { host, handle } = setup({ platform: 'linux' }, 'picked text');
    expect(handle(ctrlC())).toBe(true);
    expect(host.copySelection).not.toHaveBeenCalled();
  });

  it('the copy key (Ctrl+Shift+C) copies and leaves the selection', () => {
    const { host, terminal, handle } = setup({ platform: 'windows' }, 'picked text');
    expect(handle(keyEvent('keydown', 'C', 'KeyC', { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(host.copySelection).toHaveBeenCalledWith('picked text');
    expect(terminal.selection).toBe('picked text');
  });
});

describe('keyboard options', () => {
  it('gives every view the same xterm keyboard options', () => {
    expect(paneTerminalKeyboardOptions(terminalKeyboardSettings(undefined, 'mac'))).toEqual({
      allowProposedApi: true,
      vtExtensions: { kittyKeyboard: true, win32InputMode: true },
      macOptionIsMeta: false,
    });
  });

  it('applies a changed setting to an open terminal, keeping its other extensions', () => {
    const terminal = { options: { vtExtensions: { kittyKeyboard: true, win32InputMode: true }, macOptionIsMeta: false } };
    applyPaneTerminalKeyboard(terminal, { kittyKeyboard: false, optionAsMeta: 'off', ctrlCCopiesSelection: false });
    expect(terminal.options.vtExtensions).toEqual({ kittyKeyboard: false, win32InputMode: true });
  });
});

describe('Option as Meta', () => {
  function openTerminal(optionAsMeta: TerminalOptionAsMeta) {
    const keyboard = { kittyKeyboard: true, optionAsMeta, ctrlCCopiesSelection: false };
    const terminal = { options: { ...paneTerminalKeyboardOptions(keyboard) } };
    trackPaneTerminalKeyboard(terminal, keyboard);
    return terminal;
  }
  const optionDown = (code: 'AltLeft' | 'AltRight') => ({ type: 'keydown', code, altKey: true });
  const optionUp = (code: 'AltLeft' | 'AltRight', otherHeld = false) => ({ type: 'keyup', code, altKey: otherHeld });
  const letter = (altKey: boolean) => ({ type: 'keydown', code: 'KeyB', altKey });

  it('is off by default: Option types the layout\'s characters', () => {
    const terminal = openTerminal(terminalKeyboardSettings(undefined, 'mac').optionAsMeta);
    expect(terminal.options.macOptionIsMeta).toBe(false);
    syncOptionAsMeta(terminal, optionDown('AltLeft'));
    syncOptionAsMeta(terminal, letter(true));
    expect(terminal.options.macOptionIsMeta).toBe(false);
  });

  it('"both" is on from the start, whichever Option key is held', () => {
    const terminal = openTerminal('both');
    expect(terminal.options.macOptionIsMeta).toBe(true);
    syncOptionAsMeta(terminal, optionDown('AltRight'));
    syncOptionAsMeta(terminal, letter(true));
    expect(terminal.options.macOptionIsMeta).toBe(true);
  });

  it.each([
    ['left', 'AltLeft', 'AltRight'],
    ['right', 'AltRight', 'AltLeft'],
  ] as const)('"%s only" makes %s Meta and leaves %s typing characters', (setting, metaKey, otherKey) => {
    const terminal = openTerminal(setting);
    expect(terminal.options.macOptionIsMeta).toBe(false);

    syncOptionAsMeta(terminal, optionDown(metaKey));
    syncOptionAsMeta(terminal, letter(true));
    expect(terminal.options.macOptionIsMeta).toBe(true);
    syncOptionAsMeta(terminal, optionUp(metaKey));
    expect(terminal.options.macOptionIsMeta).toBe(false);

    syncOptionAsMeta(terminal, optionDown(otherKey));
    syncOptionAsMeta(terminal, letter(true));
    expect(terminal.options.macOptionIsMeta).toBe(false);
  });

  it('follows each Option key while both are held', () => {
    const terminal = openTerminal('left');
    syncOptionAsMeta(terminal, optionDown('AltLeft'));
    syncOptionAsMeta(terminal, optionDown('AltRight'));
    expect(terminal.options.macOptionIsMeta).toBe(true);
    syncOptionAsMeta(terminal, optionUp('AltLeft', true));
    syncOptionAsMeta(terminal, letter(true));
    expect(terminal.options.macOptionIsMeta).toBe(false);
  });

  it('forgets an Option key whose release it missed, once a key comes without Option', () => {
    const terminal = openTerminal('left');
    syncOptionAsMeta(terminal, optionDown('AltLeft'));
    syncOptionAsMeta(terminal, letter(false));
    syncOptionAsMeta(terminal, letter(true));
    expect(terminal.options.macOptionIsMeta).toBe(false);
  });

  it('a changed setting applies to the open terminal at once', () => {
    const terminal = openTerminal('off');
    applyPaneTerminalKeyboard(terminal, { kittyKeyboard: true, optionAsMeta: 'both', ctrlCCopiesSelection: false });
    expect(terminal.options.macOptionIsMeta).toBe(true);
    applyPaneTerminalKeyboard(terminal, { kittyKeyboard: true, optionAsMeta: 'right', ctrlCCopiesSelection: false });
    expect(terminal.options.macOptionIsMeta).toBe(false);
    syncOptionAsMeta(terminal, optionDown('AltRight'));
    expect(terminal.options.macOptionIsMeta).toBe(true);
    applyPaneTerminalKeyboard(terminal, { kittyKeyboard: true, optionAsMeta: 'off', ctrlCCopiesSelection: false });
    expect(terminal.options.macOptionIsMeta).toBe(false);
  });
});
