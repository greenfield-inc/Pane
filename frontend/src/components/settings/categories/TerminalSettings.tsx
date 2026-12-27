import { AT_TERMINAL_LINE_COUNT_PRESETS } from '../../../types/settings';
import { DEFAULT_TERMINAL_FONT_SIZE } from '../../../../../shared/types/appearance';
import { useEffect, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { IconButton } from '../../ui/Button';
import { Input } from '../../ui/Input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../ui/Select';
import { SettingsSection } from '../../ui/SettingsSection';
import { SettingRow, SettingsPage } from '../SettingRow';
import { ImmediateToggle, SegmentedControl } from '../SettingsControls';
import type { SettingsPersistence } from '../useSettingsPersistence';
import type { PreferredShell, PreferredTerminalPowerMode } from '../../../../../shared/types/config';
import { isCopyOnSelectEnabled } from '../../../stores/configStore';
import { useHostShellSettings } from '../../../hooks/useHostShellSettings';
import { rendererTerminalPlatform } from '../../../utils/platformUtils';
import { TerminalTakenKeys } from './TerminalTakenKeys';
import { terminalKeyboardSettings, type TerminalOptionAsMeta, type TerminalPlatform } from '../../../../../shared/terminal/terminalKeyPolicy';

const OPTION_AS_META_OPTIONS: ReadonlyArray<{ id: TerminalOptionAsMeta; label: string }> = [
  { id: 'off', label: 'Off' },
  { id: 'both', label: 'Both' },
  { id: 'left', label: 'Left only' },
  { id: 'right', label: 'Right only' },
];

interface TerminalSettingsProps {
  persistence: SettingsPersistence;
  systemMonoFonts: string[];
  /** The computer this window runs on. A setting for one platform is shown only there. */
  platform?: TerminalPlatform;
}

export function TerminalSettings({ persistence, systemMonoFonts, platform = rendererTerminalPlatform() }: TerminalSettingsProps) {
  const config = persistence.config!;
  const hostShell = useHostShellSettings();
  const savePreferredShell = (value: string) => {
    // SAFETY: Select options use only PreferredShell identifiers supplied by the backend.
    return persistence.runSave('terminal-shell', () => hostShell.setPreferredShell(value as PreferredShell));
  };
  const fontFamily = config.terminalFontFamily ?? 'Geist Mono';
  const [customFont, setCustomFont] = useState(fontFamily);
  useEffect(() => setCustomFont(fontFamily), [fontFamily]);
  // The current font always has an option, so the select never shows blank for the
  // bundled default or a custom name. Dot-prefixed families are hidden system fonts.
  const fontOptions = [...new Set([fontFamily, ...systemMonoFonts.filter((font) => !font.startsWith('.'))])];
  const fontSize = config.terminalFontSize ?? DEFAULT_TERMINAL_FONT_SIZE;
  const isRemoteMode = config.remoteDaemon?.client.mode === 'remote';
  const referencesEnabled = config.terminalReferencesEnabled !== false;

  return (
    <SettingsPage title="Terminal" description="Defaults for terminal panels across all projects.">
      <SettingsSection title="Display">
        <SettingRow
          settingId="terminal-font-family"
          label="Font family"
          description="Choose an enumerated monospace font or enter a custom installed font name. Nerd Font symbols remain available."
          saveState={persistence.saveStates['terminal-font-family']}
          align="start"
        >
          <div className="w-full space-y-2 sm:w-72">
            {systemMonoFonts.length > 0 && (
              <Select
                value={fontFamily}
                onValueChange={(value) => void persistence.saveConfig('terminal-font-family', { terminalFontFamily: value })}
              >
                <SelectTrigger aria-label="Terminal font family"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {fontOptions.map((font) => <SelectItem key={font} value={font}>{font}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
            <Input
              aria-label="Custom terminal font family"
              value={customFont}
              onChange={(event) => setCustomFont(event.target.value)}
              onBlur={() => {
                const next = customFont.trim();
                if (next && next !== config.terminalFontFamily) {
                  void persistence.saveConfig('terminal-font-family', { terminalFontFamily: next });
                }
              }}
              placeholder="Geist Mono"
              fullWidth
            />
          </div>
        </SettingRow>
        <SettingRow
          settingId="terminal-font-size"
          label="Font size"
          description="Use a terminal font size from 10px to 24px."
          saveState={persistence.saveStates['terminal-font-size']}
        >
          <div className="flex items-center gap-2">
            <IconButton
              type="button"
              aria-label="Decrease terminal font size"
              icon={<Minus className="h-4 w-4" />}
              variant="secondary"
              size="sm"
              disabled={fontSize <= 10}
              onClick={() => void persistence.saveConfig('terminal-font-size', { terminalFontSize: fontSize - 1 })}
            />
            <span className="w-12 text-center text-sm font-medium text-text-primary">{fontSize}px</span>
            <IconButton
              type="button"
              aria-label="Increase terminal font size"
              icon={<Plus className="h-4 w-4" />}
              variant="secondary"
              size="sm"
              disabled={fontSize >= 24}
              onClick={() => void persistence.saveConfig('terminal-font-size', { terminalFontSize: fontSize + 1 })}
            />
          </div>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Performance">
        <SettingRow
          settingId="terminal-power-mode"
          label="Terminal power mode"
          description="Performance keeps mounted terminals live. Battery Saver suspends inactive rendering and prefers low-power GPU behavior where available. Restart Pane after changing this setting."
          saveState={persistence.saveStates['terminal-power-mode']}
        >
          <SegmentedControl<PreferredTerminalPowerMode>
            label="Terminal power mode"
            value={config.terminalPowerMode ?? 'performance'}
            options={[{ id: 'performance', label: 'Performance' }, { id: 'batterySaver', label: 'Battery Saver' }]}
            onChange={(value) => void persistence.saveConfig('terminal-power-mode', { terminalPowerMode: value })}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Tabs">
        <SettingRow
          settingId="terminal-confirm-close"
          label="Confirm before closing a busy terminal"
          description="Ask before closing a tab if a process is running or Pane can’t tell. This includes agents waiting for input and background jobs."
          saveState={persistence.saveStates['terminal-confirm-close']}
        >
          <ImmediateToggle
            label="Confirm before closing a busy terminal"
            value={config.terminalConfirmClose !== false}
            onSave={(value) => persistence.saveConfig('terminal-confirm-close', { terminalConfirmClose: value })}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Keyboard">
        {platform === 'mac' && (
          <SettingRow
            settingId="terminal-option-as-meta"
            label="Option as Meta"
            description="Option with a key sends Escape and the key, so Option+B and Option+F move by word in a shell. Off leaves Option typing your layout's characters. Left only or Right only keeps the other Option key for those characters."
            saveState={persistence.saveStates['terminal-option-as-meta']}
            align="start"
          >
            <SegmentedControl<TerminalOptionAsMeta>
              label="Option as Meta"
              columns={4}
              value={terminalKeyboardSettings(config, 'mac').optionAsMeta}
              options={OPTION_AS_META_OPTIONS}
              onChange={(value) => void persistence.saveConfig('terminal-option-as-meta', { terminalOptionAsMeta: value })}
            />
          </SettingRow>
        )}
        <TerminalTakenKeys persistence={persistence} platform={platform} />
      </SettingsSection>

      <SettingsSection title="Selection">
        {platform === 'windows' && (
          <SettingRow
            settingId="terminal-ctrl-c-copies-selection"
            label="Ctrl+C copies selected text"
            description="With text selected, Ctrl+C copies it and clears the selection; with nothing selected it interrupts the program as usual. Turn this off to make Ctrl+C always interrupt. Ctrl+Shift+C copies either way."
            saveState={persistence.saveStates['terminal-ctrl-c-copies-selection']}
          >
            <ImmediateToggle
              label="Ctrl+C copies selected text"
              value={config.terminalCtrlCCopiesSelection !== false}
              onSave={(value) => persistence.saveConfig('terminal-ctrl-c-copies-selection', { terminalCtrlCCopiesSelection: value })}
            />
          </SettingRow>
        )}
        <SettingRow
          settingId="terminal-copy-on-select"
          label="Copy on select"
          description={isRemoteMode
            ? 'Always on while connected to a remote Pane, so the text lands on this computer\'s clipboard.'
            : 'Selecting text copies it at once, instead of showing a Copy button. Right-click still offers every clipboard option.'}
          saveState={persistence.saveStates['terminal-copy-on-select']}
          disabled={isRemoteMode}
        >
          <ImmediateToggle
            label="Copy on select"
            value={isCopyOnSelectEnabled(config)}
            disabled={isRemoteMode}
            onSave={(value) => persistence.saveConfig('terminal-copy-on-select', { terminalCopyOnSelect: value })}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Terminal references" description="Type @ in a terminal to paste scrollback from another terminal in the same pane.">
        <SettingRow
          settingId="terminal-references-enabled"
          label="Reference terminals with @"
          description="Typing @ at the start of a word opens a picker of the pane's other terminals. When off, @ is typed like any other character."
          saveState={persistence.saveStates['terminal-references-enabled']}
        >
          <ImmediateToggle
            label="Reference terminals with @"
            value={referencesEnabled}
            onSave={(value) => persistence.saveConfig('terminal-references-enabled', { terminalReferencesEnabled: value })}
          />
        </SettingRow>
        <SettingRow
          settingId="terminal-reference-paste-mode"
          label="Paste mode"
          description="Paste clean scrollback text directly or write it to a file and insert a reference."
          saveState={persistence.saveStates['terminal-reference-paste-mode']}
          disabled={!referencesEnabled}
        >
          <SegmentedControl
            label="Default terminal reference paste mode"
            disabled={!referencesEnabled}
            value={persistence.preferences.atTerminalPasteMode}
            options={[{ id: 'raw', label: 'Raw paste' }, { id: 'embed', label: 'Embed file' }]}
            onChange={(value) => void persistence.savePreference('atTerminalPasteMode', value)}
          />
        </SettingRow>
        <SettingRow
          settingId="terminal-reference-line-count"
          label="Line count"
          description="Default number of scrollback lines to include."
          saveState={persistence.saveStates['terminal-reference-line-count']}
          disabled={!referencesEnabled}
        >
          <SegmentedControl
            label="Default terminal reference line count"
            disabled={!referencesEnabled}
            value={persistence.preferences.atTerminalLineCount}
            columns={4}
            options={AT_TERMINAL_LINE_COUNT_PRESETS.map((value) => ({ id: value, label: value === -1 ? 'All' : String(value) }))}
            onChange={(value) => void persistence.savePreference('atTerminalLineCount', value)}
          />
        </SettingRow>
      </SettingsSection>

      {hostShell.shells.length > 0 && (
        <SettingsSection title="Windows shell">
          <SettingRow
            settingId="terminal-shell"
            label="Default shell"
            description="Choose the shell used by new terminal panels on Windows."
            saveState={persistence.saveStates['terminal-shell']}
          >
            <div className="w-full min-w-[220px] sm:w-72">
              <Select
                value={hostShell.preferredShell}
                onValueChange={(value) => void savePreferredShell(value)}
              >
                <SelectTrigger aria-label="Default Windows terminal shell"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Auto-detect (Git Bash preferred)</SelectItem>
                  {hostShell.shells.map((shell) => <SelectItem key={shell.id} value={shell.id}>{shell.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </SettingRow>
        </SettingsSection>
      )}
    </SettingsPage>
  );
}
