import { describe, expect, it } from 'vitest';
import {
  activePaneChords,
  appZoomForInput,
  applyAppZoom,
  isPrintKey,
  pageZoomForInput,
  createMenuKeyState,
  menuKeyTakenFromWindow,
  areKeyboardShortcutsEnabled,
  isWindowCloseInput,
  menuAcceleratorFor,
  settingsMenuAccelerator,
  isCommandPaletteShortcutEnabled,
  shouldForwardCommandPaletteShortcut,
} from './keyboardShortcuts';
import { forwardedKeydownInit } from '../../../shared/utils/forwardedKey';

describe('areKeyboardShortcutsEnabled', () => {
  it('defaults to enabled for existing configurations', () => {
    expect(areKeyboardShortcutsEnabled({})).toBe(true);
  });

  it('honors explicit enabled and disabled values', () => {
    expect(areKeyboardShortcutsEnabled({ keyboardShortcutsEnabled: true })).toBe(true);
    expect(areKeyboardShortcutsEnabled({ keyboardShortcutsEnabled: false })).toBe(false);
  });

  it('keeps the Command Palette shortcut as an optional exception', () => {
    expect(isCommandPaletteShortcutEnabled({ keyboardShortcutsEnabled: false })).toBe(true);
    expect(isCommandPaletteShortcutEnabled({
      keyboardShortcutsEnabled: false,
      commandPaletteShortcutEnabled: false,
    })).toBe(false);
    expect(isCommandPaletteShortcutEnabled({
      keyboardShortcutsEnabled: true,
      commandPaletteShortcutEnabled: false,
    })).toBe(true);
  });

  it('forwards only the exact Command Palette chord from embedded panels', () => {
    const config = { keyboardShortcutsEnabled: false, commandPaletteShortcutEnabled: true };
    const press = (code: string, mods: { shift?: boolean; alt?: boolean }) => ({
      key: code.slice(3).toLowerCase(), code, control: false, meta: true, shift: mods.shift ?? false, alt: mods.alt ?? false,
    });
    expect(shouldForwardCommandPaletteShortcut(config, press('KeyP', { shift: true }), 'mac')).toBe(true);
    expect(shouldForwardCommandPaletteShortcut(config, press('KeyP', {}), 'mac')).toBe(false);
    expect(shouldForwardCommandPaletteShortcut(config, press('KeyP', { shift: true, alt: true }), 'mac')).toBe(false);
    expect(shouldForwardCommandPaletteShortcut(config, press('KeyW', { shift: true }), 'mac')).toBe(false);
    expect(shouldForwardCommandPaletteShortcut(
      { keyboardShortcutsEnabled: false, commandPaletteShortcutEnabled: false },
      press('KeyP', { shift: true }),
      'mac',
    )).toBe(false);
    expect(shouldForwardCommandPaletteShortcut(
      { ...config, keyboardShortcutOverrides: { 'open-command-palette': 'mod+alt+p' } },
      press('KeyP', { alt: true }),
      'mac',
    )).toBe(true);
  });
});

describe('native menu keys follow the effective bindings', () => {
  it('always keeps ⌘W / Ctrl+W from the window, whichever command owns it', () => {
    const w = { key: 'w', code: 'KeyW', control: false, meta: true, shift: false, alt: false };
    expect(isWindowCloseInput(w, 'mac')).toBe(true);
    expect(isWindowCloseInput({ ...w, meta: false, control: true }, 'other')).toBe(true);
    expect(isWindowCloseInput({ ...w, meta: false, control: true }, 'mac')).toBe(false);
  });

  // #1928 review S2: Settings › Terminal offers to give Ctrl+W back to the terminal.
  it('still takes Ctrl+W once Close Tab was given back, and forwards it as a key a terminal can encode', () => {
    const input = { key: 'w', code: 'KeyW', control: true, meta: false, shift: false, alt: false };
    const config = { keyboardShortcutOverrides: { 'close-active-tab': null } };
    // No Pane command answers to the key now, yet the window must not close on it.
    expect(activePaneChords(config, 'other').has('mod+w')).toBe(false);
    expect(isWindowCloseInput(input, 'other')).toBe(true);
    // So main forwards it, with the key code xterm encodes ^W from (Electron's input has none).
    expect(forwardedKeydownInit({
      key: input.key, code: input.code, ctrlKey: input.control, metaKey: input.meta, shiftKey: input.shift, altKey: input.alt,
    })).toEqual({
      key: 'w', code: 'KeyW', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false,
      keyCode: 87, which: 87, bubbles: true, cancelable: true,
    });
  });

  it('lists the keys Pane owns, so a remap onto ⌘H or ⌘W makes the menu step aside', () => {
    const chords = activePaneChords({ keyboardShortcutOverrides: { 'toggle-sidebar': 'mod+h', 'close-active-tab': null } }, 'mac');
    expect(chords.has('mod+h')).toBe(true);
    expect(chords.has('mod+b')).toBe(false);
    expect(chords.has('mod+w')).toBe(false);
    expect(chords.has('mod+k mod+m')).toBe(false);
    expect(activePaneChords({ keyboardShortcutsEnabled: false }, 'mac').size).toBe(0);
  });

  it('shows Open Settings\' current key on the Settings item, and none when it is unassigned', () => {
    expect(settingsMenuAccelerator({}, 'mac')).toBe('CmdOrCtrl+,');
    expect(settingsMenuAccelerator({ keyboardShortcutOverrides: { 'open-settings': 'mod+shift+ArrowUp' } }, 'mac')).toBe('CmdOrCtrl+Shift+Up');
    expect(settingsMenuAccelerator({ keyboardShortcutOverrides: { 'open-settings': null } }, 'mac')).toBeNull();
    expect(menuAcceleratorFor('mod+k mod+s')).toBeNull();
    expect(menuAcceleratorFor('mod+ctrl+]')).toBe('CmdOrCtrl+Ctrl+]');
  });
});

describe('menuKeyTakenFromWindow: macOS menu keys a Pane command owns (F-2)', () => {
  const press = (code: string, keyName: string, mods: { meta?: boolean; shift?: boolean; alt?: boolean; control?: boolean } = {}) => (
    { type: 'keyDown', key: keyName, code, control: false, meta: false, shift: false, alt: false, ...mods }
  );
  const cmdH = press('KeyH', 'h', { meta: true });
  const cmdK = press('KeyK', 'k', { meta: true });
  const cmdM = press('KeyM', 'm', { meta: true });
  const cmdC = press('KeyC', 'c', { meta: true });
  const cmdQ = press('KeyQ', 'q', { meta: true });
  const cmdComma = press('Comma', ',', { meta: true });
  const cmdSemicolon = press('Semicolon', ';', { meta: true });

  it('takes ⌘H from Hide Pane once Toggle Sidebar is bound to it, and leaves it to the menu otherwise', () => {
    const remapped = { keyboardShortcutOverrides: { 'toggle-sidebar': 'mod+h' } };
    expect(menuKeyTakenFromWindow(cmdH, remapped, createMenuKeyState(), 0, 'mac')).toBe(true);
    expect(menuKeyTakenFromWindow(cmdH, {}, createMenuKeyState(), 0, 'mac')).toBe(false);
    expect(menuKeyTakenFromWindow(cmdH, { ...remapped, keyboardShortcutsEnabled: false }, createMenuKeyState(), 0, 'mac')).toBe(false);
    // ⌘Q stays Quit: no Pane command owns it.
    expect(menuKeyTakenFromWindow(cmdQ, remapped, createMenuKeyState(), 0, 'mac')).toBe(false);
  });

  it('takes the second step of ⌘K ⌘M from Window › Minimize, but not a plain ⌘M', () => {
    const state = createMenuKeyState();
    expect(menuKeyTakenFromWindow(cmdK, {}, state, 1_000, 'mac')).toBe(false);
    expect(menuKeyTakenFromWindow(cmdM, {}, state, 1_100, 'mac')).toBe(true);
    expect(menuKeyTakenFromWindow(cmdM, {}, state, 1_200, 'mac')).toBe(false);
    const late = createMenuKeyState();
    menuKeyTakenFromWindow(cmdK, {}, late, 1_000, 'mac');
    expect(menuKeyTakenFromWindow(cmdM, {}, late, 4_000, 'mac')).toBe(false);
  });

  it('follows Open Settings onto the Settings item\'s key', () => {
    expect(menuKeyTakenFromWindow(cmdComma, {}, createMenuKeyState(), 0, 'mac')).toBe(true);
    const moved = { keyboardShortcutOverrides: { 'open-settings': 'mod+;' } };
    expect(menuKeyTakenFromWindow(cmdSemicolon, moved, createMenuKeyState(), 0, 'mac')).toBe(true);
    expect(menuKeyTakenFromWindow(cmdComma, moved, createMenuKeyState(), 0, 'mac')).toBe(false);
  });

  it('leaves text-editing keys to the Edit menu even when a Pane command is bound to them', () => {
    const onCopy = { keyboardShortcutOverrides: { 'toggle-sidebar': 'mod+c' } };
    expect(menuKeyTakenFromWindow(cmdC, onCopy, createMenuKeyState(), 0, 'mac')).toBe(false);
  });

  it('takes nothing off macOS, where there is no menu bar', () => {
    const remapped = { keyboardShortcutOverrides: { 'toggle-sidebar': 'mod+h' } };
    expect(menuKeyTakenFromWindow({ ...cmdH, meta: false, control: true }, remapped, createMenuKeyState(), 0, 'other')).toBe(false);
  });
});

describe('appZoomForInput: View › Zoom keys main answers on Pane\'s window (T-125)', () => {
  const press = (code: string, keyName: string, mods: { meta?: boolean; shift?: boolean; alt?: boolean; control?: boolean } = {}) => (
    { type: 'keyDown', key: keyName, code, control: false, meta: false, shift: false, alt: false, ...mods }
  );

  it('zooms in on a plain ⌘=, which the menu\'s CmdOrCtrl+Plus (⌘⇧=) never matched', () => {
    expect(appZoomForInput(press('Equal', '=', { meta: true }), {}, 'mac')).toBe('in');
    expect(appZoomForInput(press('Equal', '+', { meta: true, shift: true }), {}, 'mac')).toBe('in');
    expect(appZoomForInput(press('NumpadAdd', '+', { meta: true }), {}, 'mac')).toBe('in');
  });

  it('zooms out on ⌘- and back to actual size on ⌘⇧0', () => {
    expect(appZoomForInput(press('Minus', '-', { meta: true }), {}, 'mac')).toBe('out');
    expect(appZoomForInput(press('Digit0', ')', { meta: true, shift: true }), {}, 'mac')).toBe('reset');
  });

  it('leaves ⌘0 to Focus Sidebar, key-up and plain = to the page', () => {
    expect(appZoomForInput(press('Digit0', '0', { meta: true }), {}, 'mac')).toBeNull();
    expect(appZoomForInput({ ...press('Equal', '=', { meta: true }), type: 'keyUp' }, {}, 'mac')).toBeNull();
    expect(appZoomForInput(press('Equal', '='), {}, 'mac')).toBeNull();
  });

  it('works with Pane\'s keys off, and leaves a key the person bound to a Pane command to it', () => {
    expect(appZoomForInput(press('Equal', '=', { meta: true }), { keyboardShortcutsEnabled: false }, 'mac')).toBe('in');
    const bound = { keyboardShortcutOverrides: { 'toggle-sidebar': 'mod+=' } };
    expect(appZoomForInput(press('Equal', '=', { meta: true }), bound, 'mac')).toBeNull();
    expect(appZoomForInput(press('Equal', '=', { meta: true }), { ...bound, keyboardShortcutsEnabled: false }, 'mac')).toBe('in');
  });

  it('zooms nothing off macOS, where there is no View menu', () => {
    expect(appZoomForInput(press('Equal', '=', { control: true }), {}, 'other')).toBeNull();
  });

  it('zooms a focused browser tab\'s page by the same keys, on every platform, and leaves bound keys alone', () => {
    expect(pageZoomForInput(press('Equal', '=', { meta: true }), {}, 'mac')).toBe('in');
    expect(pageZoomForInput(press('Minus', '-', { control: true }), {}, 'other')).toBe('out');
    expect(pageZoomForInput(press('Digit0', ')', { control: true, shift: true }), {}, 'other')).toBe('reset');
    // ⌘0 stays Focus Sidebar, in a browser tab too.
    expect(pageZoomForInput(press('Digit0', '0', { meta: true }), {}, 'mac')).toBeNull();
    const bound = { keyboardShortcutOverrides: { 'toggle-sidebar': 'mod+=' } };
    expect(pageZoomForInput(press('Equal', '=', { meta: true }), bound, 'mac')).toBeNull();
  });

  it('prints a focused browser tab, and leaves the key to a Pane command the person bound it to', () => {
    expect(isPrintKey(press('KeyP', 'p', { meta: true }), {}, 'mac')).toBe(true);
    expect(isPrintKey(press('KeyP', 'p', { control: true }), {}, 'other')).toBe(true);
    expect(isPrintKey(press('KeyP', 'p', { control: true }), {}, 'mac')).toBe(false);
    expect(isPrintKey(press('KeyP', 'P', { meta: true, shift: true }), {}, 'mac')).toBe(false);
    expect(isPrintKey(press('KeyP', 'p', { meta: true }), { keyboardShortcutOverrides: { 'toggle-sidebar': 'mod+p' } }, 'mac')).toBe(false);
  });

  it('steps half a zoom level like Electron\'s zoom roles, and Actual Size returns to level 0', () => {
    let level = 0;
    const contents = { getZoomLevel: () => level, setZoomLevel: (next: number) => { level = next; } };
    applyAppZoom(contents, 'in');
    applyAppZoom(contents, 'in');
    expect(level).toBe(1);
    applyAppZoom(contents, 'out');
    expect(level).toBe(0.5);
    applyAppZoom(contents, 'reset');
    expect(level).toBe(0);
  });
});
