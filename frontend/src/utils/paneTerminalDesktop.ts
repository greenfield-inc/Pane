/**
 * The desktop app's side of `paneTerminal.ts`: its hotkey registry, the
 * person's key bindings and their keyboard settings, for the terminal tab and
 * Mission Control tiles.
 */
import { useMemo } from 'react';
import { terminalKeyboardSettings } from '../../../shared/terminal/terminalKeyPolicy';
import { useConfigStore } from '../stores/configStore';
import {
  armKeySequence,
  chordForEvent,
  isHotkeyEnabledForEvent,
  isKeySequencePending,
  isTuiReleasableChordForEvent,
  startsKeySequence,
  terminalActionBindings,
} from '../stores/hotkeyStore';
import type { PaneKeyRegistry, PaneTerminalHost, PaneTerminalKeyboard } from './paneTerminal';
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

/**
 * The person's terminal keyboard settings on this computer. A program has to
 * ask for the kitty protocol (CSI > flags u), so that setting only changes
 * what reaches programs that requested enhanced reporting. Apply a change to
 * an open terminal with `applyPaneTerminalKeyboard`.
 */
export function useDesktopTerminalKeyboard(): PaneTerminalKeyboard {
  const kittyKeyboardEnabled = useConfigStore(state => state.config?.kittyKeyboardEnabled);
  const terminalOptionAsMeta = useConfigStore(state => state.config?.terminalOptionAsMeta);
  const terminalCtrlCCopiesSelection = useConfigStore(state => state.config?.terminalCtrlCCopiesSelection);
  return useMemo(
    () => terminalKeyboardSettings(
      { kittyKeyboardEnabled, terminalOptionAsMeta, terminalCtrlCCopiesSelection },
      rendererTerminalPlatform(),
    ),
    [kittyKeyboardEnabled, terminalOptionAsMeta, terminalCtrlCCopiesSelection],
  );
}

/** The host fields every desktop terminal view shares. */
export function desktopTerminalHost(): Pick<PaneTerminalHost, 'platform' | 'registry' | 'bindings'> {
  return {
    platform: rendererTerminalPlatform(),
    registry: desktopKeyRegistry,
    bindings: terminalActionBindings,
  };
}
