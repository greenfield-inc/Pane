import { useEffect } from 'react';
import { useHotkeyStore, type HotkeyDefinition } from '../stores/hotkeyStore';
import { useCommittedRef } from './useCommittedRef';

/**
 * Register a global hotkey. The shortcut is active while the component is mounted.
 *
 * IMPORTANT: Always call this hook unconditionally at the top level of your component.
 * Never wrap it in an if/else or conditional block — React hooks must be called in
 * the same order every render. Use the `enabled` callback to conditionally disable
 * the shortcut instead.
 *
 * Usage:
 *   useHotkey({
 *     id: 'open-prompt-history',
 *     label: 'Open Prompt History',
 *     keys: 'mod+p',
 *     category: 'navigation',
 *     action: () => setIsPromptHistoryOpen(true),
 *   });
 */
export function useHotkey(def: HotkeyDefinition): void {
  const register = useHotkeyStore((s) => s.register);
  const unregister = useHotkeyStore((s) => s.unregister);

  // Keep action ref stable to avoid re-registering on every render
  const actionRef = useCommittedRef(def.action);

  // Same for enabled
  const enabledRef = useCommittedRef(def.enabled);

  const disabledReasonRef = useCommittedRef(def.disabledReason);

  // Unregistered only when the command goes: registering it again under a new label keeps its place.
  useEffect(() => () => unregister(def.id), [def.id, unregister]);

  useEffect(() => {
    register({
      ...def,
      action: () => actionRef.current(),
      enabled: def.enabled ? () => enabledRef.current!() : undefined,
      disabledReason: def.disabledReason ? () => disabledReasonRef.current?.() ?? null : undefined,
    });
    // oxlint-disable-next-line react/exhaustive-deps -- def is a new object every render; its fields are listed and its callbacks are read through refs
  }, [def.id, def.keys, def.category, def.label, def.devOnly, register]);
}
