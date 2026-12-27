import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TerminalSettings } from './TerminalSettings';
import { SETTINGS_CATEGORIES, settingDomId, terminalSettingsFor } from '../catalog';
import type { SettingsPersistence } from '../useSettingsPersistence';
import { DEFAULT_SETTINGS_PREFERENCES } from '../../../types/settings';
import type { AppConfig } from '../../../../../shared/types/config';
import { createDefaultRemoteDaemonConfig } from '../../../../../shared/types/remoteDaemon';

function createPersistence(config: AppConfig = {}): SettingsPersistence {
  return {
    config,
    isLoading: false,
    configError: null,
    fetchConfig: () => Promise.resolve(config),
    saveConfig: () => Promise.resolve(true),
    runSave: () => Promise.resolve(true),
    saveStates: {},
    reportSaveError: () => undefined,
    preferences: DEFAULT_SETTINGS_PREFERENCES,
    preferencesLoading: false,
    savePreference: () => Promise.resolve(true),
  };
}

function render(config: AppConfig = {}): string {
  return renderToStaticMarkup(<TerminalSettings persistence={createPersistence(config)} systemMonoFonts={[]} />);
}

function toggle(markup: string, label: string): string {
  const match = new RegExp(`<button[^>]*role="switch"[^>]*aria-label="${label}"[^>]*>`).exec(markup);
  if (!match) {
    throw new Error(`${label} switch not rendered`);
  }
  return match[0];
}

const copyOnSelectSwitch = (markup: string) => toggle(markup, 'Copy on select');
const referencesSwitch = (markup: string) => toggle(markup, 'Reference terminals with @');

it('asks before closing a busy terminal by default and honors the saved opt-out', () => {
  const label = 'Confirm before closing a busy terminal';
  expect(toggle(render(), label)).toContain('aria-checked="true"');
  expect(toggle(render({ terminalConfirmClose: false }), label)).toContain('aria-checked="false"');
});

describe('TerminalSettings Copy on select', () => {
  it('registers terminal-copy-on-select under Terminal', () => {
    const terminal = SETTINGS_CATEGORIES.find((category) => category.id === 'terminal');
    expect(terminal?.settingIds).toContain('terminal-copy-on-select');
  });

  it('is off when absent', () => {
    const markup = render();

    expect(markup).toContain(`id="${settingDomId('terminal-copy-on-select')}"`);
    expect(copyOnSelectSwitch(markup)).toContain('aria-checked="false"');
  });

  it('shows the saved choice', () => {
    expect(copyOnSelectSwitch(render({ terminalCopyOnSelect: true }))).toContain('aria-checked="true"');
  });

  it('is on and locked while connected to a remote Pane', () => {
    const remoteDaemon = createDefaultRemoteDaemonConfig();
    const markup = render({ remoteDaemon: { ...remoteDaemon, client: { ...remoteDaemon.client, mode: 'remote' } } });
    const toggle = copyOnSelectSwitch(markup);

    expect(toggle).toContain('aria-checked="true"');
    expect(toggle).toContain('disabled=""');
    expect(markup).toContain('Always on while connected to a remote Pane');
  });
});

describe('TerminalSettings Option as Meta', () => {
  const renderOn = (platform: 'mac' | 'windows' | 'linux', config: AppConfig = {}) =>
    renderToStaticMarkup(<TerminalSettings persistence={createPersistence(config)} systemMonoFonts={[]} platform={platform} />);
  const checked = (markup: string) => {
    const group = markup.match(/role="radiogroup" aria-label="Option as Meta"[^>]*>(.*?)<\/div>/)?.[1] ?? '';
    return (group.match(/<button[^>]*aria-checked="true"[^>]*>([^<]*)</) ?? [])[1];
  };

  it('is in the Terminal category and its search words on macOS only', () => {
    const mac = terminalSettingsFor('mac');
    expect(mac.settingIds).toContain('terminal-option-as-meta');
    expect(mac.aliases).toEqual(expect.arrayContaining(['option', 'meta', 'alt']));
    for (const platform of ['windows', 'linux'] as const) {
      const other = terminalSettingsFor(platform);
      expect(other.settingIds).not.toContain('terminal-option-as-meta');
      for (const word of ['option', 'meta', 'alt']) expect(other.aliases).not.toContain(word);
    }
  });

  it('treats a saved value outside the four as Off', () => {
    // SAFETY: a hand-edited settings file can hold any string here.
    const edited = { terminalOptionAsMeta: 'on' as AppConfig['terminalOptionAsMeta'] };
    expect(checked(renderOn('mac', edited))).toBe('Off');
  });

  it('is shown on macOS, off when absent', () => {
    const markup = renderOn('mac');
    expect(markup).toContain(`id="${settingDomId('terminal-option-as-meta')}"`);
    expect(checked(markup)).toBe('Off');
    for (const label of ['Off', 'Both', 'Left only', 'Right only']) expect(markup).toContain(`>${label}</button>`);
  });

  it('shows the saved choice', () => {
    expect(checked(renderOn('mac', { terminalOptionAsMeta: 'left' }))).toBe('Left only');
    expect(checked(renderOn('mac', { terminalOptionAsMeta: 'both' }))).toBe('Both');
  });

  it.each(['windows', 'linux'] as const)('is not shown on %s, even with a value carried from a Mac', (platform) => {
    const markup = renderOn(platform, { terminalOptionAsMeta: 'both' });
    expect(markup).not.toContain(settingDomId('terminal-option-as-meta'));
    expect(markup).not.toContain('Option as Meta');
  });
});

describe('TerminalSettings Ctrl+C copies selected text', () => {
  const renderOn = (platform: 'mac' | 'windows' | 'linux', config: AppConfig = {}) =>
    renderToStaticMarkup(<TerminalSettings persistence={createPersistence(config)} systemMonoFonts={[]} platform={platform} />);

  it('is in the Terminal category and its search words on Windows only', () => {
    const windows = terminalSettingsFor('windows');
    expect(windows.settingIds).toContain('terminal-ctrl-c-copies-selection');
    expect(windows.aliases).toEqual(expect.arrayContaining(['ctrl+c', 'interrupt']));
    for (const platform of ['mac', 'linux'] as const) {
      const other = terminalSettingsFor(platform);
      expect(other.settingIds).not.toContain('terminal-ctrl-c-copies-selection');
      for (const word of ['ctrl+c', 'interrupt']) expect(other.aliases).not.toContain(word);
    }
  });

  it('is shown on Windows, on when absent', () => {
    const markup = renderOn('windows');
    expect(markup).toContain(`id="${settingDomId('terminal-ctrl-c-copies-selection')}"`);
    expect(toggle(markup, 'Ctrl\\+C copies selected text')).toContain('aria-checked="true"');
  });

  it('shows the saved choice', () => {
    expect(toggle(renderOn('windows', { terminalCtrlCCopiesSelection: false }), 'Ctrl\\+C copies selected text')).toContain('aria-checked="false"');
  });

  it.each(['mac', 'linux'] as const)('is not shown on %s', (platform) => {
    const markup = renderOn(platform, { terminalCtrlCCopiesSelection: true });
    expect(markup).not.toContain(settingDomId('terminal-ctrl-c-copies-selection'));
    expect(markup).not.toContain('copies selected text');
  });
});

describe('TerminalSettings keys Pane takes from the terminal', () => {
  const renderOn = (platform: 'mac' | 'windows' | 'linux', config: AppConfig = {}) =>
    renderToStaticMarkup(<TerminalSettings persistence={createPersistence(config)} systemMonoFonts={[]} platform={platform} />);
  const takenRow = (markup: string, id: string) => markup.match(new RegExp(`<li[^>]*data-taken-key="${id}"[^>]*>.*?</li>`))?.[0];
  const givenBackRow = (markup: string, id: string) => markup.match(new RegExp(`<li[^>]*data-given-back-key="${id}"[^>]*>.*?</li>`))?.[0];

  it('registers terminal-taken-keys under Terminal on every platform', () => {
    for (const platform of ['mac', 'windows', 'linux'] as const) {
      const terminal = terminalSettingsFor(platform);
      expect(terminal.settingIds).toContain('terminal-taken-keys');
      expect(terminal.aliases).toEqual(expect.arrayContaining(['keyboard', 'keys']));
    }
  });

  it.each(['mac', 'windows', 'linux'] as const)('%s: lists each key with its command and a Give back button', (platform) => {
    const markup = renderOn(platform);
    expect(markup).toContain(`id="${settingDomId('terminal-taken-keys')}"`);
    const row = takenRow(markup, 'toggle-sidebar');
    expect(row).toContain('Toggle Sidebar');
    expect(row).toContain(platform === 'mac' ? '\u2318B' : 'Ctrl+B');
    expect(row).toContain('Give back');
  });

  it('lists the terminal\'s own keys, and leaves out commands that never leave a terminal', () => {
    const markup = renderOn('windows');
    expect(takenRow(markup, 'terminal-copy')).toContain('Give back');
    expect(takenRow(markup, 'terminal-paste')).toContain('also in full-screen programs');
    expect(takenRow(markup, 'toggle-expand-tab')).toBeUndefined();
  });

  it('moves a key given back to its own list, with Restore', () => {
    const markup = renderOn('windows', { keyboardShortcutOverrides: { 'toggle-sidebar': null } });
    expect(takenRow(markup, 'toggle-sidebar')).toBeUndefined();
    const row = givenBackRow(markup, 'toggle-sidebar');
    expect(row).toContain('Toggle Sidebar');
    expect(row).toContain('Ctrl+B');
    expect(row).toContain('Restore');
  });

  it('with Pane shortcuts off, lists copy and paste, and the Search key if that was left on', () => {
    const searchOn = renderOn('windows', { keyboardShortcutsEnabled: false });
    expect(takenRow(searchOn, 'toggle-sidebar')).toBeUndefined();
    expect(takenRow(searchOn, 'terminal-clear')).toBeUndefined();
    expect(takenRow(searchOn, 'open-command-palette')).toBeDefined();
    expect(takenRow(searchOn, 'terminal-paste')).toBeDefined();
    expect(searchOn).toContain('Pane keyboard shortcuts are off');

    const searchOff = renderOn('windows', { keyboardShortcutsEnabled: false, commandPaletteShortcutEnabled: false });
    expect(takenRow(searchOff, 'open-command-palette')).toBeUndefined();
    expect(takenRow(searchOff, 'terminal-copy')).toBeDefined();
  });
});

const REFERENCE_GROUPS = ['Default terminal reference paste mode', 'Default terminal reference line count'];

function radios(markup: string, groupLabel: string) {
  const group = markup.match(new RegExp(`role="radiogroup" aria-label="${groupLabel}"[^>]*>(.*?)</div>`))?.[1] ?? '';
  const buttons = group.match(/<button[^>]*role="radio"[^>]*>/g) ?? [];
  return { count: buttons.length, disabled: buttons.filter((button) => button.includes('disabled=""')).length };
}

describe('TerminalSettings terminal references switch', () => {
  it('registers terminal-references-enabled under Terminal', () => {
    const terminal = SETTINGS_CATEGORIES.find((category) => category.id === 'terminal');
    expect(terminal?.settingIds).toContain('terminal-references-enabled');
  });

  it('is on when absent, with paste mode and line count available', () => {
    const markup = renderToStaticMarkup(<TerminalSettings persistence={createPersistence()} systemMonoFonts={[]} />);

    expect(markup).toContain(`id="${settingDomId('terminal-references-enabled')}"`);
    expect(referencesSwitch(markup)).toContain('aria-checked="true"');
    for (const label of REFERENCE_GROUPS) {
      expect(radios(markup, label)).toMatchObject({ disabled: 0 });
      expect(radios(markup, label).count).toBeGreaterThan(0);
    }
  });

  it('disables paste mode and line count when turned off', () => {
    const markup = renderToStaticMarkup(
      <TerminalSettings persistence={createPersistence({ terminalReferencesEnabled: false })} systemMonoFonts={[]} />,
    );

    expect(referencesSwitch(markup)).toContain('aria-checked="false"');
    for (const label of REFERENCE_GROUPS) {
      const { count, disabled } = radios(markup, label);
      expect(count).toBeGreaterThan(0);
      expect(disabled).toBe(count);
    }
    const powerMode = radios(markup, 'Terminal power mode');
    expect(powerMode.count).toBeGreaterThan(0);
    expect(powerMode.disabled).toBe(0);
  });
});
