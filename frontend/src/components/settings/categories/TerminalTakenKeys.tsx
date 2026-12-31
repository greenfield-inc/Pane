import { useMemo, useRef } from 'react';
import { Button } from '../../ui/Button';
import { Kbd } from '../../ui/Kbd';
import { SettingRow } from '../SettingRow';
import type { SettingsPersistence } from '../useSettingsPersistence';
import { useActiveProjectEnvironment } from '../../../hooks/useActiveProjectEnvironment';
import { areKeyboardShortcutsEnabled, isCommandPaletteShortcutEnabled, useConfigStore } from '../../../stores/configStore';
import { formatKeyDisplay } from '../../../utils/hotkeyUtils';
import { resolveShortcutEnvironment } from '../../../utils/shortcutMap';
import { createKeyChangeQueue, giveKeyBack, restoreKey, terminalTakenKeys } from '../../../utils/terminalTakenKeys';
import { terminalKeyPlatform, type TerminalPlatform } from '../../../../../shared/terminal/terminalKeyPolicy';

const HOST_PLATFORM = { mac: 'darwin', windows: 'win32', linux: 'linux' } satisfies Record<TerminalPlatform, string>;

interface TerminalTakenKeysProps {
  persistence: SettingsPersistence;
  platform: TerminalPlatform;
}

/** Settings › Terminal: the keys Pane takes from a focused terminal, each one click to give back. */
export function TerminalTakenKeys({ persistence, platform }: TerminalTakenKeysProps) {
  const config = persistence.config!;
  const projectEnvironment = useActiveProjectEnvironment();
  const mac = platform === 'mac';
  const shortcutsEnabled = areKeyboardShortcutsEnabled(config);
  const keys = useMemo(() => terminalTakenKeys({
    overridesRaw: config.keyboardShortcutOverrides,
    terminalShortcuts: config.terminalShortcuts,
    customCommands: config.customCommands,
    sessionGroupsEnabled: config.sessionGroupsEnabled,
    environment: resolveShortcutEnvironment(projectEnvironment, HOST_PLATFORM[platform]),
    keyPlatform: terminalKeyPlatform(platform),
    shortcutsEnabled,
    searchShortcutEnabled: isCommandPaletteShortcutEnabled(config),
  }), [config, projectEnvironment, platform, shortcutsEnabled]);

  const { saveConfig } = persistence;
  const saveConfigRef = useRef(saveConfig);
  saveConfigRef.current = saveConfig;
  // One queue for the row: a click made before the last save returned is applied on top of it.
  const queueRef = useRef<ReturnType<typeof createKeyChangeQueue> | null>(null);
  queueRef.current ??= createKeyChangeQueue(
    () => useConfigStore.getState().config?.keyboardShortcutOverrides,
    overrides => saveConfigRef.current('terminal-taken-keys', { keyboardShortcutOverrides: overrides }),
  );
  const save = (change: typeof giveKeyBack, id: string) => void queueRef.current?.(change, id);

  return (
    <SettingRow
      settingId="terminal-taken-keys"
      label="Keys Pane takes from the terminal"
      description={shortcutsEnabled
        ? 'In a focused terminal these keys run a Pane command (while it is available) or a terminal action such as copy and paste, instead of reaching the program. Every other key goes to the program. Give a key back and the program receives it; its command then has no key until you restore it.'
        : 'Pane keyboard shortcuts are off in Settings › Shortcuts, so the program in a terminal receives every key except the ones listed here.'}
      saveState={persistence.saveStates['terminal-taken-keys']}
      align="start"
      details={(
        <div className="space-y-3">
          {keys.taken.length === 0 ? (
            <p className="text-xs text-text-tertiary">Pane takes no keys from the terminal.</p>
          ) : (
            <ul aria-label="Keys Pane takes from the terminal" className="max-h-80 divide-y divide-border-secondary overflow-y-auto rounded-md border border-border-secondary">
              {keys.taken.map(key => (
                <li key={key.id} data-taken-key={key.id} className="flex min-h-10 items-center gap-3 px-3 py-1.5">
                  <span className="w-32 shrink-0"><Kbd size="sm">{formatKeyDisplay(key.chord, mac)}</Kbd></span>
                  <span className="min-w-0 flex-1 text-sm text-text-secondary">
                    {key.label}
                    {key.inFullScreenPrograms && <span className="ml-2 text-xs text-text-tertiary">also in full-screen programs</span>}
                  </span>
                  {key.canGiveBack ? (
                    <Button type="button" variant="secondary" size="sm" aria-label={`Give ${formatKeyDisplay(key.chord, mac)} back to the terminal (${key.label})`} onClick={() => save(giveKeyBack, key.id)}>
                      Give back
                    </Button>
                  ) : (
                    <span className="text-xs text-text-tertiary">Snippet: turn off in Shortcuts</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {keys.givenBack.length > 0 && (
            <div>
              <div className="mb-1 text-xs font-medium text-text-tertiary">Given back to the terminal</div>
              <ul aria-label="Keys given back to the terminal" className="divide-y divide-border-secondary rounded-md border border-border-secondary">
                {keys.givenBack.map(key => (
                  <li key={key.id} data-given-back-key={key.id} className="flex min-h-10 items-center gap-3 px-3 py-1.5">
                    <span className="w-32 shrink-0"><Kbd size="sm">{formatKeyDisplay(key.defaultChord, mac)}</Kbd></span>
                    <span className="min-w-0 flex-1 text-sm text-text-secondary">{key.label}</span>
                    {key.canRestore ? (
                      <Button type="button" variant="secondary" size="sm" aria-label={`Restore ${formatKeyDisplay(key.defaultChord, mac)} to ${key.label}`} onClick={() => save(restoreKey, key.id)}>
                        Restore
                      </Button>
                    ) : (
                      <span className="text-xs text-text-tertiary">Key now in use: set one in Shortcuts</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    >
      <span className="text-xs text-text-tertiary">{keys.taken.length} {keys.taken.length === 1 ? 'key' : 'keys'}</span>
    </SettingRow>
  );
}
