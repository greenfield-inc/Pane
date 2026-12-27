import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { nativeTheme, type IpcMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../database/models';
import type { AppServices } from './types';
import type { AppConfig } from '../types/config';
import type { UpdateConfigRequest } from '../../../shared/types/config';
import {
  ensureProjectAgentContext,
  PANE_AGENT_CONTEXT_START,
} from '../services/agentContextManager';
import { registerConfigHandlers } from './config';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import type { RemotePwaAffordances } from '../../../shared/types/remoteDaemon';
import { AppearanceValidationError, normalizeAppearance } from '../../../shared/types/appearance';
import { applyNativeThemeSource } from '../services/appearanceService';
import { ConfigManager } from '../services/configManager';
import * as environment from '../utils/environmentOptOut';

interface TestIpcEvent { readonly sender?: { readonly id?: number } }
type IpcHandler = (_event: TestIpcEvent, ...args: PaneCommandValue[]) => PaneCommandValue | Promise<PaneCommandValue>;

interface IpcMainStub {
  handlers: Map<string, IpcHandler>;
  handle(channel: string, listener: IpcHandler): void;
}

const tempDirs: string[] = [];

function createIpcMainStub(): IpcMainStub {
  const handlers = new Map<string, IpcHandler>();
  return {
    handlers,
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
  };
}

async function createTempProject(id: number): Promise<Project> {
  const projectPath = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-config-agent-context-'));
  tempDirs.push(projectPath);
  return {
    id,
    name: `Project ${id}`,
    path: projectPath,
    active: id === 1,
    created_at: '',
    updated_at: '',
  };
}

async function createTempConfigManager(): Promise<ConfigManager> {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-config-ipc-'));
  tempDirs.push(configDir);
  const previousPaneDir = process.env.PANE_DIR;
  try {
    process.env.PANE_DIR = configDir;
    return new ConfigManager();
  } finally {
    if (previousPaneDir === undefined) delete process.env.PANE_DIR;
    else process.env.PANE_DIR = previousPaneDir;
  }
}

function createServicesStub(projects: Project[]): AppServices {
  // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
  let config = { agentContext: { managedAgentsMd: true } } as AppConfig;

  // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
  return {
    app: {},
    sessionManager: {
      getActiveProject: () => projects[0] ?? null,
    },
    gitStatusManager: {},
    configManager: {
      on: vi.fn(),
      getConfig: () => config,
      isAnalyticsEnabled: () => true,
      getFileProblem: () => undefined,
      reloadFromDisk: async () => config,
      updateConfig: async (updates: UpdateConfigRequest) => {
        config = {
          ...config,
          ...updates,
          agentContext: updates.agentContext
            ? { ...config.agentContext, ...updates.agentContext }
            : config.agentContext,
        };
        return config;
      },
      getSessionCreationPreferences: () => config.sessionCreationPreferences,
    },
    databaseService: {
      getAllProjects: () => projects,
    },
    worktreeManager: {},
    gitDiffManager: {},
    analyticsManager: {},
    taskQueue: {},
    claudeCodeManager: {
      clearAvailabilityCache: () => undefined,
    },
    worktreeNameGenerator: {},
    archiveProgressManager: {},
    spotlightManager: {},
    runCommandManager: {},
    getMainWindow: () => null,
  } as AppServices;
}

describe('config IPC handlers', () => {
  it.each([
    { platform: 'darwin', agents: ['claude', 'codex', 'cursor', 'opencode', 'pi', 'agy'] },
    { platform: 'linux', agents: ['claude', 'codex', 'cursor', 'opencode', 'pi', 'agy'] },
    { platform: 'win32', agents: ['claude', 'codex', 'opencode', 'pi', 'agy'] },
  ])('includes OpenCode in remote Session agents on $platform', async ({ platform, agents }) => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    try {
      const ipcMain = createIpcMainStub();
      const registry = new PaneCommandRegistry();
      // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
      registerConfigHandlers(ipcMain as IpcMain, createServicesStub([]), registry);
      await expect(registry.invoke('remote:pwa-affordances')).resolves.toMatchObject({
        sessionAgents: { agents, defaultAgent: 'claude' },
      });
      const services = createServicesStub([]);
      await services.configManager.updateConfig({ defaultOrchestratorAgent: 'opencode' });
      const configuredRegistry = new PaneCommandRegistry();
      // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
      registerConfigHandlers(ipcMain as IpcMain, services, configuredRegistry);
      await expect(configuredRegistry.invoke('remote:pwa-affordances')).resolves.toMatchObject({
        sessionAgents: { agents, defaultAgent: 'opencode' },
      });
    } finally {
      platformSpy.mockRestore();
    }
  });

  it.each([
    { platform: 'darwin', os: 'macOS' },
    { platform: 'linux', os: 'Linux' },
    { platform: 'win32', os: 'Windows' },
  ])("reports $platform as $os, for the glasses' OS logo", async ({ platform, os }) => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    try {
      const registry = new PaneCommandRegistry();
      // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
      registerConfigHandlers(createIpcMainStub() as IpcMain, createServicesStub([]), registry);
      await expect(registry.invoke('remote:pwa-affordances')).resolves.toMatchObject({ os });
    } finally {
      platformSpy.mockRestore();
    }
  });

  it.each([
    { platform: 'darwin', on: true, offered: true },
    { platform: 'darwin', on: false, offered: false },
    { platform: 'win32', on: true, offered: false },
  ])('offers phones the screen on $platform only with the setting on ($on)', async ({ platform, on, offered }) => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    try {
      const registry = new PaneCommandRegistry();
      const services = createServicesStub([]);
      await services.configManager.updateConfig({ remoteScreenEnabled: on });
      // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
      registerConfigHandlers(createIpcMainStub() as IpcMain, services, registry);
      // SAFETY: remote:pwa-affordances returns RemotePwaAffordances.
      const affordances = await registry.invoke('remote:pwa-affordances') as RemotePwaAffordances;
      expect(affordances.remoteScreen === true).toBe(offered);
    } finally {
      platformSpy.mockRestore();
    }
  });

  // Pane sends no analytics in CI, where these tests also run.
  beforeEach(() => vi.stubEnv('CI', ''));

  afterEach(async () => {
    vi.unstubAllEnvs();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('removes Pane AGENTS.md blocks when publishing is turned off', async () => {
    const activeProject = await createTempProject(1);
    const inactiveProject = await createTempProject(2);
    const activeAgentsPath = path.join(activeProject.path, 'AGENTS.md');
    const inactiveAgentsPath = path.join(inactiveProject.path, 'AGENTS.md');

    await fs.writeFile(activeAgentsPath, '# Repo Rules\n\nKeep this line.\n', 'utf8');
    await ensureProjectAgentContext(activeProject, { agentContext: { managedAgentsMd: true } });
    await ensureProjectAgentContext(inactiveProject, { agentContext: { managedAgentsMd: true } });

    const ipcMain = createIpcMainStub();
    registerConfigHandlers(
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      ipcMain as IpcMain,
      createServicesStub([activeProject, inactiveProject]),
    );

    const updateConfig = ipcMain.handlers.get('config:update');
    expect(updateConfig).toBeDefined();

    await expect(updateConfig?.({}, { agentContext: { managedAgentsMd: false } })).resolves.toEqual({
      success: true,
      data: { agentContext: { managedAgentsMd: false, cleanupPending: false } },
    });

    const activeContent = await fs.readFile(activeAgentsPath, 'utf8');
    const inactiveContent = await fs.readFile(inactiveAgentsPath, 'utf8');
    expect(activeContent).toContain('Keep this line.');
    expect(activeContent).not.toContain(PANE_AGENT_CONTEXT_START);
    expect(inactiveContent).not.toContain(PANE_AGENT_CONTEXT_START);
  });

  it('returns the specific appearance validation error envelope', async () => {
    const ipcMain = createIpcMainStub();
    const services = createServicesStub([]);
    services.configManager.updateConfig = async () => {
      throw new AppearanceValidationError('systemLightTheme must be a valid palette');
    };
    // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
    registerConfigHandlers(ipcMain as IpcMain, services);
    await expect(ipcMain.handlers.get('config:update')?.({}, { systemLightTheme: 'unknown' })).resolves.toEqual({
      success: false,
      error: 'systemLightTheme must be a valid palette',
    });
  });

  it('applies the native theme source after a successful appearance update', async () => {
    nativeTheme.themeSource = 'system';
    const ipcMain = createIpcMainStub();
    const configManager = await createTempConfigManager();
    await configManager.initialize();
    let configUpdatedCount = 0;
    configManager.on('config-updated', (updated: AppConfig) => {
      configUpdatedCount += 1;
      applyNativeThemeSource(normalizeAppearance(updated).appearance);
    });
    const services = createServicesStub([]);
    services.configManager = configManager;
    registerConfigHandlers(
      // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
      ipcMain as IpcMain,
      services,
    );

    await expect(ipcMain.handlers.get('config:update')?.({}, {
      appearanceMode: 'fixed',
      theme: 'forge',
    })).resolves.toMatchObject({ success: true });
    expect(configUpdatedCount).toBe(1);
    expect(nativeTheme.themeSource).toBe('dark');
  });

  it('serves analytics off, marked as set by the environment, while DO_NOT_TRACK=1, and saves nothing', async () => {
    vi.stubEnv('DO_NOT_TRACK', '1');
    try {
      const configManager = await createTempConfigManager();
      await configManager.initialize();
      const services = createServicesStub([]);
      services.configManager = configManager;
      const ipcMain = createIpcMainStub();
      // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
      registerConfigHandlers(ipcMain as IpcMain, services);

      await expect(ipcMain.handlers.get('config:get')?.({})).resolves.toMatchObject({
        success: true, data: { analytics: { enabled: false, disabledByEnvironment: 'opted-out' } },
      });
      expect(configManager.getConfig().analytics).toMatchObject({ enabled: true });
      expect(configManager.getConfig().analytics).not.toHaveProperty('disabledByEnvironment');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('serves analytics off until the login shell has answered, and tells the window then', async () => {
    vi.stubEnv('DO_NOT_TRACK', '');
    let answer!: () => void;
    vi.spyOn(environment, 'askEnvironmentOptOut').mockReturnValue(new Promise<void>((resolve) => { answer = resolve; }));
    const configManager = await createTempConfigManager();
    await configManager.initialize();
    const send = vi.fn();
    const services = Object.assign(createServicesStub([]), { configManager, getMainWindow: () => ({ webContents: { send } }) });
    const ipcMain = createIpcMainStub();
    // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
    registerConfigHandlers(ipcMain as IpcMain, services);

    await expect(ipcMain.handlers.get('config:get')?.({})).resolves.toMatchObject({
      success: true, data: { analytics: { enabled: false, disabledByEnvironment: 'asking' } },
    });
    expect(send).not.toHaveBeenCalled();

    vi.stubEnv('DO_NOT_TRACK', '0');
    answer();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('config:updated', expect.objectContaining({ analytics: expect.objectContaining({ enabled: true }) })));
  });

  it('serves analytics off while config.json has not been readable since launch', async () => {
    const configManager = await createTempConfigManager();
    await fs.writeFile(path.join(tempDirs[tempDirs.length - 1], 'config.json'), '{"analytics": {"enabled": true}');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await configManager.initialize();
    const services = createServicesStub([]);
    services.configManager = configManager;
    const ipcMain = createIpcMainStub();
    // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
    registerConfigHandlers(ipcMain as IpcMain, services);

    await expect(ipcMain.handlers.get('config:get')?.({})).resolves.toMatchObject({
      success: true, data: { analytics: { enabled: false } },
    });
  });

  describe('remote:settings:update', () => {
    async function registerRemoteSettings() {
      const configManager = await createTempConfigManager();
      await configManager.initialize();
      const services = createServicesStub([]);
      services.configManager = configManager;
      const registry = new PaneCommandRegistry();
      const ipcMain = createIpcMainStub();
      // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
      registerConfigHandlers(ipcMain as IpcMain, services, registry);
      return { configManager, registry, ipcMain };
    }

    const screenshotShortcut = {
      id: 'screenshot',
      label: 'Screenshot attached',
      key: 'a',
      text: 'Look at the screenshot I just attached.',
      enabled: true,
    };

    it('takes no voice key from another device while this computer is kept separate', async () => {
      const { registry, configManager } = await registerRemoteSettings();
      await configManager.updateConfig({ keepSeparate: true });

      await expect(registry.invokeRemote('remote:settings:update', [{ deepgramApiKey: 'from-afar' }])).rejects.toMatchObject({ code: 'ERR_COMPUTER_SEPARATE' });
      expect(configManager.getConfig().deepgramApiKey).toBeUndefined();
      await expect(registry.invokeRemote('remote:settings:update', [{ terminalShortcuts: [screenshotShortcut] }])).resolves.toBeDefined();
    });

    it('replaces the shortcut list, and the next read from any client returns it', async () => {
      const { registry } = await registerRemoteSettings();

      const result = await registry.invokeRemote('remote:settings:update', [{ terminalShortcuts: [screenshotShortcut] }]);

      // SAFETY: remote:settings:update returns the refreshed affordances.
      expect((result as RemotePwaAffordances).terminalShortcuts).toEqual([screenshotShortcut]);
      // SAFETY: remote:pwa-affordances returns RemotePwaAffordances.
      const reread = await registry.invoke('remote:pwa-affordances') as RemotePwaAffordances;
      expect(reread.terminalShortcuts).toEqual([screenshotShortcut]);
    });

    it('saves a voice key, reports it only as configured, and never returns it', async () => {
      const { configManager, registry } = await registerRemoteSettings();
      const key = 'dg-secret-0123456789';

      const result = await registry.invokeRemote('remote:settings:update', [{ deepgramApiKey: key }]);

      expect(configManager.getConfig().deepgramApiKey).toBe(key);
      // SAFETY: remote:settings:update returns the refreshed affordances.
      expect((result as RemotePwaAffordances).voiceTranscription.configured.deepgram).toBe(true);
      expect(JSON.stringify(result)).not.toContain(key);
    });

    it('offers live dictation with only a Deepgram key, and recorded with only a fal key', async () => {
      vi.stubEnv('OPENROUTER_API_KEY', '');
      vi.stubEnv('DEEPGRAM_API_KEY', '');
      vi.stubEnv('FAL_KEY', '');
      const { registry } = await registerRemoteSettings();

      // SAFETY: remote:settings:update returns the refreshed affordances.
      const live = await registry.invokeRemote('remote:settings:update', [{ deepgramApiKey: 'dg-key-0123456789abcdef' }]) as RemotePwaAffordances;
      expect(live.voiceTranscription.availableModes).toEqual(['streaming']);
      // SAFETY: remote:settings:update returns the refreshed affordances.
      const both = await registry.invokeRemote('remote:settings:update', [{ falApiKey: 'fal-key-0123456789abcdef' }]) as RemotePwaAffordances;
      expect(both.voiceTranscription.availableModes).toEqual(['streaming', 'recorded']);
      expect(both.voiceTranscription.configured.cleanup).toBe(false);
    });

    it('leaves fields the patch omits as they were', async () => {
      const { configManager, registry } = await registerRemoteSettings();
      await registry.invokeRemote('remote:settings:update', [{ openRouterApiKey: 'or-key-0123456789abcdef' }]);

      await registry.invokeRemote('remote:settings:update', [{ terminalShortcuts: [screenshotShortcut] }]);

      expect(configManager.getConfig().openRouterApiKey).toBe('or-key-0123456789abcdef');
    });

    it('refuses a voice key that cannot be one, from the phone or desktop, saying why without repeating it', async () => {
      const { configManager, registry, ipcMain } = await registerRemoteSettings();
      const prose = 'Here is the key Deepgram gave me — paste it below.';

      await expect(registry.invokeRemote('remote:settings:update', [{ deepgramApiKey: prose }]))
        .rejects.toMatchObject({ code: 'ERR_VOICE_KEY_INVALID', message: "That isn't a Deepgram key: it has spaces or line breaks. No settings were saved." });
      const desktop = await ipcMain.handlers.get('config:update')?.({}, { falApiKey: 'fal-key-0123456789abcdef\u201d' });
      expect(desktop).toEqual({ success: false, error: expect.stringContaining("That isn't a fal key: it has characters no key has") });
      expect(JSON.stringify(desktop)).not.toContain('0123456789');
      expect([configManager.getConfig().deepgramApiKey, configManager.getConfig().falApiKey]).toEqual([undefined, undefined]);
    });

    it('refuses a patch with any other config field and writes nothing', async () => {
      const { configManager, registry } = await registerRemoteSettings();

      await expect(registry.invokeRemote('remote:settings:update', [{
        terminalShortcuts: [screenshotShortcut],
        claudeExecutablePath: '/tmp/not-claude',
      }])).rejects.toThrow(/claudeExecutablePath/);

      expect(configManager.getConfig().claudeExecutablePath).toBeUndefined();
      expect(configManager.getConfig().terminalShortcuts).not.toEqual([screenshotShortcut]);
    });

    it('refuses shortcuts desktop could not bind: a hotkey that is not one letter, or two enabled on one letter', async () => {
      const { configManager, registry } = await registerRemoteSettings();
      const before = configManager.getConfig().terminalShortcuts;

      await expect(registry.invokeRemote('remote:settings:update', [{
        terminalShortcuts: [{ ...screenshotShortcut, key: 'ab' }],
      }])).rejects.toThrow(/key/);
      await expect(registry.invokeRemote('remote:settings:update', [{
        terminalShortcuts: [screenshotShortcut, { ...screenshotShortcut, id: 'other' }],
      }])).rejects.toThrow(/letter a/);

      expect(configManager.getConfig().terminalShortcuts).toEqual(before);
    });

    describe('change event', () => {
      const sent = vi.fn();
      afterEach(() => {
        sent.mockReset();
        resetPaneRuntimeForTests();
      });
      function captureEvents() {
        setPaneRuntime({
          eventSink: { send: sent },
          getConfigManager: () => { throw new Error('unused'); },
          getPtyHostRuntime: () => null,
          getWebviewContextMap: () => new Map(),
        });
      }

      it('tells every client to refetch after a phone saves, without the values', async () => {
        const { registry } = await registerRemoteSettings();
        captureEvents();

        await registry.invokeRemote('remote:settings:update', [{ falApiKey: 'fal-key-0123456789abcdef' }]);

        expect(sent).toHaveBeenCalledWith('remote:settings-changed');
      });

      it('tells phones to refetch after desktop saves its settings', async () => {
        const ipcMain = createIpcMainStub();
        // SAFETY: The stub implements the IpcMain handle surface exercised by registerConfigHandlers.
        registerConfigHandlers(ipcMain as IpcMain, createServicesStub([]));
        captureEvents();

        await ipcMain.handlers.get('config:update')?.({}, { terminalShortcuts: [screenshotShortcut] });

        expect(sent).toHaveBeenCalledWith('remote:settings-changed');
      });
    });
  });
});
