import { useEffect, useRef } from 'react';
import { useConfigStore } from '../stores/configStore';
import type { HotkeyId } from '../../../shared/constants/keyboardShortcuts';
import { useHotkeyStore } from '../stores/hotkeyStore';
import { focusedTerminalPanelId } from '../utils/focusedTerminal';
import { sendTerminalInput } from '../utils/terminalInput';

export function useTerminalShortcuts(): void {
  const config = useConfigStore((s) => s.config);
  const register = useHotkeyStore((s) => s.register);
  const unregister = useHotkeyStore((s) => s.unregister);
  const registeredIdsRef = useRef<string[]>([]);

  useEffect(() => {
    // Unregister previous shortcuts
    for (const id of registeredIdsRef.current) {
      unregister(id);
    }
    registeredIdsRef.current = [];

    const shortcuts = config?.terminalShortcuts ?? [];
    for (const shortcut of shortcuts) {
      if (!shortcut.enabled) continue;
      const hotkeyId: HotkeyId = `terminal-shortcut-${shortcut.id}`;
      register({
        id: hotkeyId,
        label: shortcut.label || `Shortcut (${shortcut.key})`,
        keys: `mod+alt+${shortcut.key}`,
        category: 'shortcuts',
        // Only while a terminal is typed into: the text goes to that terminal,
        // never to the clipboard, so what the person copied stays there.
        enabled: () => focusedTerminalPanelId(document.activeElement) !== undefined,
        action: () => {
          const panelId = focusedTerminalPanelId(document.activeElement);
          if (panelId) sendTerminalInput(panelId, shortcut.text);
        },
      });
      registeredIdsRef.current.push(hotkeyId);
    }

    return () => {
      for (const id of registeredIdsRef.current) {
        unregister(id);
      }
      registeredIdsRef.current = [];
    };
  }, [config?.terminalShortcuts, register, unregister]);
}
