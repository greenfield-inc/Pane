/**
 * The desktop app's side of `paneTerminal.ts`: its hotkey registry and the
 * person's key bindings, for the terminal tab and Mission Control tiles.
 */
import {
  armKeySequence,
  chordForEvent,
  isHotkeyEnabledForEvent,
  isKeySequencePending,
  isTuiReleasableChordForEvent,
  startsKeySequence,
  terminalActionBindings,
} from '../stores/hotkeyStore';
import type { PaneKeyRegistry, PaneTerminalHost } from './paneTerminal';
import { rendererTerminalPlatform } from './platformUtils';

const desktopKeyRegistry: PaneKeyRegistry = {
  isCommandEnabled: isHotkeyEnabledForEvent,
  isReleasableFromTui: isTuiReleasableChordForEvent,
  isSequencePending: isKeySequencePending,
  startsSequence: startsKeySequence,
  armSequence: (event, onUnmatched) => {
    // The wait ends when the modifier is released, so ⌘K alone still clears at once.
    armKeySequence(chordForEvent(event), { onUnmatched, cancelOnModifierRelease: true });
  },
};

/** The host fields every desktop terminal view shares. */
export function desktopTerminalHost(): Pick<PaneTerminalHost, 'platform' | 'registry' | 'bindings'> {
  return {
    platform: rendererTerminalPlatform(),
    registry: desktopKeyRegistry,
    bindings: terminalActionBindings,
  };
}
