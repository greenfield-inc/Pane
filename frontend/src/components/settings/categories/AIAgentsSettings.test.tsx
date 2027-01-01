// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AIAgentsSettings } from './AIAgentsSettings';
import type { SettingsPersistence } from '../useSettingsPersistence';
import type { AppConfig } from '../../../../../shared/types/config';
import { DEFAULT_SETTINGS_PREFERENCES } from '../../../types/settings';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, '\'').replace(/\s+/g, ' ');

function persistenceOf(config: AppConfig, saveConfig: SettingsPersistence['saveConfig'] = () => Promise.resolve(true)): SettingsPersistence {
  return {
    config,
    isLoading: false,
    configError: null,
    fetchConfig: () => Promise.resolve(config),
    saveConfig,
    runSave: () => Promise.resolve(true),
    saveStates: {},
    reportSaveError: () => undefined,
    preferences: DEFAULT_SETTINGS_PREFERENCES,
    preferencesLoading: false,
    savePreference: () => Promise.resolve(true),
  };
}

function render(config: AppConfig): string {
  return text(renderToStaticMarkup(<AIAgentsSettings persistence={persistenceOf(config)} onDirtyChange={() => undefined} />));
}

describe('Save Agent Farm telemetry on this computer', () => {
  // Profiles off (T-63): AI & Agents is as on main, with no telemetry switch.
  it('is absent while Profiles is off, even on a Pane the removed Profiles engine turned on', () => {
    // SAFETY: AppConfig no longer declares the removed engine's key; this is the config.json such a Pane still has.
    const legacy: AppConfig = JSON.parse('{"profilesEnabled":true}');
    for (const config of [{}, { sessionProfilesEnabled: false, agentFarmTelemetry: true }, legacy]) {
      const page = render(config);
      expect(page).toContain('Install Pane skill for agents');
      expect(page).not.toContain('Agent Farm telemetry');
    }
  });

  it('is off by default and says an AGENT_FARM_TELEMETRY variable overrides it, and how to stop that (review F-4)', () => {
    const page = render({ sessionProfilesEnabled: true });
    expect(page).toContain('Save Agent Farm telemetry on this computer');
    expect(page).toContain('Off by default');
    expect(page).toMatch(/AGENT_FARM_TELEMETRY.*overrides this switch/);
    expect(page).toMatch(/remove it .*to let this switch decide/);
  });
});

describe('Session launch command per agent (#2023)', () => {
  const WRAPPER = 'agent-farm run acme/orchestrator';
  const saveConfig = vi.fn<SettingsPersistence['saveConfig']>(() => Promise.resolve(true));
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('electronAPI', {});
    saveConfig.mockClear();
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const mount = (config: AppConfig) => act(async () => root.render(
    <AIAgentsSettings persistence={persistenceOf(config, saveConfig)} onDirtyChange={() => undefined} />,
  ));
  const field = () => {
    const label = [...document.querySelectorAll('label')].find(item => item.textContent === 'Custom command and arguments');
    if (!label || !(label.control instanceof HTMLInputElement)) throw new Error('No custom command field');
    return label.control;
  };
  const type = (value: string) => act(() => {
    const input = field();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  const press = (name: string, within: ParentNode = document) => act(async () => {
    const button = [...within.querySelectorAll('button')].find(item => item.textContent === name);
    if (!button) throw new Error(`No ${name} button`);
    button.click();
  });

  it('shows a saved wrapper command and clears it', async () => {
    await mount({ defaultOrchestratorAgent: 'claude', defaultSessionCommand: WRAPPER, defaultSessionCommands: { codex: 'codex --y' } });
    expect(field().value).toBe(WRAPPER);
    type('');
    await press('Apply launch command');
    expect(saveConfig).toHaveBeenCalledExactlyOnceWith('session-defaults', {
      defaultSessionCommand: '', defaultSessionCommands: { codex: 'codex --y' }, defaultSessionResume: null,
    });
  });

  it('says a saved profile command is skipped for a picked agent with Profiles on', () => {
    expect(render({})).toContain('With Profiles on, a command that runs an Agent Farm profile is skipped when you pick an agent; pick the profile instead.');
  });

  it('gives one agent its own command and leaves the wrapper to the others', async () => {
    await mount({ defaultOrchestratorAgent: 'claude', defaultSessionCommand: WRAPPER });
    type('claude --x');
    await press('Apply launch command');
    expect(saveConfig).toHaveBeenCalledExactlyOnceWith('session-defaults', {
      defaultSessionCommands: { claude: 'claude --x' }, defaultSessionResume: null,
    });
  });

  it('never shows one agent\'s own command for another', async () => {
    await mount({ defaultOrchestratorAgent: 'claude', defaultSessionCommands: { claude: 'claude --x' } });
    expect(field().value).toBe('claude --x');
    const agents = document.querySelector('[aria-label="Agent whose launch command this is"]');
    if (!agents) throw new Error('No agent choice');
    await press('Codex', agents);
    expect(field().value).toBe('');
  });
});
