import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TerminalSettings } from './TerminalSettings';
import { SETTINGS_CATEGORIES, settingDomId, terminalSettingsFor } from '../catalog';
import type { SettingsPersistence } from '../useSettingsPersistence';
import { DEFAULT_SETTINGS_PREFERENCES } from '../../../types/settings';
import type { AppConfig } from '../../../types/config';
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
      for (const word of ['keyboard', 'option', 'meta', 'alt']) expect(other.aliases).not.toContain(word);
      // Everything else is the same on every platform.
      expect(other.settingIds).toEqual(mac.settingIds.filter(id => id !== 'terminal-option-as-meta'));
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
