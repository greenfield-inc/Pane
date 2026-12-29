import { IpcMain } from 'electron';
import { execFile } from 'child_process';
import type { AppServices } from './types';
import type { AppConfig } from '../types/config';
import type { UpdateConfigRequest } from '../../../shared/types/config';
import { remotePaneClientController as remote } from '../daemon/client/remotePaneClient';
import { desktopSettings, hostFields, hostSettings } from './hostSettings';
import { glassesPaneCaller, isRemotePaneCommand, ownerDevicePaneCaller, ownerLoginOffPaneCaller, paneCommandCaller, readOnlyPaneCaller, teammatePaneCaller, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import type { RemotePwaAffordances, RemotePwaSessionAgents, RemoteSettingsPatch } from '../../../shared/types/remoteDaemon';
import { sharedShortcutLetter } from '../../../shared/utils/terminalShortcuts';
import type { VoiceTranscriptionMode } from '../../../shared/types/voiceTranscription';
import { ShellDetector } from '../utils/shellDetector';
import { machineOs } from '../services/workspaceMachine';
import type { ConfigManager } from '../services/configManager';
import { askEnvironmentOptOut, environmentOptOut } from '../utils/environmentOptOut';
import { syncAutoStartOnBoot } from '../utils/autoStart';
import { applyManagedAgentsMdSetting } from '../services/agentContextManager';
import { syncPaneMcpForApp } from '../services/paneMcpRegistration';
import { isPaneHomeSkillEnabled, syncPaneHomeSkill } from '../services/paneHomeSkill';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { AppearanceValidationError } from '../../../shared/types/appearance';
import { agentPresetsForPlatform } from '../../../shared/constants/agentLaunchPresets';
import { normalizePaneChatAgent, type PaneChatAgent } from '../../../shared/types/paneChat';
import { getPaneEventSink } from '../core/runtime';
import { checkDeepgramKey } from '../services/voiceTranscriptionService';
import { PaneError, paneErrorText } from '../../../shared/paneError';
import { VOICE_KEY_FIELDS, voiceKeyProblem, type VoiceKeyField } from '../../../shared/voice/voiceKeys';
import { isConfiguredAgent } from '../../../shared/agents';

/**
 * The config the renderer sees: why config.json can't be read, if it can't, and analytics off whenever
 * main has it off (the environment, an unread config.json), so it sends nothing.
 */
function rendererConfig(saved: AppConfig, configManager: ConfigManager): AppConfig {
  const settingsFileProblem = configManager.getFileProblem();
  const config = settingsFileProblem ? { ...saved, settingsFileProblem } : saved;
  const environment = environmentOptOut();
  if (environment !== 'allowed') return { ...config, analytics: { ...config.analytics, enabled: false, disabledByEnvironment: environment } };
  if (configManager.isAnalyticsEnabled() || config.analytics?.enabled === false) return config;
  return { ...config, analytics: { ...config.analytics, enabled: false } };
}

/**
 * The affordances with what the desktop's New Session page reads from the same config: the profiles
 * pinned in the Profiles tab and whether a new Session starts pinned. Older hosts omit both, and
 * this one omits them for glasses and read-only devices.
 */
type HostAffordances = RemotePwaAffordances & Pick<AppConfig, 'pinnedProfiles' | 'defaultSessionPinned'>;

export function registerConfigHandlers(
  ipcMain: IpcMain,
  { app, configManager, claudeCodeManager, databaseService, getMainWindow, sessionManager }: AppServices,
  commandRegistry?: PaneCommandRegistry,
): void {
  // A local config:updated event (theme change, route edit, etc.) must keep the current
  // host's values. Never reuse them across clients, even for a reconnect to the same id.
  let lastHost: { client: ReturnType<typeof remote.getActiveRemoteClient>; settings: UpdateConfigRequest } | undefined;
  let hostError: { id: string | null; message: string } | undefined;
  const view = (saved: AppConfig): AppConfig => {
    const config = rendererConfig(saved, configManager);
    if (saved.remoteDaemon?.client.mode !== 'remote') {
      lastHost = undefined;
      return config;
    }
    const client = remote.getActiveRemoteClient();
    const local = desktopSettings(config);
    const state = remote.getConnectionState();
    if (state.access === 'read') return { ...local, hostSettingsError: 'This connection is read only.' };
    if (client && client === lastHost?.client && client.profile.id === saved.remoteDaemon.client.activeProfileId &&
        (state.status === 'connected' || state.status === 'restoring')) {
      return { ...local, ...lastHost.settings };
    }
    return { ...local, hostSettingsError: hostError?.id === saved.remoteDaemon.client.activeProfileId ? hostError.message : 'Waiting for host settings.' };
  };

  const changedHost = () => new PaneError('ERR_SETTINGS_HOST_CHANGED', 'The active computer changed.', 'Reopen Settings on the computer you want to change.');
  const requestHost = async (id: string | null, patch?: UpdateConfigRequest) => {
    const state = remote.getConnectionState();
    const client = remote.getActiveRemoteClient();
    if (state.access === 'read') throw new PaneError('ERR_SETTINGS_READ_ONLY', 'This connection is read only.', 'Use a full-access connection to change host settings.');
    if (!id || !client || client.profile.id !== id || state.activeProfileId !== id ||
      (state.status !== 'connected' && (patch || state.status !== 'restoring'))) {
      throw new PaneError('ERR_REMOTE_OFFLINE', 'Host settings are unavailable.', 'Reconnect to the computer and try again.');
    }
    const result = await remote.invoke(patch ? 'remote:host-settings:update' : 'remote:host-settings:get',
      patch ? [patch] : [], async () => { throw changedHost(); });
    if (remote.getActiveRemoteClient() !== client || configManager.getConfig().remoteDaemon?.client.activeProfileId !== id) throw changedHost();
    const settings = hostSettings(result);
    lastHost = { client, settings };
    hostError = undefined;
    return settings;
  };

  // The renderer follows config edits made outside it (keyboard overrides from a
  // hand-edited config.json, a second window), not only its own updates.
  const sendConfig = (config: AppConfig) => {
    getMainWindow()?.webContents.send('config:updated', view(config));
  };
  configManager.on('config-updated', sendConfig);
  // The window can open before the login shell has said whether analytics may be sent.
  if (environmentOptOut() === 'asking') void askEnvironmentOptOut().then(() => sendConfig(configManager.getConfig()));

  if (commandRegistry) {
    const buildAffordances = (): HostAffordances => {
      const config = configManager.getConfig();
      // A read-only device can use none of these, and a shortcut or command can hold anything the owner typed.
      if (readOnlyPaneCaller()) {
        const configured = { cleanup: false, recorded: false, streaming: false, fal: false, deepgram: false, openRouter: false };
        return {
          terminalShortcuts: [],
          customCommands: [],
          voiceTranscription: { ...buildRemotePwaVoiceAffordance(config), availableModes: [], configured },
          sessionAgents: buildRemotePwaSessionAgents(undefined),
          chatTabsEnabled: config.chatTabsEnabled === true,
          os: machineOs(process.platform),
          resumePausedOnOpen: false,
        };
      }
      return {
        terminalShortcuts: (config.terminalShortcuts ?? []).map(shortcut => ({
          id: shortcut.id,
          label: shortcut.label,
          key: shortcut.key,
          text: shortcut.text,
          enabled: shortcut.enabled !== false,
        })),
        customCommands: (config.customCommands ?? []).map(command => ({
          name: command.name,
          command: command.command,
        })),
        voiceTranscription: buildRemotePwaVoiceAffordance(config),
        sessionAgents: buildRemotePwaSessionAgents(config.defaultOrchestratorAgent),
        chatTabsEnabled: config.chatTabsEnabled === true,
        os: machineOs(process.platform),
        resumePausedOnOpen: config.resumePausedOnOpen !== false,
        ...(!glassesPaneCaller() && {
          pinnedProfiles: config.pinnedProfiles ?? [],
          defaultSessionPinned: config.defaultSessionPinned === true,
        }),
        ...(!glassesPaneCaller() && process.platform === 'darwin' && config.remoteScreenEnabled === true && { remoteScreen: true }),
      };
    };
    commandRegistry.register('remote:pwa-affordances', buildAffordances);
    commandRegistry.bindChannel(ipcMain, 'remote:pwa-affordances');

    // The settings a paired phone may write: the shortcut list and voice keys. Key sharing has its own commands.
    commandRegistry.register('remote:settings:update', async (patch: PaneCommandValue): Promise<HostAffordances> => {
      const unknown = Object.keys(decodeBoundary(patch, boundary.jsonObject)).filter(field => !(field in remoteSettingsFields));
      if (unknown.length > 0) throw new Error(`remote:settings:update does not accept ${unknown.join(', ')}`);
      const decoded: RemoteSettingsPatch = decodeBoundary(patch, boundary.object(remoteSettingsFields));
      const taken = sharedShortcutLetter(decoded.terminalShortcuts ?? []);
      if (taken) throw new Error(`Two enabled shortcuts use the letter ${taken}`);
      assertVoiceKeys(decoded);
      await configManager.updateConfig(decoded);
      notifySettingsChanged();
      return buildAffordances();
    });
    commandRegistry.bindChannel(ipcMain, 'remote:settings:update');

    // A paired full-access client or the workspace owner. An open loopback listener
    // admits unpaired browsers too, so there we require affirmative proof of ownership.
    const requireAccess = () => {
      const daemon = configManager.getConfig().remoteDaemon;
      const needsPairing = daemon?.host.config.pairingRequired || daemon?.relay?.enabled;
      if (!isRemotePaneCommand() || paneCommandCaller() || teammatePaneCaller() || readOnlyPaneCaller() ||
        glassesPaneCaller() || ownerLoginOffPaneCaller() || (!ownerDevicePaneCaller() && !needsPairing)) {
        throw new PaneError('ERR_HOST_SETTINGS_ACCESS', 'This connection cannot manage host settings.', 'Use the owner login or pair a full-access device.');
      }
    };
    commandRegistry.register('remote:host-settings:get', async () => {
      requireAccess();
      const config = await configManager.reloadFromDisk();
      if (configManager.getFileProblem()) throw new PaneError('CONFIG_INVALID', 'Pane cannot read the host settings.', 'Repair config.json on the host and retry.');
      return hostSettings(config);
    });
    commandRegistry.register('remote:host-settings:update', async (patch: PaneCommandValue) => {
      requireAccess();
      const updates = hostSettings(patch, true);
      if (sharedShortcutLetter(updates.terminalShortcuts ?? [])) {
        throw new PaneError('ERR_SHORTCUT_CONFLICT', 'Two shortcuts use the same letter.', 'Choose a different letter for one shortcut.');
      }
      return hostSettings(await applyConfig(updates, true));
    });
    commandRegistry.bindChannels(ipcMain, ['remote:host-settings:get', 'remote:host-settings:update']);

    // Terminals spawn on the active host, so a remote client reads and sets the host's shell.
    commandRegistry.register('terminal:get-shell-settings', () => ({
      shells: ShellDetector.getAvailableShells(),
      preferredShell: configManager.getConfig().preferredShell ?? 'auto',
    }));
    commandRegistry.register('terminal:set-preferred-shell', async (shell: PaneCommandValue) => {
      await configManager.updateConfig({
        preferredShell: decodeBoundary(shell, boundary.enumeration('auto', 'gitbash', 'powershell', 'pwsh', 'cmd')),
      });
    });
    commandRegistry.bindChannels(ipcMain, ['terminal:get-shell-settings', 'terminal:set-preferred-shell']);
  }

  ipcMain.handle('config:get', async (): Promise<{ success: boolean; data?: AppConfig; error?: string }> => {
    try {
      // Always reload from disk to pick up external changes (e.g., from setup scripts)
      const config = await configManager.reloadFromDisk();
      if (config.remoteDaemon?.client.mode === 'remote') {
        const id = config.remoteDaemon.client.activeProfileId;
        try {
          await requestHost(id);
        } catch (error) {
          if (configManager.getConfig().remoteDaemon?.client.activeProfileId === id) {
            lastHost = undefined;
            const message = error instanceof PaneError ? paneErrorText(error) : error instanceof Error ? error.message : 'Could not load host settings.';
            hostError = { id, message };
          }
        }
        return { success: true, data: view(configManager.getConfig()) };
      }
      return { success: true, data: view(config) };
    } catch (error) {
      console.error('Failed to get config:', error);
      return { success: false, error: 'Failed to get config' };
    }
  });

  async function applyConfig(updates: UpdateConfigRequest, durable = false) {
    // Check if Claude path is being updated
    const oldConfig = configManager.getConfig();
    const claudePathChanged = updates.claudeExecutablePath !== undefined &&
                             updates.claudeExecutablePath !== oldConfig.claudeExecutablePath;
    const managedAgentsMdChanged = updates.agentContext?.managedAgentsMd !== undefined
      && updates.agentContext.managedAgentsMd !== oldConfig.agentContext?.managedAgentsMd;
    const registerMcpChanged = (updates.agentContext?.registerMcp !== undefined
      && updates.agentContext.registerMcp !== (oldConfig.agentContext?.registerMcp !== false))
      || (updates.agentContext?.mcpToolsets !== undefined
        && updates.agentContext.mcpToolsets.join(',') !== (oldConfig.agentContext?.mcpToolsets ?? []).join(','));
    const homeSkillChanged = updates.agentContext?.homeSkill !== undefined
      && updates.agentContext.homeSkill !== isPaneHomeSkillEnabled(oldConfig);
    assertVoiceKeys(updates);

    let updatedConfig = await configManager.updateConfig(
      managedAgentsMdChanged && updates.agentContext?.managedAgentsMd === false
        ? { ...updates, agentContext: { ...updates.agentContext, cleanupPending: true } }
        : updates,
      { durable },
    );

    if (updates.autoStartOnBoot !== undefined) {
      syncAutoStartOnBoot(app, updates.autoStartOnBoot !== false);
    }

    // Clear Claude availability cache if the path changed
    if (claudePathChanged) {
      claudeCodeManager.clearAvailabilityCache();
      console.log('[Config] Claude executable path changed, cleared availability cache');
    }

    if (managedAgentsMdChanged) {
      const cleanupSucceeded = await applyManagedAgentsMdSetting(configManager.getConfig(), {
        all: () => databaseService.getAllProjects(),
        active: () => sessionManager.getActiveProject(),
      });
      if (updates.agentContext?.managedAgentsMd === false && cleanupSucceeded) {
        updatedConfig = await configManager.updateConfig({ agentContext: { cleanupPending: false } });
      }
    }

    if (homeSkillChanged) {
      const distros = databaseService.getAllProjects()
        .flatMap(project => project.wsl_enabled && project.wsl_distribution ? [project.wsl_distribution] : []);
      await syncPaneHomeSkill(configManager.getConfig(), undefined, distros)
        .catch(error => console.warn('[Config] Failed to update the Pane home skill after setting change:', error));
    }

    if (registerMcpChanged) {
      syncPaneMcpForApp({
        isPackaged: app.isPackaged,
        config: configManager.getConfig(),
        getProjects: () => databaseService.getAllProjects(),
      });
    }

    // Apply UI scale live
    if (updates.uiScale !== undefined) {
      const mainWindow = getMainWindow();
      console.log('[Config] UI scale update requested:', updates.uiScale, 'mainWindow:', !!mainWindow);
      if (mainWindow) {
        mainWindow.webContents.setZoomFactor(updates.uiScale);
      }
    }

    // Send terminal font update to renderer for live preview
    if (updates.terminalFontFamily !== undefined || updates.terminalFontSize !== undefined) {
      const mainWindow = getMainWindow();
      if (mainWindow) {
        const config = configManager.getConfig();
        mainWindow.webContents.send('config:terminal-font-updated', {
          terminalFontFamily: config.terminalFontFamily,
          terminalFontSize: config.terminalFontSize,
        });
      }
    }

    notifySettingsChanged();
    return updatedConfig;
  }

  const save = async (updates: UpdateConfigRequest, expectedHost?: string | null) => {
    const client = configManager.getConfig().remoteDaemon?.client;
    const id = client?.mode === 'remote' ? client.activeProfileId : null;
    if (Object.keys(updates).some(key => Object.hasOwn(hostFields, key))) {
      if (expectedHost !== undefined && expectedHost !== id) throw changedHost();
      if (client?.mode === 'remote') {
        // Apply both in Shortcuts saves host snippets and desktop key bindings together.
        // Send only the projected patch, and leave the desktop untouched on host failure.
        await requestHost(id, hostSettings(updates));
        updates = desktopSettings(updates);
        if (!Object.keys(updates).length) return view(configManager.getConfig());
      } else if (remote.isRemoteModeActive()) throw changedHost();
    }
    return view(await applyConfig(updates));
  };

  ipcMain.handle('config:update', async (_event, updates: UpdateConfigRequest, expectedHost?: string | null) => {
    try {
      return { success: true, data: await save(updates, expectedHost) };
    } catch (error) {
      console.error('Failed to update config:', error);
      if (error instanceof AppearanceValidationError) {
        return { success: false, error: error.message };
      }
      if (error instanceof PaneError) {
        return { success: false, error: paneErrorText(error) };
      }
      return { success: false, error: 'Failed to update config' };
    }
  });

  // Desktop Settings only, so a paired device can't make this host send keys to Deepgram.
  ipcMain.handle('config:check-deepgram-key', async (_event, key: string) => checkDeepgramKey(key));

  ipcMain.handle('config:get-session-preferences', async () => {
    try {
      const client = configManager.getConfig().remoteDaemon?.client;
      const preferences = client?.mode === 'remote'
        ? (await requestHost(client.activeProfileId)).sessionCreationPreferences ?? {}
        : configManager.getSessionCreationPreferences();
      return { success: true, data: preferences };
    } catch (error) {
      console.error('Failed to get session creation preferences:', error);
      return { success: false, error: 'Failed to get session creation preferences' };
    }
  });

  ipcMain.handle('config:update-session-preferences', async (_event, preferences: NonNullable<AppConfig['sessionCreationPreferences']>, expectedHost?: string | null) => {
    try {
      await save({ sessionCreationPreferences: preferences }, expectedHost);
      return { success: true };
    } catch (error) {
      console.error('Failed to update session creation preferences:', error);
      return { success: false, error: 'Failed to update session creation preferences' };
    }
  });

  ipcMain.handle('config:get-monospace-fonts', async () => {
    try {
      const fonts = await new Promise<string[]>((resolve) => {
        const parseFcList = (stdout: string): string[] => {
          const families = new Set<string>();
          for (const line of stdout.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const family = trimmed.split(',')[0].trim();
            if (family) families.add(family);
          }
          return [...families].sort((a, b) => a.localeCompare(b));
        };

        const enumerateWindowsFonts = (): void => {
          const psCommand = `[System.Reflection.Assembly]::LoadWithPartialName('System.Drawing') | Out-Null; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }`;
          execFile('powershell.exe', ['-NoProfile', '-Command', psCommand], { timeout: 10000, windowsHide: true }, (psError, psStdout) => {
            if (psError) {
              console.warn('[Config] PowerShell font enumeration failed:', psError.message);
              resolve([]);
              return;
            }
            const monoKeywords = ['mono', 'courier', 'console', 'code', 'fixed', 'terminal', 'cascadia', 'fira', 'jetbrains', 'hack', 'iosevka', 'inconsolata', 'source code'];
            const isLikelyMonoFont = (name: string): boolean => {
              const lowerName = name.toLowerCase();
              return monoKeywords.some(k => lowerName.includes(k));
            };
            const families = new Set<string>();
            for (const line of psStdout.split('\n')) {
              const name = line.trim();
              if (name) {
                families.add(name);
              }
            }
            resolve([...families].sort((a, b) => {
              const aLikelyMono = isLikelyMonoFont(a);
              const bLikelyMono = isLikelyMonoFont(b);
              if (aLikelyMono !== bLikelyMono) {
                return aLikelyMono ? -1 : 1;
              }
              return a.localeCompare(b);
            }));
          });
        };

        if (process.platform === 'win32') {
          enumerateWindowsFonts();
          return;
        }

        // Try fc-list first (Linux natively, macOS via Homebrew or package managers)
        execFile('fc-list', [':spacing=mono', 'family'], { timeout: 5000 }, (fcError, fcStdout) => {
          if (!fcError && fcStdout.trim()) {
            resolve(parseFcList(fcStdout));
            return;
          }

          // Fallback: platform-specific font enumeration
          if (process.platform === 'darwin') {
            // macOS: use system_profiler to list all fonts, filter for common mono families
            execFile('system_profiler', ['SPFontsDataType', '-json'], { timeout: 10000 }, (spError, spStdout) => {
              if (spError) {
                console.warn('[Config] system_profiler failed:', spError.message);
                resolve([]);
                return;
              }
              try {
                const data = decodeBoundary(JSON.parse(spStdout), boundary.object({
                  SPFontsDataType: boundary.optional(boundary.array(boundary.object({
                    _name: boundary.optional(boundary.string),
                    family: boundary.optional(boundary.string),
                  }))),
                }));
                const families = new Set<string>();
                const monoKeywords = ['mono', 'courier', 'console', 'code', 'fixed', 'menlo', 'terminal'];
                for (const font of data.SPFontsDataType || []) {
                  const family = font.family || font._name || '';
                  if (family && monoKeywords.some(k => family.toLowerCase().includes(k))) {
                    families.add(family);
                  }
                }
                resolve([...families].sort((a, b) => a.localeCompare(b)));
              } catch {
                resolve([]);
              }
            });
          } else {
            console.warn('[Config] fc-list failed, no platform fallback for', process.platform);
            resolve([]);
          }
        });
      });
      return { success: true, data: fonts };
    } catch (error) {
      console.error('Failed to get monospace fonts:', error);
      return { success: false, data: [] };
    }
  });
}

/** Refuses a voice key that can't be one, such as pasted prose, before anything is saved. */
function assertVoiceKeys(patch: Partial<Record<VoiceKeyField, string>>): void {
  for (const field of VOICE_KEY_FIELDS) {
    const value = patch[field];
    const problem = value === undefined ? null : voiceKeyProblem(field, value);
    if (problem) throw new PaneError('ERR_VOICE_KEY_INVALID', `${problem.message} No settings were saved.`, problem.next);
  }
}

/** Tells phones and desktop to refetch `remote:pwa-affordances`. Carries no values, so no key ever rides an event. */
function notifySettingsChanged(): void {
  getPaneEventSink().send('remote:settings-changed');
}

const remoteSettingsFields = {
  terminalShortcuts: hostFields.terminalShortcuts,
  deepgramApiKey: boundary.optional(boundary.nonEmptyString),
  openRouterApiKey: boundary.optional(boundary.nonEmptyString),
  falApiKey: boundary.optional(boundary.nonEmptyString),
};

function buildRemotePwaSessionAgents(configuredAgent: PaneChatAgent | undefined): RemotePwaSessionAgents {
  const agents = agentPresetsForPlatform(process.platform)
    .map(preset => preset.id)
    .filter(isConfiguredAgent);
  const preferred = normalizePaneChatAgent(configuredAgent);
  return { agents, defaultAgent: agents.includes(preferred) ? preferred : agents[0] ?? preferred };
}

function buildRemotePwaVoiceAffordance(config: AppConfig): RemotePwaAffordances['voiceTranscription'] {
  const fal = hasConfiguredValue(config.falApiKey, process.env.FAL_KEY);
  const deepgram = hasConfiguredValue(config.deepgramApiKey, process.env.DEEPGRAM_API_KEY);
  const openRouter = hasConfiguredValue(config.openRouterApiKey, process.env.OPENROUTER_API_KEY);
  // OpenRouter only cleans up the text; each mode works without it.
  const recorded = fal;
  const streaming = deepgram;
  const availableModes: VoiceTranscriptionMode[] = [];

  if (streaming) {
    availableModes.push('streaming');
  }
  if (recorded) {
    availableModes.push('recorded');
  }

  const configuredDefault = isVoiceTranscriptionMode(config.voiceTranscriptionMode)
    ? config.voiceTranscriptionMode
    : 'streaming';
  const defaultMode = availableModes.includes(configuredDefault)
    ? configuredDefault
    : (availableModes[0] ?? configuredDefault);

  return {
    availableModes,
    defaultMode,
    configured: {
      cleanup: openRouter,
      recorded,
      streaming,
      fal,
      deepgram,
      openRouter,
    },
    modes: {
      streaming: {
        label: 'Live',
        priceLabel: '~$0.462/hr ASR + cleanup',
        latencyLabel: 'Realtime text while speaking',
        recommended: true,
      },
      recorded: {
        label: 'Batch',
        priceLabel: '~$0.084/hr full pipeline',
        latencyLabel: 'Text appears after stop',
        recommended: false,
      },
    },
  };
}

function hasConfiguredValue(...values: Array<string | undefined>): boolean {
  return values.some(value => Boolean(value?.trim()));
}

function isVoiceTranscriptionMode(value: string | undefined): value is VoiceTranscriptionMode {
  return value === 'recorded' || value === 'streaming';
}
