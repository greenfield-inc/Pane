import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_CONTEXT_DEFAULTS_VERSION, ConfigManager } from './configManager';
import { collectActiveBindings, findChordConflicts } from '../../../shared/utils/keyboardBindings';
import { todosEnabled } from './todos/todosFeature';
import { profilesEnabled, profilesOn, readProfilesSwitchFrom } from './agentFarm/profilesFeature';

describe('ConfigManager appearance persistence', () => {
  let paneDir: string;
  let configPath: string;

  beforeEach(async () => {
    paneDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-appearance-'));
    vi.stubEnv('PANE_DIR', paneDir);
    configPath = path.join(paneDir, 'config.json');
    vi.clearAllMocks();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(paneDir, { recursive: true, force: true });
  });

  it('keeps usage limit preferences when Pane restarts', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    await manager.updateConfig({ usageLimitMode: 'auto', usageLimitFallbacks: ['codex'], usageLimitReturn: 'off' });
    const restarted = new ConfigManager();
    await restarted.initialize();
    expect(restarted.getConfig()).toMatchObject({ usageLimitMode: 'auto', usageLimitFallbacks: ['codex'], usageLimitReturn: 'off' });
  });

  it('writes new-install defaults', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig()).toMatchObject({
      appearanceMode: 'system', theme: 'folio', systemLightTheme: 'folio', systemDarkTheme: 'dusk-oled',
    });
    expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toMatchObject({
      appearanceMode: 'system', theme: 'folio', systemLightTheme: 'folio', systemDarkTheme: 'dusk-oled',
      analytics: { enabled: true },
    });
  });

  it('tells a config Pane saved before the VS Code keymap once about the moved keys, and never a fresh install (D-236, D-123)', async () => {
    const fresh = new ConfigManager();
    await fresh.initialize();
    expect(fresh.getConfig().keymapNotice).toBe('seen');

    await fs.writeFile(configPath, JSON.stringify({ theme: 'folio', sessionCreationPreferences: { sessionCount: 1 } }));
    const upgraded = new ConfigManager();
    await upgraded.initialize();
    expect(upgraded.getConfig().keymapNotice).toBe('pending');
    await upgraded.updateConfig({ keymapNotice: 'seen' });
    const relaunched = new ConfigManager();
    await relaunched.initialize();
    expect(relaunched.getConfig().keymapNotice).toBe('seen');
  });

  it('drops hand-edited custom links that Settings › Links could not show', async () => {
    const jira = { enabled: true, id: 'jira', label: 'Jira', pattern: 'PROJ-\\d+', urlTemplate: 'https://example.atlassian.net/browse/$0' };
    await fs.writeFile(configPath, JSON.stringify({ customLinks: [jira, { id: 'half', pattern: 'X-\\d+' }] }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().customLinks).toEqual([jira]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('customLinks: ignored 1 malformed entries'));
    warn.mockRestore();
  });

  it('reads To-dos as off whatever a saved config says, and leaves the saved value for an older Pane', async () => {
    await fs.writeFile(configPath, JSON.stringify({ theme: 'folio', todosEnabled: true }));
    const existing = new ConfigManager();
    await existing.initialize();
    expect(todosEnabled(existing.getConfig())).toBe(false);
    await existing.updateConfig({ theme: 'dark' });
    expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toMatchObject({ theme: 'dark', todosEnabled: true });
  });

  it.each([
    ['a fresh install', undefined],
    ['a config without the key, where the removed Profiles engine was on', { theme: 'folio', profilesEnabled: true }],
    ['a config with Profiles off', { theme: 'folio', sessionProfilesEnabled: false, chatTabsEnabled: false }],
  ])('turns Profiles on once for %s, and a later off sticks (D-718)', async (_name, saved) => {
    if (saved) await fs.writeFile(configPath, JSON.stringify(saved));
    const first = new ConfigManager();
    await first.initialize();
    expect(profilesEnabled(first.getConfig())).toBe(true);
    expect(first.getConfig().chatTabsEnabled).toBe(!saved);
    expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toMatchObject({ sessionProfilesEnabled: true, profilesTurnedOnOnce: true });

    await first.updateConfig({ sessionProfilesEnabled: false });
    const restarted = new ConfigManager();
    await restarted.initialize();
    expect(profilesEnabled(restarted.getConfig())).toBe(false);

    // An old copy of the file put back while Pane runs doesn't turn it on again.
    await fs.writeFile(configPath, JSON.stringify({ theme: 'folio', sessionProfilesEnabled: false }));
    await restarted.reloadFromDisk();
    expect(profilesEnabled(restarted.getConfig())).toBe(false);
  });

  it.each([
    ['a fresh install', undefined],
    ['a config holding the old saved default', { theme: 'folio', resumePausedOnOpen: false }],
  ])('starts a paused Pane when it is opened, once for %s, and a later off sticks', async (_name, saved) => {
    if (saved) await fs.writeFile(configPath, JSON.stringify(saved));
    const first = new ConfigManager();
    await first.initialize();
    expect(first.getConfig().resumePausedOnOpen).toBe(true);

    await first.updateConfig({ resumePausedOnOpen: false });
    const restarted = new ConfigManager();
    await restarted.initialize();
    expect(restarted.getConfig().resumePausedOnOpen).toBe(false);
  });

  it('keeps Profiles off when config.json says on but cannot be read at launch (T-63 flag-off audit)', async () => {
    // Only Agent Farm telemetry treats an unreadable config.json as Profiles on, to hold it off
    // (bundledAgentFarm.ts telemetryHeldOff, review F-7). Everything else reads the live config,
    // which falls back to the defaults, so no shim, profile UI, sync or profile launch turns on.
    await fs.writeFile(configPath, '{ "sessionProfilesEnabled": true,');
    const broken = new ConfigManager();
    await broken.initialize();
    expect(broken.getConfig().sessionProfilesEnabled).toBe(false);
    expect(profilesEnabled(broken.getConfig())).toBe(false);
    readProfilesSwitchFrom(() => broken.getConfig());
    try {
      expect(profilesOn()).toBe(false);
    } finally {
      readProfilesSwitchFrom(() => undefined);
    }
    // Pane leaves the broken file for the person to recover.
    expect(await fs.readFile(configPath, 'utf8')).toBe('{ "sessionProfilesEnabled": true,');
  });

  it('turns chat tabs on for a fresh install, and leaves an existing config as it was (D-329)', async () => {
    const fresh = new ConfigManager();
    await fresh.initialize();
    expect(fresh.getConfig().chatTabsEnabled).toBe(true);
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).chatTabsEnabled).toBe(true);

    // A config saved before the key existed had chat tabs off, and stays off.
    await fs.writeFile(configPath, JSON.stringify({ theme: 'folio' }));
    const existing = new ConfigManager();
    await existing.initialize();
    expect(existing.getConfig().chatTabsEnabled).toBe(false);

    await fs.writeFile(configPath, JSON.stringify({ theme: 'folio', chatTabsEnabled: true }));
    const optedIn = new ConfigManager();
    await optedIn.initialize();
    expect(optedIn.getConfig().chatTabsEnabled).toBe(true);
  });

  // Both CLIs write their install id before Pane's first start, and these are the bytes each writes.
  const cliInstallId = 'install_11111111-1111-4111-8111-111111111111';
  it.each([
    ['npm', `${JSON.stringify({ analytics: { installId: cliInstallId } }, null, 2)}\n`],
    ['Python', `{\n  "analytics": {\n    "installId": "${cliInstallId}"\n  }\n}\n`],
  ])('gives an install made with the %s runpane CLI every fresh-install default, and keeps them', async (_cli, written) => {
    const direct = new ConfigManager();
    await direct.initialize();
    const { machineId: _direct, analytics, ...freshDefaults } = JSON.parse(await fs.readFile(configPath, 'utf8'));

    await fs.writeFile(configPath, written);
    const first = new ConfigManager();
    await first.initialize();
    const { machineId, ...saved } = JSON.parse(await fs.readFile(configPath, 'utf8'));
    expect(saved).toEqual({ ...freshDefaults, analytics: { ...analytics, installId: cliInstallId } });
    expect(saved.chatTabsEnabled).toBe(true);

    const second = new ConfigManager();
    await second.initialize();
    expect(second.getConfig()).toMatchObject({ ...saved, machineId });
    await second.updateConfig({ chatTabsEnabled: false });
    const third = new ConfigManager();
    await third.initialize();
    expect(third.getConfig()).toMatchObject({ chatTabsEnabled: false, analytics: { installId: cliInstallId } });
  });

  it.each([
    ['an older config with an install id', { theme: 'folio', analytics: { installId: cliInstallId } }],
    ['a config whose analytics Pane saved', { analytics: { enabled: true, installId: cliInstallId } }],
  ])('leaves chat tabs off for %s', async (_name, saved) => {
    await fs.writeFile(configPath, JSON.stringify(saved));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig()).toMatchObject({ chatTabsEnabled: false, analytics: { installId: cliInstallId } });
  });

  it("leaves a damaged copy of the CLI's config for the person to recover", async () => {
    const damaged = `{ "analytics": { "installId": "${cliInstallId}"`;
    await fs.writeFile(configPath, damaged);
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().sessionProfilesEnabled).toBe(false);
    expect(await fs.readFile(configPath, 'utf8')).toBe(damaged);
  });

  it('keeps keyboard overrides, drops an empty map, and keeps unknown ids for a downgrade', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    await manager.updateConfig({ keyboardShortcutOverrides: { 'focus-sidebar': 'mod+shift+e', 'from-a-newer-pane': 'mod+x' } });
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).keyboardShortcutOverrides)
      .toEqual({ 'focus-sidebar': 'mod+shift+e', 'from-a-newer-pane': 'mod+x' });
    await manager.updateConfig({ keyboardShortcutOverrides: {} });
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).keyboardShortcutOverrides).toBeUndefined();
  });

  it('ignores unknown Session instruction defaults and keeps a valid choice across reload', async () => {
    await fs.writeFile(configPath, JSON.stringify({ defaultSessionInstructionMode: 'unknown' }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().defaultSessionInstructionMode).toBeUndefined();
    await manager.updateConfig({ defaultSessionInstructionMode: 'minimal' });
    await manager.reloadFromDisk();
    expect(manager.getConfig().defaultSessionInstructionMode).toBe('minimal');
  });

  it('preserves the OpenCode default orchestrator agent across reload', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    await manager.updateConfig({ defaultOrchestratorAgent: 'opencode' });
    await manager.reloadFromDisk();
    expect(manager.getConfig().defaultOrchestratorAgent).toBe('opencode');
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).defaultOrchestratorAgent).toBe('opencode');
  });

  it('ships agent-neutral terminal shortcuts and keeps a plugged-in computer awake', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    expect(saved.terminalShortcuts.map(({ key, label }: { key: string; label: string }) => [key, label])).toEqual([
      ['e', 'Root cause or symptom?'],
      ['p', 'Plan before editing'],
      ['r', 'Review your own diff'],
      ['t', 'Show it works'],
    ]);
    expect(saved).toMatchObject({ keepAwakeWhileSessionsActive: true, keepAwakeWhilePluggedIn: true, keepAwakeOnBattery: false });
  });

  it.each(['mac', 'other'] as const)('gives the default terminal shortcuts keys no default shortcut uses (%s)', async (keyPlatform) => {
    const manager = new ConfigManager();
    await manager.initialize();
    const { terminalShortcuts } = manager.getConfig();
    expect(findChordConflicts(collectActiveBindings({ keyPlatform, terminalShortcuts, customCommands: [{}, {}, {}, {}] }))).toEqual([]);
  });

  it('keeps an existing config\'s shortcuts and keeps it awake while plugged in when the setting predates it', async () => {
    const stored = [{ id: 'default-codex-review', label: 'Codex review loop', key: 'r', text: 'codex review', enabled: true }];
    await fs.writeFile(configPath, JSON.stringify({ terminalShortcuts: stored }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig()).toMatchObject({ terminalShortcuts: stored, keepAwakeWhilePluggedIn: true });
  });

  it('preserves an existing analytics opt-out', async () => {
    await fs.writeFile(configPath, JSON.stringify({ analytics: { enabled: false } }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().analytics?.enabled).toBe(false);
  });

  it('turns off AGENTS.md publishing and turns on MCP registration for existing installs', async () => {
    await fs.writeFile(configPath, JSON.stringify({ agentContext: { managedAgentsMd: true } }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().agentContext).toMatchObject({ managedAgentsMd: false, registerMcp: true });
  });

  it('loads a config with removed Stravu keys and drops them on the next save', async () => {
    await fs.writeFile(configPath, JSON.stringify({ theme: 'forge', stravuApiKey: 'old-key', stravuServerUrl: 'https://example.invalid' }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig()).toMatchObject({ theme: 'forge' });
    expect(manager.getConfig()).not.toHaveProperty('stravuApiKey');
    expect(manager.getConfig()).not.toHaveProperty('stravuServerUrl');
    await manager.updateConfig({ highContrast: true });
    const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    expect(saved).toMatchObject({ theme: 'forge', highContrast: true });
    expect(saved).not.toHaveProperty('stravuApiKey');
    expect(saved).not.toHaveProperty('stravuServerUrl');
  });

  it('migrates a legacy theme once', async () => {
    await fs.writeFile(configPath, JSON.stringify({ theme: 'forge' }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig()).toMatchObject({ appearanceMode: 'fixed', theme: 'forge', systemLightTheme: 'folio', systemDarkTheme: 'forge' });
    const first = await fs.stat(configPath);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await manager.initialize();
    expect((await fs.stat(configPath)).mtimeMs).toBe(first.mtimeMs);
  });

  it('repairs corrupt slots, preserves valid fields, and logs a diagnostic', async () => {
    await fs.writeFile(configPath, JSON.stringify({ appearanceMode: 'system', theme: 'abyss', systemLightTheme: 'unknown', systemDarkTheme: 'forge' }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig()).toMatchObject({ theme: 'abyss', systemLightTheme: 'folio', systemDarkTheme: 'forge' });
    expect(console.error).toHaveBeenCalledWith('[ConfigManager] appearance: invalid systemLightTheme; restored folio');
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).systemLightTheme).toBe('folio');
  });

  it('leaves a saved appearance on the old defaults untouched', async () => {
    const saved = { appearanceMode: 'system', theme: 'light-rounded', systemLightTheme: 'light-rounded', systemDarkTheme: 'dark' };
    await fs.writeFile(configPath, JSON.stringify(saved));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig()).toMatchObject(saved);
    expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toMatchObject(saved);
  });

  it('serializes concurrent updates without losing either change', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    await Promise.all([manager.updateConfig({ theme: 'forge' }), manager.updateConfig({ highContrast: true })]);
    expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toMatchObject({ theme: 'forge', highContrast: true });
  });

  it('keeps every machine health setting when two saves each send one', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    await Promise.all([manager.updateConfig({ machineHealth: { autoClearAgentTemp: true } }), manager.updateConfig({ machineHealth: { finishedIdleDays: 30 } })]);
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).machineHealth).toEqual({ autoClearAgentTemp: true, finishedIdleDays: 30 });
  });

  it('serializes reloads behind in-flight updates', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    const realRename = fs.rename.bind(fs);
    let releaseRename: (() => void) | undefined;
    const renameBlocked = new Promise<void>((resolve) => { releaseRename = resolve; });
    let markRenameStarted: (() => void) | undefined;
    const renameStarted = new Promise<void>((resolve) => { markRenameStarted = resolve; });
    const rename = vi.spyOn(fs, 'rename').mockImplementationOnce(async (from, to) => {
      markRenameStarted?.();
      await renameBlocked;
      await realRename(from, to);
    });

    const update = manager.updateConfig({ theme: 'forge' });
    await renameStarted;
    const reload = manager.reloadFromDisk();
    releaseRename?.();
    await Promise.all([update, reload]);

    expect(manager.getConfig().theme).toBe('forge');
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).theme).toBe('forge');
    rename.mockRestore();
  });

  it('accepts any theme in a System slot and rejects an unknown one without changing memory or disk', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    await manager.updateConfig({ systemDarkTheme: 'folio' });
    expect(manager.getConfig().systemDarkTheme).toBe('folio');
    const before = await fs.readFile(configPath, 'utf8');
    // SAFETY: Deliberately bypasses the compile-time theme type to exercise the runtime persistence boundary.
    await expect(manager.updateConfig({ systemDarkTheme: 'unknown' as never })).rejects.toThrow('systemDarkTheme must be a valid palette');
    expect(manager.getConfig().systemDarkTheme).toBe('folio');
    expect(await fs.readFile(configPath, 'utf8')).toBe(before);
  });

  it('probes ports by default, saves an excluded-ports list, and refuses one it cannot read without changing memory or disk', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig()).toMatchObject({ portProbesEnabled: true, portProbeExcludedPorts: '' });
    await manager.updateConfig({ portProbeExcludedPorts: '5173, 9000-9100' });
    expect(manager.getConfig().portProbeExcludedPorts).toBe('5173, 9000-9100');
    const before = await fs.readFile(configPath, 'utf8');
    await expect(manager.updateConfig({ portProbeExcludedPorts: '9000-80000' })).rejects.toMatchObject({
      code: 'ERR_PORT_PROBE_EXCLUSIONS_INVALID',
      message: expect.stringContaining('80000 is outside 1 to 65535'),
    });
    expect(manager.getConfig().portProbeExcludedPorts).toBe('5173, 9000-9100');
    expect(await fs.readFile(configPath, 'utf8')).toBe(before);
  });

  it('keeps memory and disk unchanged when the atomic rename fails', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    const before = await fs.readFile(configPath, 'utf8');
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('rename failed'));
    await expect(manager.updateConfig({ theme: 'forge' })).rejects.toThrow('rename failed');
    expect(manager.getConfig().theme).toBe('folio');
    expect(await fs.readFile(configPath, 'utf8')).toBe(before);
    rename.mockRestore();
  });

  it('saves machine marks across reload, keeping only known parts and dropping empty ones', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    // SAFETY: the casts stand in for a renderer that sends fields the config does not know.
    await manager.updateConfig({
      machineMarks: {
        local: { letters: 'SM', color: 'Lime' },
        'travel-laptop': { color: 'Violet', extra: true } as never,
        'build-box': {},
      },
    });
    await manager.reloadFromDisk();
    const expected = { local: { letters: 'SM', color: 'Lime' }, 'travel-laptop': { color: 'Violet' } };
    expect(manager.getConfig().machineMarks).toEqual(expected);
    expect(JSON.parse(await fs.readFile(configPath, 'utf8')).machineMarks).toEqual(expected);
  });

  it('rejects a machine mark colour outside the palette without saving it', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    // SAFETY: the cast stands in for a renderer that sends a colour outside the palette.
    await expect(manager.updateConfig({ machineMarks: { local: { color: 'Plaid' as never } } })).rejects.toThrow(/Violet/);
    expect(manager.getConfig().machineMarks).toBeUndefined();
  });
});


describe('ConfigManager freeze prevention defaults', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  let paneDir: string;

  beforeEach(async () => {
    paneDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-freeze-config-'));
    vi.stubEnv('PANE_DIR', paneDir);
    vi.stubEnv('PANE_USE_PTY_HOST', '');
  });

  afterEach(async () => {
    Object.defineProperty(process, 'platform', originalPlatform);
    vi.unstubAllEnvs();
    await fs.rm(paneDir, { recursive: true, force: true });
  });

  it.each(['win32', 'darwin', 'linux'])('defaults the isolated PTY host appropriately on %s', async (platform) => {
    Object.defineProperty(process, 'platform', { value: platform });
    await fs.writeFile(path.join(paneDir, 'config.json'), JSON.stringify({ verbose: false }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getUsePtyHost()).toBe(platform === 'win32');
    expect(manager.getConfig().usePtyHost).toBe(platform === 'win32');
    expect(manager.getGitRepoPath()).toBe('');
  });

  it('preserves an explicit Windows opt-out and honors the development override', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await fs.writeFile(path.join(paneDir, 'config.json'), JSON.stringify({ usePtyHost: false }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getUsePtyHost()).toBe(false);
    vi.stubEnv('PANE_USE_PTY_HOST', '1');
    expect(manager.getUsePtyHost()).toBe(true);
  });

  it('rejects a legacy home-directory Git root but preserves a project path', () => {
    expect(new ConfigManager(os.homedir()).getGitRepoPath()).toBe('');
    const repoPath = path.join(os.homedir(), 'project');
    expect(new ConfigManager(repoPath).getGitRepoPath()).toBe(repoPath);
  });
});

describe('ConfigManager agent context defaults', () => {
  let paneDir: string;
  let configPath: string;

  beforeEach(async () => {
    paneDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-agent-context-'));
    vi.stubEnv('PANE_DIR', paneDir);
    configPath = path.join(paneDir, 'config.json');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(paneDir, { recursive: true, force: true });
  });

  it('keeps repositories untouched and installs the home skill on new installs', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().agentContext).toEqual({
      managedAgentsMd: false, homeSkill: true, defaultsVersion: AGENT_CONTEXT_DEFAULTS_VERSION,
      registerMcp: true, cleanupPending: false,
    });
  });

  it('persists pending AGENTS.md cleanup until it succeeds', async () => {
    await fs.writeFile(configPath, JSON.stringify({ agentContext: { managedAgentsMd: true } }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().agentContext).toMatchObject({
      managedAgentsMd: false, defaultsVersion: AGENT_CONTEXT_DEFAULTS_VERSION, cleanupPending: true,
    });
    const restarted = new ConfigManager();
    await restarted.initialize();
    expect(restarted.getConfig().agentContext?.cleanupPending).toBe(true);
    await restarted.updateConfig({ agentContext: { cleanupPending: false } });
    const completed = new ConfigManager();
    await completed.initialize();
    expect(completed.getConfig().agentContext?.cleanupPending).toBe(false);
  });

  it('keeps a later opt-in across restarts', async () => {
    await fs.writeFile(configPath, JSON.stringify({ agentContext: { managedAgentsMd: true } }));
    const first = new ConfigManager();
    await first.initialize();
    await first.updateConfig({ agentContext: { managedAgentsMd: true } });
    const second = new ConfigManager();
    await second.initialize();
    expect(second.getConfig().agentContext?.managedAgentsMd).toBe(true);
    expect(second.getConfig().agentContext?.cleanupPending).toBe(true);
  });

  it('retries cleanup for old configs that already turned publishing off', async () => {
    await fs.writeFile(configPath, JSON.stringify({ agentContext: { managedAgentsMd: false } }));
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().agentContext?.defaultsVersion).toBe(AGENT_CONTEXT_DEFAULTS_VERSION);
    expect(manager.getConfig().agentContext?.cleanupPending).toBe(true);
  });
});

describe('ConfigManager analytics gate', () => {
  let paneDir: string;
  let configPath: string;

  beforeEach(async () => {
    paneDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-analytics-gate-'));
    vi.stubEnv('PANE_DIR', paneDir);
    // Pane sends nothing in CI, where these tests also run.
    vi.stubEnv('CI', '');
    configPath = path.join(paneDir, 'config.json');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(paneDir, { recursive: true, force: true });
  });

  async function load(): Promise<ConfigManager> {
    const manager = new ConfigManager();
    await manager.initialize();
    return manager;
  }

  it.each([
    ['is not JSON', '{"analytics": {"enabled": false'],
    ['has a field that cannot be decoded', JSON.stringify({ analytics: { enabled: false }, notifications: { enabled: 'yes' } })],
  ])('keeps analytics off when config.json %s, and leaves the file alone', async (_case, text) => {
    await fs.writeFile(configPath, text);
    const manager = await load();
    expect(manager.isAnalyticsEnabled()).toBe(false);
    // Nor are the defaults an answer to which computers are saved.
    expect(() => manager.assertConfigRead()).toThrow(configPath);
    expect(await fs.readFile(configPath, 'utf8')).toBe(text);

    await fs.writeFile(configPath, '{}');
    await manager.reloadFromDisk();
    expect(() => manager.assertConfigRead()).not.toThrow();
  });

  it('keeps the known GitHub name and email hash when a launch cannot look them up', async () => {
    const manager = await load();
    const identify = (found: { githubUsername?: string; gitEmailHash?: string }) =>
      manager.setAnalyticsIdentity({ distinctId: 'person', identitySource: 'github', ...found });
    await identify({ githubUsername: 'octocat', gitEmailHash: 'hash-1' });
    await identify({});
    expect(manager.getAnalyticsSettings()).toMatchObject({ githubUsername: 'octocat', gitEmailHash: 'hash-1' });
    await identify({ githubUsername: 'renamed' });
    expect(manager.getAnalyticsSettings()).toMatchObject({ githubUsername: 'renamed', gitEmailHash: 'hash-1' });
  });

  it.each([true, false])('keeps the saved analytics settings (enabled: %s) once a broken config.json is fixed', async (enabled) => {
    const saved = { enabled, installId: 'install_1111', distinctId: 'person_1', posthogApiKey: 'phc_saved', posthogHost: 'http://127.0.0.1:9' };
    await fs.writeFile(configPath, `${JSON.stringify({ analytics: saved, theme: 'folio' })},`);
    const manager = await load();
    // What every launch writes, while the file still does not parse.
    const installId = await manager.getOrCreateAnalyticsInstallId();
    await manager.setAnalyticsIdentity({ distinctId: 'person_2', identitySource: 'anonymous', installId });
    await manager.setAnalyticsDistinctId('person_2');
    await manager.updateConfig({ theme: 'light' });

    await fs.writeFile(configPath, JSON.stringify({ analytics: saved, theme: 'folio' }));
    await manager.updateConfig({});

    const file = JSON.parse(await fs.readFile(configPath, 'utf8'));
    expect(file.analytics).toEqual(saved);
    expect(file.theme).toBe('light');
    expect(manager.isAnalyticsEnabled()).toBe(enabled);
  });

  it('says why config.json cannot be read, refuses remote access changes meanwhile, and keeps its phones once it is fixed', async () => {
    const remoteDaemon = { host: { clients: [{ id: 'phone-1', label: 'My phone', tokenHash: 'hash', createdAt: '2026-01-01T00:00:00.000Z' }] } };
    const agentContext = { managedAgentsMd: true, homeSkill: false, registerMcp: false, defaultsVersion: 2 };
    const text = JSON.stringify({ theme: 'folio', remoteDaemon, agentContext }, null, 2);
    // A comma left over from a hand edit.
    await fs.writeFile(configPath, text.replace(/\n\}$/, ',\n}'));
    const manager = await load();
    const told: Array<ReturnType<ConfigManager['getFileProblem']>> = [];
    manager.on('config-updated', () => told.push(manager.getFileProblem()));
    expect(manager.getFileProblem()).toEqual({ path: configPath, reason: expect.stringMatching(/JSON/), neverRead: true });

    const turnedOn = manager.updateConfigWith(current => ({ remoteDaemon: { ...current.remoteDaemon!, relay: { enabled: true } } }));
    await expect(turnedOn).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    // So is any other list: the one in the file is not known, and this one would replace it.
    await expect(manager.updateConfig({ customCommands: [{ name: 'Mine', command: 'mine' }] })).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    // And the agent settings: Pane's defaults for the others would go into the file with the changed one.
    await expect(manager.updateConfig({ agentContext: { mcpToolsets: [] } })).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    // Any other change is held as before.
    await manager.updateConfig({ theme: 'light', notify: { enabled: false } });

    await fs.writeFile(configPath, text);
    await manager.updateConfig({});
    expect(manager.getFileProblem()).toBeUndefined();
    expect(told.at(-1)).toBeUndefined();
    const file = JSON.parse(await fs.readFile(configPath, 'utf8'));
    expect(file.theme).toBe('light');
    expect(file.remoteDaemon.host.clients).toMatchObject([{ id: 'phone-1' }]);
    expect(file.agentContext).toMatchObject(agentContext);
    expect(file).not.toHaveProperty('settingsFileProblem');
  });

  it('tells the window when a file it had read breaks, and again when the same text is back', async () => {
    const text = JSON.stringify({ theme: 'folio' });
    await fs.writeFile(configPath, text);
    const manager = await load();
    const good = await fs.readFile(configPath, 'utf8');
    const told: Array<ReturnType<ConfigManager['getFileProblem']>> = [];
    manager.on('config-updated', () => told.push(manager.getFileProblem()));
    await fs.writeFile(configPath, `${good},`);
    await manager.reloadFromDisk();
    await manager.reloadFromDisk();
    await fs.writeFile(configPath, good);
    await manager.reloadFromDisk();
    expect(told).toEqual([{ path: configPath, reason: expect.any(String), neverRead: false }, undefined]);
  });

  it('keeps a held change when the window reads the fixed file before Pane looks at it again', async () => {
    await fs.writeFile(configPath, JSON.stringify({ theme: 'folio' }));
    const manager = await load();
    const good = await fs.readFile(configPath, 'utf8');
    await fs.writeFile(configPath, `${good},`);
    await manager.updateConfig({ theme: 'light' });

    await fs.writeFile(configPath, JSON.stringify({ ...JSON.parse(good), verbose: true }));
    expect(await manager.reloadFromDisk()).toMatchObject({ theme: 'light', verbose: true });
    expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toMatchObject({ theme: 'light', verbose: true });
  });

  it('names the line of the mistake, never the text around it, which may be an API key', async () => {
    await fs.writeFile(configPath, '{\n  "theme": "folio",\n  "openaiKey": sk-made-up-key-1234\n}');
    const { reason } = (await load()).getFileProblem()!;
    expect(reason).toBe("Unexpected token 's' in JSON near line 3");
  });

  it('looks again by itself after a short read error, which no edit follows', async () => {
    await fs.writeFile(configPath, JSON.stringify({ theme: 'folio' }));
    const manager = await load();
    await fs.appendFile(configPath, ' ');
    manager.startWatching();
    try {
      const locked = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }));
      await manager.reloadFromDisk();
      locked.mockRestore();
      expect(manager.getFileProblem()).toMatchObject({ reason: 'EBUSY: resource busy or locked' });
      await vi.waitFor(() => expect(manager.getFileProblem()).toBeUndefined(), 10_000);
    } finally {
      manager.stopWatching();
    }
  });

  it('reads a file that Windows PowerShell saved with a byte order mark', async () => {
    await fs.writeFile(configPath, `\uFEFF${JSON.stringify({ theme: 'folio', analytics: { enabled: false } })}`);
    const manager = await load();
    expect(manager.getFileProblem()).toBeUndefined();
    expect(manager.getConfig().theme).toBe('folio');
    expect(manager.isAnalyticsEnabled()).toBe(false);
  });

  it('turns analytics on for a new install and a readable config that does not mention it', async () => {
    expect((await load()).isAnalyticsEnabled()).toBe(true);
    await fs.writeFile(configPath, JSON.stringify({ theme: 'folio' }));
    expect((await load()).isAnalyticsEnabled()).toBe(true);
  });

  it.each([
    ['DO_NOT_TRACK', '1', false],
    ['RUNPANE_TELEMETRY_DISABLED', 'yes', false],
    ['DO_NOT_TRACK', 'true', false],
    ['DO_NOT_TRACK', '0', true],
    ['DO_NOT_TRACK', 'false', true],
    // Not set for Pane itself, and the login shell has not been asked.
    ['DO_NOT_TRACK', '', false],
  ])('with analytics on in config, %s=%s leaves analytics on: %s', async (name, value, expected) => {
    vi.stubEnv(name, value);
    await fs.writeFile(configPath, JSON.stringify({ analytics: { enabled: true } }));
    expect((await load()).isAnalyticsEnabled()).toBe(expected);
  });
});
