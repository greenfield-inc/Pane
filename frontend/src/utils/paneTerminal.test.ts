import { describe, expect, it, vi } from 'vitest';
import { resolveTerminalActionBindings } from '../../../shared/utils/keyboardBindings';
import { TERMINAL_NEWLINE_SEQUENCE } from '../../../shared/terminal/terminalKeyPolicy';
import {
  applyPaneTerminalKeyboard,
  handleTerminalKey,
  paneTerminalKeyboardOptions,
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

function setup(overrides: Partial<PaneTerminalHost> = {}, selection = '') {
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
  const terminal = { hasSelection: () => selection.length > 0, getSelection: () => selection };
  return { host, handle: (event: TerminalKeyEvent) => handleTerminalKey(event, terminal, host) };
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

describe('keyboard options', () => {
  it('gives every view the same xterm keyboard options', () => {
    expect(paneTerminalKeyboardOptions({ kittyKeyboard: true })).toEqual({
      allowProposedApi: true,
      vtExtensions: { kittyKeyboard: true, win32InputMode: true },
      macOptionIsMeta: false,
    });
  });

  it('applies a changed setting to an open terminal, keeping its other extensions', () => {
    const terminal = { options: { vtExtensions: { kittyKeyboard: true, win32InputMode: true }, macOptionIsMeta: false } };
    applyPaneTerminalKeyboard(terminal, { kittyKeyboard: false });
    expect(terminal.options.vtExtensions).toEqual({ kittyKeyboard: false, win32InputMode: true });
  });
});
