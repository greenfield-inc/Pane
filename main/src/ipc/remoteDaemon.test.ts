import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultRemoteDaemonConfig,
  decodePaneRemoteConnection,
  encodePaneRemoteConnection,
  type RemoteDaemonConfig,
  type RemoteHostSetupResult,
} from '../../../shared/types/remoteDaemon';
import { authenticateRemoteDaemonBearerToken } from '../daemon/auth';
import { remotePaneClientController } from '../daemon/client/remotePaneClient';
import { remoteHostRuntimeStateStore } from '../daemon/remoteHostRuntimeState';
import { disconnectActiveRemoteHostClients as disconnectActiveRemoteHostClientsImpl } from '../daemon/remoteTransportController';
import {
  readConfiguredTailscaleServeAccess as readConfiguredTailscaleServeAccessImpl,
  setupRemoteHost as setupRemoteHostImpl,
} from '../daemon/setupRemoteHost';
import { registerRemoteDaemonHandlers as registerRemoteDaemonHandlersImpl } from './remoteDaemon';
import type { PaneCommandValue } from '../daemon/commandRegistry';

const readConfiguredTailscaleServeAccess = vi.fn<typeof readConfiguredTailscaleServeAccessImpl>();
const setupRemoteHost = vi.fn<typeof setupRemoteHostImpl>();
const disconnectActiveRemoteHostClients = vi.fn<typeof disconnectActiveRemoteHostClientsImpl>()
  .mockReturnValue(0);

function registerTestRemoteDaemonHandlers(
  ipcMain: Parameters<typeof registerRemoteDaemonHandlersImpl>[0],
  services: Omit<Parameters<typeof registerRemoteDaemonHandlersImpl>[1], 'dependencies'>,
): void {
  registerRemoteDaemonHandlersImpl(ipcMain, {
    ...services,
    dependencies: {
      disconnectActiveRemoteHostClients,
      readConfiguredTailscaleServeAccess,
      setupRemoteHost,
    },
  });
}

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

function tailscaleAccess(baseUrl: string, tailscaleIp: string, listenPort = 42137): NonNullable<RemoteDaemonConfig['host']['access']> {
  return {
    baseUrl,
    tunnel: {
      kind: 'tailscale',
      selected: true,
      command: `tailscale serve --bg --tls-terminated-tcp=443 ${listenPort}`,
      tailscaleIp,
    },
    updatedAt: '2026-05-18T20:00:00.000Z',
  };
}

interface IpcMainStub {
  handlers: Map<string, (_event: { readonly sender: object }, ...args: PaneCommandValue[]) => Promise<PaneCommandValue>>;
  handle(channel: string, listener: (_event: { readonly sender: object }, ...args: PaneCommandValue[]) => Promise<PaneCommandValue>): void;
}

interface ConfigManagerStub {
  getConfig(): { remoteDaemon?: RemoteDaemonConfig };
  updateConfig(updates: { remoteDaemon?: RemoteDaemonConfig }): Promise<{ remoteDaemon?: RemoteDaemonConfig }>;
  updateConfigWith(update: (current: { remoteDaemon?: RemoteDaemonConfig }) => { remoteDaemon?: RemoteDaemonConfig }): Promise<{ remoteDaemon?: RemoteDaemonConfig }>;
}

function createIpcMainStub(): IpcMainStub {
  const handlers = new Map<string, (_event: { readonly sender: object }, ...args: PaneCommandValue[]) => Promise<PaneCommandValue>>();

  return {
    handlers,
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
  };
}

function createConfigManagerStub(initialConfig?: RemoteDaemonConfig): ConfigManagerStub {
  let remoteDaemon = initialConfig;

  return {
    getConfig() {
      return { remoteDaemon };
    },
    async updateConfig(updates) {
      remoteDaemon = updates.remoteDaemon;
      return { remoteDaemon };
    },
    async updateConfigWith(update) {
      remoteDaemon = update({ remoteDaemon }).remoteDaemon;
      return { remoteDaemon };
    },
  };
}

/** Writes in one queue, as ConfigManager's are; `holdWrites` keeps the next write in progress until released. */
function createQueuedConfigManagerStub(): ConfigManagerStub & { holdWrites(): () => void } {
  let remoteDaemon: RemoteDaemonConfig | undefined;
  let queue: Promise<void> = Promise.resolve();
  let hold: Promise<void> | undefined;
  const enqueue = (write: () => void): Promise<{ remoteDaemon?: RemoteDaemonConfig }> => {
    const held = hold;
    const run = queue.then(async () => {
      if (held) await held;
      write();
      return { remoteDaemon };
    });
    queue = run.then(() => undefined, () => undefined);
    return run;
  };
  return {
    getConfig: () => ({ remoteDaemon }),
    updateConfig: updates => enqueue(() => { remoteDaemon = updates.remoteDaemon; }),
    updateConfigWith: update => enqueue(() => { remoteDaemon = update({ remoteDaemon }).remoteDaemon; }),
    holdWrites() {
      let release = (): void => undefined;
      hold = new Promise(resolve => { release = resolve; });
      return () => { hold = undefined; release(); };
    },
  };
}

function createClientDroppingConfigManagerStub(initialConfig: RemoteDaemonConfig): ConfigManagerStub {
  let remoteDaemon: RemoteDaemonConfig | undefined = initialConfig;

  return {
    getConfig() {
      return { remoteDaemon };
    },
    async updateConfig(updates) {
      remoteDaemon = updates.remoteDaemon
        ? {
            ...updates.remoteDaemon,
            host: {
              ...updates.remoteDaemon.host,
              clients: [],
            },
          }
        : undefined;
      return { remoteDaemon };
    },
    async updateConfigWith(update) {
      return this.updateConfig(update({ remoteDaemon }));
    },
  };
}

function expectConnectionCodeAuthenticates(configManager: ConfigManagerStub, connectionCode: string | undefined): void {
  const payload = decodePaneRemoteConnection(connectionCode ?? '');
  const clients = configManager.getConfig().remoteDaemon?.host.clients ?? [];

  expect(authenticateRemoteDaemonBearerToken(`Bearer ${payload.token}`, clients)).toMatchObject({
    ok: true,
  });
}

function expectConnectionCodeForbidden(configManager: ConfigManagerStub, connectionCode: string | undefined): void {
  const payload = decodePaneRemoteConnection(connectionCode ?? '');
  const clients = configManager.getConfig().remoteDaemon?.host.clients ?? [];

  expect(authenticateRemoteDaemonBearerToken(`Bearer ${payload.token}`, clients)).toMatchObject({
    ok: false,
    statusCode: 403,
  });
}

describe('remote daemon IPC', () => {
  afterEach(() => {
    vi.mocked(setupRemoteHost).mockReset();
    vi.mocked(readConfiguredTailscaleServeAccess).mockReset();
    vi.mocked(disconnectActiveRemoteHostClients).mockReset();
    vi.mocked(disconnectActiveRemoteHostClients).mockReturnValue(0);
    vi.restoreAllMocks();
    remoteHostRuntimeStateStore.resetForTests();
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
    }
  });

  function createSetupResult(overrides: Partial<RemoteHostSetupResult> = {}): Omit<RemoteHostSetupResult, 'dataDirectoryMode'> {
    return {
      paneDir: '/tmp/pane',
      configPath: '/tmp/pane/config.json',
      label: 'Office Mac mini',
      listenPort: 42137,
      channel: 'stable',
      connectionCode: 'pane-remote://encoded',
      tunnel: {
        kind: 'manual',
        selected: true,
        note: 'Use your tunnel before connecting.',
      },
      fallbackTunnelCommands: [],
      service: {
        strategy: 'manual',
        installed: false,
        started: false,
        message: 'Service installation disabled',
      },
      manualDaemonCommand: 'pane --daemon-headless',
      wroteConfig: true,
      ...overrides,
    };
  }

  it('returns normalized remote daemon defaults when config is missing', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    await expect(ipcMain.handlers.get('remote-daemon:get-config')?.({})).resolves.toEqual({
      success: true,
      data: createDefaultRemoteDaemonConfig(),
    });
  });

  it('persists connection profiles and client state through dedicated handlers', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    const send = vi.fn();

    registerTestRemoteDaemonHandlers(ipcMain, {
      configManager,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
    });

    const upsertProfile = ipcMain.handlers.get('remote-daemon:upsert-connection-profile');
    const updateClientState = ipcMain.handlers.get('remote-daemon:update-client-state');
    const getConfig = ipcMain.handlers.get('remote-daemon:get-config');
    vi.spyOn(remotePaneClientController, 'activateProfile').mockResolvedValue({
      mode: 'remote',
      status: 'connected',
      activeProfileId: 'profile-1',
      activeProfileLabel: 'Mac mini',
      activeBaseUrl: 'http://127.0.0.1:42137',
      lastError: null,
    });

    await expect(upsertProfile?.({}, {
      id: 'profile-1',
      label: 'Mac mini',
      baseUrl: 'http://127.0.0.1:42137',
      token: 'secret-token',
      transport: 'http+sse',
    })).resolves.toEqual({
      success: true,
      data: [{
        id: 'profile-1',
        label: 'Mac mini',
        baseUrl: 'http://127.0.0.1:42137',
        token: 'secret-token',
        transport: 'http+sse',
      }],
    });

    await expect(updateClientState?.({}, {
      activeProfileId: 'profile-1',
      mode: 'remote',
    })).resolves.toMatchObject({
      success: true,
      data: {
        computers: [{
          id: 'profile-1',
          label: 'Mac mini',
          routes: [expect.objectContaining({ baseUrl: 'http://127.0.0.1:42137', token: 'secret-token' })],
        }],
        activeProfileId: 'profile-1',
        mode: 'remote',
      },
    });
    // The controller requests restoration after the config commit, with an acknowledgement ID.
    expect(send).not.toHaveBeenCalledWith('remote-daemon:resync-required', { hostChanged: true, machineId: 'local' });

    await expect(getConfig?.({})).resolves.toEqual({
      success: true,
      data: {
        host: {
          config: createDefaultRemoteDaemonConfig().host.config,
          clients: [],
          mobilePush: { registrations: [], attentionSequence: 0, panelStates: {} },
        },
        client: {
          computers: [{
            id: 'profile-1',
            label: 'Mac mini',
            routes: [{ id: 'public:http://127.0.0.1:42137', kind: 'public', source: 'manual', baseUrl: 'http://127.0.0.1:42137', token: 'secret-token' }],
          }],
          profiles: [],
          activeProfileId: 'profile-1',
          mode: 'remote',
        },
      },
    });
  });

  it('returns the current remote daemon connection state', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    vi.spyOn(remotePaneClientController, 'getConnectionState').mockReturnValue({
      mode: 'local',
      status: 'local',
      activeProfileId: null,
      activeProfileLabel: null,
      activeBaseUrl: null,
      lastError: null,
    });

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    await expect(ipcMain.handlers.get('remote-daemon:get-connection-state')?.({})).resolves.toEqual({
      success: true,
      data: {
        mode: 'local',
        status: 'local',
        activeProfileId: null,
        activeProfileLabel: null,
        activeBaseUrl: null,
        lastError: null,
      },
    });
  });

  it('returns the current remote daemon host runtime state', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    const hostConfig = {
      ...createDefaultRemoteDaemonConfig().host.config,
      enabled: true,
      listenPort: 42138,
    };
    // A health refresh looks up where Pane is installed: `where` twice on Windows, which on a busy runner
    // outlasted the 5 s test timeout. This test is about the state the handler returns, not that lookup.
    vi.spyOn(remoteHostRuntimeStateStore, 'refreshExecutableHealth').mockImplementation(async () => remoteHostRuntimeStateStore.getState());
    remoteHostRuntimeStateStore.setLive(hostConfig, {
      host: '127.0.0.1',
      port: 42138,
    });

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    await expect(ipcMain.handlers.get('remote-daemon:get-host-state')?.({})).resolves.toMatchObject({
      success: true,
      data: {
        enabled: true,
        status: 'live',
        listenHost: '127.0.0.1',
        listenPort: 42138,
        lastError: null,
      },
    });
  });

  it('sets up a remote host with the current Pane data directory by default', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    vi.mocked(setupRemoteHost).mockImplementation(async (options) => {
      await options.writeConfig?.({
        remoteDaemon: createDefaultRemoteDaemonConfig(),
      });
      return createSetupResult({
        paneDir: options.paneDir ?? '/tmp/pane',
        label: options.label ?? 'Office Mac mini',
        listenPort: options.listenPort ?? 42137,
      });
    });

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const setupHost = ipcMain.handlers.get('remote-daemon:setup-host');
    const response = await setupHost?.({}, {
      label: 'Office Mac mini',
      listenPort: 42137,
      preferTunnel: 'ssh',
    });

    expect(response).toMatchObject({
      success: true,
      data: {
        dataDirectoryMode: 'current',
        label: 'Office Mac mini',
        listenPort: 42137,
        connectionCode: 'pane-remote://encoded',
      },
    });
    expect(setupRemoteHost).toHaveBeenCalledWith(expect.objectContaining({
      label: 'Office Mac mini',
      listenPort: 42137,
      preferTunnel: 'ssh',
      autoSelectListenPort: true,
      installService: false,
      existingConfig: expect.any(Object),
      writeConfig: expect.any(Function),
    }));
    expect(configManager.getConfig().remoteDaemon).toEqual(createDefaultRemoteDaemonConfig());
  });

  it('shows setup progress and reports the Tailscale step when Tailscale is missing', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    const send = vi.fn();
    const track = vi.fn();
    vi.mocked(setupRemoteHost).mockImplementation((options) => setupRemoteHostImpl({
      ...options,
      asyncCommandRunner: async () => ({ ok: false, stdout: '', stderr: 'not found' }),
    }));

    registerTestRemoteDaemonHandlers(ipcMain, {
      configManager,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
      // SAFETY: The handler only calls track on the analytics manager.
      analyticsManager: { track } as never,
    });

    const response = await ipcMain.handlers.get('remote-daemon:setup-host')?.({}, { label: 'Office Mac mini' });

    expect(response).toMatchObject({ success: false, error: expect.stringContaining('Tailscale is not installed.') });
    expect(send).toHaveBeenCalledWith('remote-daemon:setup-progress', { step: 'port', status: 'passed' });
    expect(send).toHaveBeenLastCalledWith('remote-daemon:setup-progress', {
      step: 'tailscale',
      status: 'failed',
      detail: expect.stringContaining('Tailscale is not installed.'),
    });
    const failures = track.mock.calls.filter(([eventName]) => eventName === 'remote_pane_host_setup_failed');
    expect(failures).toEqual([['remote_pane_host_setup_failed', expect.objectContaining({
      result: 'failed',
      failure_stage: 'setup_host',
      failed_check: 'setup_tailscale',
    })]]);
  });

  it('builds an interactive Tailscale setup command for the current Pane data directory', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();

    registerTestRemoteDaemonHandlers(ipcMain, { configManager, app: { isPackaged: false } });

    const getCommand = ipcMain.handlers.get('remote-daemon:get-interactive-setup-command');
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const response = await getCommand?.({}, {
      label: 'Windows WSL Smoke',
      listenPort: 42139,
      preferTunnel: 'tailscale',
    }) as { success?: boolean; data?: { command?: string } };

    expect(response).toMatchObject({
      success: true,
      data: {
        command: expect.stringContaining('pane-remote-setup.js'),
      },
    });
    expect(response.data?.command).toContain('--interactive-tailscale-setup');
    expect(response.data?.command).toContain('--auto-listen-port');
    expect(response.data?.command).toContain('--prefer-tunnel');
    expect(response.data?.command).toContain('--pane-dir');
    expect(response.data?.command).toContain('--label');
    expect(response.data?.command).toContain('--listen-port');
    expect(response.data?.command).toContain('--no-install-service');
    expect(response.data?.command).toContain('Windows WSL Smoke');
  });

  it('builds an interactive Tailscale client setup command', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const getCommand = ipcMain.handlers.get('remote-daemon:get-interactive-client-setup-command');
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const response = await getCommand?.({}) as { success?: boolean; data?: { command?: string } };

    expect(response).toMatchObject({
      success: true,
      data: {
        command: expect.stringContaining('sudo tailscale up'),
      },
    });
    expect(response.data?.command).toContain('tailscale.com/install.sh');
    expect(response.data?.command).not.toContain('serve --bg');
  });

  it('uses the macOS Tailscale CLI or installs the Homebrew formula when needed', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const getCommand = ipcMain.handlers.get('remote-daemon:get-interactive-client-setup-command');
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const response = await getCommand?.({}) as { success?: boolean; data?: { command?: string } };

    expect(response).toMatchObject({
      success: true,
      data: {
        command: expect.stringContaining('brew install tailscale'),
      },
    });
    expect(response.data?.command).toContain('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
    expect(response.data?.command).toContain('brew services start tailscale');
    expect(response.data?.command).toContain('TAILSCALE_BE_CLI=1');
    expect(response.data?.command).not.toContain('brew install --cask tailscale');
    expect(response.data?.command).not.toContain('serve --bg');
  });

  it('preserves Tailscale tunnel metadata when importing a connection code', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    const connectionCode = encodePaneRemoteConnection({
      v: 1,
      label: 'WSL',
      baseUrl: 'https://parsa-sl7.taila5e94c.ts.net',
      token: 'secret-token',
      transport: 'http+sse',
      tunnel: {
        kind: 'tailscale',
        selected: true,
        command: 'tailscale serve --bg --tls-terminated-tcp=443 42137',
        tailscaleIp: '100.127.116.52',
      },
    });

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const importCode = ipcMain.handlers.get('remote-daemon:import-connection-code');
    const response = await importCode?.({}, {
      code: connectionCode,
      connect: false,
    });

    expect(response).toMatchObject({
      success: true,
      data: {
        profile: {
          label: 'WSL',
          baseUrl: 'https://parsa-sl7.taila5e94c.ts.net',
          tunnel: {
            kind: 'tailscale',
            selected: true,
            tailscaleIp: '100.127.116.52',
          },
        },
        connected: false,
      },
    });
    expect(configManager.getConfig().remoteDaemon?.client.computers.flatMap((computer) => computer.routes.map((route) => ({ ...route, id: computer.id, label: computer.label })))[0]).toMatchObject({
      label: 'WSL',
      tunnel: {
        kind: 'tailscale',
        selected: true,
        tailscaleIp: '100.127.116.52',
      },
    });
  });

  it('saves an imported profile without switching runtime when import connection activation fails', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    const send = vi.fn();
    const connectionCode = encodePaneRemoteConnection({
      v: 1,
      label: 'WSL',
      baseUrl: 'https://parsa-sl7.taila5e94c.ts.net',
      token: 'secret-token',
      transport: 'http+sse',
      tunnel: {
        kind: 'tailscale',
        selected: true,
        command: 'tailscale serve --bg --tls-terminated-tcp=443 42137',
        tailscaleIp: '100.127.116.52',
      },
    });
    vi.spyOn(remotePaneClientController, 'activateProfile').mockRejectedValue(new Error('Remote daemon not ready yet'));

    registerTestRemoteDaemonHandlers(ipcMain, {
      configManager,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
    });

    const importCode = ipcMain.handlers.get('remote-daemon:import-connection-code');

    await expect(importCode?.({}, {
      code: connectionCode,
      connect: true,
    })).resolves.toMatchObject({
      success: true,
      data: {
        profile: {
          label: 'WSL',
          baseUrl: 'https://parsa-sl7.taila5e94c.ts.net',
        },
        connected: false,
        connectionError: 'Remote daemon not ready yet',
      },
    });

    expect(send).not.toHaveBeenCalledWith('remote-daemon:resync-required', { hostChanged: true, machineId: 'local' });
    expect(configManager.getConfig().remoteDaemon?.client).toMatchObject({
      activeProfileId: null,
      mode: 'local',
      computers: [{
        label: 'WSL',
        routes: [{ kind: 'tailscale', baseUrl: 'https://parsa-sl7.taila5e94c.ts.net' }],
      }],
    });
  });

  it('updates an existing imported profile instead of duplicating the same connection code', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    const connectionCode = encodePaneRemoteConnection({
      v: 1,
      label: 'PARSA-SL7 Pane daemon',
      baseUrl: 'https://parsa-sl7.taila5e94c.ts.net',
      token: 'secret-token',
      transport: 'http+sse',
      tunnel: {
        kind: 'tailscale',
        selected: true,
        command: 'tailscale serve --bg http://127.0.0.1:42137',
        tailscaleIp: '100.127.116.52',
      },
    });

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const importCode = ipcMain.handlers.get('remote-daemon:import-connection-code');
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const firstResponse = await importCode?.({}, {
      code: connectionCode,
      connect: false,
    }) as { success?: boolean; data?: { profile?: { id?: string } } };
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const secondResponse = await importCode?.({}, {
      code: connectionCode,
      connect: false,
    }) as { success?: boolean; data?: { profile?: { id?: string } } };

    expect(firstResponse.success).toBe(true);
    expect(secondResponse.success).toBe(true);
    expect(secondResponse.data?.profile?.id).toBe(firstResponse.data?.profile?.id);
    expect(configManager.getConfig().remoteDaemon?.client.computers).toHaveLength(1);
    expect(configManager.getConfig().remoteDaemon?.client.computers.flatMap((computer) => computer.routes.map((route) => ({ ...route, id: computer.id, label: computer.label })))[0]).toMatchObject({
      id: firstResponse.data?.profile?.id,
      label: 'PARSA-SL7 Pane daemon',
      baseUrl: 'https://parsa-sl7.taila5e94c.ts.net',
      token: 'secret-token',
      tunnel: {
        kind: 'tailscale',
        selected: true,
        tailscaleIp: '100.127.116.52',
      },
    });
  });

  it('allows isolated remote host setup with service install enabled', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    vi.mocked(setupRemoteHost).mockResolvedValue(createSetupResult({
      paneDir: '/tmp/pane-remote',
      service: {
        strategy: 'launch-agent',
        installed: true,
        started: true,
        message: 'Installed and started a LaunchAgent.',
      },
    }));

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const setupHost = ipcMain.handlers.get('remote-daemon:setup-host');
    const response = await setupHost?.({}, {
      dataDirectoryMode: 'isolated',
      paneDir: '/tmp/pane-remote',
      installService: true,
    });

    expect(response).toMatchObject({
      success: true,
      data: {
        dataDirectoryMode: 'isolated',
        paneDir: '/tmp/pane-remote',
        service: {
          strategy: 'launch-agent',
          installed: true,
          started: true,
        },
      },
    });
    expect(setupRemoteHost).toHaveBeenCalledWith(expect.objectContaining({
      paneDir: '/tmp/pane-remote',
      installService: true,
      existingConfig: undefined,
      writeConfig: undefined,
    }));
  });

  it('accepts explicitly undefined optional setup fields from the Remote Access UI', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    vi.mocked(setupRemoteHost).mockResolvedValue(createSetupResult());

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const setupHost = ipcMain.handlers.get('remote-daemon:setup-host');
    const response = await setupHost?.({}, {
      dataDirectoryMode: 'current',
      paneDir: undefined,
      preferTunnel: 'auto',
      baseUrl: undefined,
    });

    expect(response).toMatchObject({ success: true });
    expect(setupRemoteHost).toHaveBeenCalledWith(expect.objectContaining({
      preferTunnel: 'auto',
    }));
  });

  it('rejects non-loopback HTTP manual setup URLs', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const setupHost = ipcMain.handlers.get('remote-daemon:setup-host');

    await expect(setupHost?.({}, {
      preferTunnel: 'manual',
      baseUrl: 'http://192.168.1.50:42137',
    })).resolves.toEqual({
      success: false,
      error: 'HTTP remote base URLs must use a loopback host; use HTTPS for Tailscale or reverse-proxy endpoints',
    });
    expect(setupRemoteHost).not.toHaveBeenCalled();
  });

  it('falls back to local mode when deleting the active connection profile', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.client = {
      profiles: [{
        id: 'profile-1',
        label: 'Workstation',
        baseUrl: 'http://127.0.0.1:42137',
        token: 'secret-token',
        transport: 'http+sse',
      }],
      activeProfileId: 'profile-1',
      mode: 'remote',
    };

    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);
    const send = vi.fn();
    vi.spyOn(remotePaneClientController, 'switchToLocalMode').mockResolvedValue({
      mode: 'local',
      status: 'local',
      activeProfileId: null,
      activeProfileLabel: null,
      activeBaseUrl: null,
      lastError: null,
    });

    registerTestRemoteDaemonHandlers(ipcMain, {
      configManager,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
    });

    const deleteProfile = ipcMain.handlers.get('remote-daemon:delete-connection-profile');

    await expect(deleteProfile?.({}, 'profile-1')).resolves.toMatchObject({
      success: true,
      data: {
        computers: [],
        activeProfileId: null,
        mode: 'local',
      },
    });
    expect(send).toHaveBeenCalledWith('remote-daemon:resync-required', { hostChanged: true, machineId: 'local' });
  });

  it('does not resync or switch runtime when deleting an inactive connection profile', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.client = {
      profiles: [{
        id: 'profile-1',
        label: 'Workstation',
        baseUrl: 'http://127.0.0.1:42137',
        token: 'secret-token',
        transport: 'http+sse',
      }, {
        id: 'profile-2',
        label: 'Old workstation',
        baseUrl: 'http://127.0.0.1:42138',
        token: 'old-token',
        transport: 'http+sse',
      }],
      activeProfileId: 'profile-1',
      mode: 'remote',
    };

    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);
    const send = vi.fn();
    const switchToLocalMode = vi.spyOn(remotePaneClientController, 'switchToLocalMode').mockResolvedValue({
      mode: 'local',
      status: 'local',
      activeProfileId: null,
      activeProfileLabel: null,
      activeBaseUrl: null,
      lastError: null,
    });

    registerTestRemoteDaemonHandlers(ipcMain, {
      configManager,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
    });

    const deleteProfile = ipcMain.handlers.get('remote-daemon:delete-connection-profile');

    await expect(deleteProfile?.({}, 'profile-2')).resolves.toMatchObject({
      success: true,
      data: {
        computers: [{
          id: 'profile-1',
          label: 'Workstation',
          routes: [expect.objectContaining({ baseUrl: 'http://127.0.0.1:42137', token: 'secret-token' })],
        }],
        activeProfileId: 'profile-1',
        mode: 'remote',
      },
    });
    expect(switchToLocalMode).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalledWith('remote-daemon:resync-required', { hostChanged: true, machineId: 'local' });
  });

  it('switches to local runtime through client state update and resyncs the renderer', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.client = {
      profiles: [{
        id: 'profile-1',
        label: 'Workstation',
        baseUrl: 'http://127.0.0.1:42137',
        token: 'secret-token',
        transport: 'http+sse',
      }],
      activeProfileId: 'profile-1',
      mode: 'remote',
    };

    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);
    const send = vi.fn();
    const switchToLocalMode = vi.spyOn(remotePaneClientController, 'switchToLocalMode').mockResolvedValue({
      mode: 'local',
      status: 'local',
      activeProfileId: null,
      activeProfileLabel: null,
      activeBaseUrl: null,
      lastError: null,
    });

    registerTestRemoteDaemonHandlers(ipcMain, {
      configManager,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
    });

    const updateClientState = ipcMain.handlers.get('remote-daemon:update-client-state');

    await expect(updateClientState?.({}, {
      activeProfileId: null,
      mode: 'local',
    })).resolves.toMatchObject({
      success: true,
      data: {
        computers: [{
          id: 'profile-1',
          label: 'Workstation',
          routes: [expect.objectContaining({ baseUrl: 'http://127.0.0.1:42137', token: 'secret-token' })],
        }],
        activeProfileId: null,
        mode: 'local',
      },
    });
    expect(switchToLocalMode).toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith('remote-daemon:resync-required', { hostChanged: true, machineId: 'local' });
    expect(configManager.getConfig().remoteDaemon?.client).toMatchObject({
      activeProfileId: null,
      mode: 'local',
    });
  });

  it('creates a paired host client record and saved connection profile together', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const createPair = ipcMain.handlers.get('remote-daemon:create-connection-pair');
    const response = await createPair?.({}, {
      label: 'Office Mac mini',
      baseUrl: 'http://127.0.0.1:42137',
    });

    expect(response?.success).toBe(true);
    expect(response?.data?.client.label).toBe('Office Mac mini');
    expect(response?.data?.profile.label).toBe('Office Mac mini');
    expect(response?.data?.profile.baseUrl).toBe('http://127.0.0.1:42137');
    expect(response?.data?.token).toMatch(/^[0-9a-f]{48}$/);
  });

  it('creates a host connection code for the tailnet this host is on now, not the saved one', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.host.config.enabled = true;
    initialConfig.host.access = tailscaleAccess('https://parsa-devbox.taila5e94c.ts.net', '100.115.232.35');
    const liveAccess = tailscaleAccess('https://parsa-devbox.tail1234.ts.net', '100.65.125.102');
    vi.mocked(readConfiguredTailscaleServeAccess).mockResolvedValue({
      ok: true, access: liveAccess, tailnet: 'bloomapi.org.github', reapplied: true,
    });
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const createCode = ipcMain.handlers.get('remote-daemon:create-host-connection-code');
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const response = await createCode?.({}, { label: 'Office Mac mini' }) as {
      success?: boolean;
      data?: { connectionCode?: string };
    };

    expect(response.success).toBe(true);
    expect(setupRemoteHost).not.toHaveBeenCalled();
    expect(readConfiguredTailscaleServeAccess).toHaveBeenCalledWith(42137, { reapply: true });
    expect(response.data?.connectionCode).toContain('pane-remote://');

    const payload = decodePaneRemoteConnection(response.data?.connectionCode ?? '');
    expect(payload).toMatchObject({
      label: 'Office Mac mini',
      baseUrl: 'https://parsa-devbox.tail1234.ts.net',
      tunnel: {
        kind: 'tailscale',
        tailscaleIp: '100.65.125.102',
      },
    });
    expect(configManager.getConfig().remoteDaemon?.host.access).toEqual(liveAccess);
    expect(remoteHostRuntimeStateStore.getState().tailnetNotice).toMatchObject({
      tone: 'info',
      title: 'Moved to tailnet bloomapi.org.github',
      message: expect.stringContaining('New connection codes use https://parsa-devbox.tail1234.ts.net'),
    });
    expect(configManager.getConfig().remoteDaemon?.host.clients).toHaveLength(1);
    expectConnectionCodeAuthenticates(configManager, response.data?.connectionCode);
    expect(configManager.getConfig().remoteDaemon?.client.computers).toHaveLength(0);
  });

  it('refuses to hand out a code when the 443 forward cannot be confirmed', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.host.config.enabled = true;
    initialConfig.host.access = tailscaleAccess('https://parsa-devbox.taila5e94c.ts.net', '100.115.232.35');
    vi.mocked(readConfiguredTailscaleServeAccess).mockResolvedValue({
      ok: false,
      issue: {
        summary: 'Tailscale Serve couldn\'t forward port 443 to this Pane on tailnet bloomapi.org.github, so other devices can\'t connect. Tailscale said: serve config denied.',
        fix: 'let Pane change Serve settings by running "sudo tailscale set --operator=$USER" once, then try again.',
        command: 'sudo tailscale set --operator=$USER',
      },
    });
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    await expect(ipcMain.handlers.get('remote-daemon:create-host-connection-code')?.({}, {})).resolves.toEqual({
      success: false,
      error: 'Tailscale Serve couldn\'t forward port 443 to this Pane on tailnet bloomapi.org.github, so other devices can\'t connect. Tailscale said: serve config denied. To fix it: let Pane change Serve settings by running "sudo tailscale set --operator=$USER" once, then try again.',
    });
    expect(configManager.getConfig().remoteDaemon?.host.clients).toHaveLength(0);
    expect(configManager.getConfig().remoteDaemon?.host.access?.baseUrl).toBe('https://parsa-devbox.taila5e94c.ts.net');
    expect(remoteHostRuntimeStateStore.getState().tailnetNotice).toEqual({
      tone: 'warning',
      title: expect.stringContaining('Tailscale said: serve config denied.'),
      message: expect.stringMatching(/^To fix it: let Pane change Serve settings/),
      command: 'sudo tailscale set --operator=$USER',
    });
  });

  it('keeps manually configured host access without reading Tailscale', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.host.config.enabled = true;
    initialConfig.host.access = {
      baseUrl: 'https://pane.example.com',
      tunnel: { kind: 'manual', selected: true },
      updatedAt: '2026-05-18T20:00:00.000Z',
    };
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const response = await ipcMain.handlers.get('remote-daemon:create-host-connection-code')?.({}, {}) as {
      success?: boolean;
      data?: { connectionCode?: string };
    };
    expect(response.success).toBe(true);
    expect(readConfiguredTailscaleServeAccess).not.toHaveBeenCalled();
    expect(decodePaneRemoteConnection(response.data?.connectionCode ?? '').baseUrl).toBe('https://pane.example.com');
  });

  it('discovers existing Tailscale Serve access when cached host access is missing', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.host.config.enabled = true;
    initialConfig.host.config.listenPort = 42138;
    vi.mocked(readConfiguredTailscaleServeAccess).mockResolvedValue({
      ok: true, access: tailscaleAccess('https://wsl.tailnet.ts.net', '100.75.154.34', 42138), tailnet: 'tailnet.ts.net', reapplied: false,
    });
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const createCode = ipcMain.handlers.get('remote-daemon:create-host-connection-code');
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const response = await createCode?.({}, {}) as {
      success?: boolean;
      data?: { connectionCode?: string };
    };

    expect(response.success).toBe(true);
    expect(readConfiguredTailscaleServeAccess).toHaveBeenCalledWith(42138, { reapply: false });
    const payload = decodePaneRemoteConnection(response.data?.connectionCode ?? '');
    expect(payload.baseUrl).toBe('https://wsl.tailnet.ts.net');
    expect(configManager.getConfig().remoteDaemon?.host.access?.baseUrl).toBe('https://wsl.tailnet.ts.net');
  });

  it('creates a fresh host connection code after forgetting the previous code', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.host.config.enabled = true;
    initialConfig.host.config.listenPort = 42138;
    vi.mocked(readConfiguredTailscaleServeAccess).mockResolvedValue({
      ok: true, access: tailscaleAccess('https://wsl.tailnet.ts.net', '100.75.154.34', 42138), tailnet: 'tailnet.ts.net', reapplied: false,
    });
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const createCode = ipcMain.handlers.get('remote-daemon:create-host-connection-code');
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const firstResponse = await createCode?.({}, { label: 'Office Mac mini' }) as {
      success?: boolean;
      data?: { connectionCode?: string };
    };

    expect(firstResponse.success).toBe(true);
    expect(configManager.getConfig().remoteDaemon?.host.clients).toHaveLength(1);
    expectConnectionCodeAuthenticates(configManager, firstResponse.data?.connectionCode);

    const clearCode = ipcMain.handlers.get('remote-daemon:clear-host-access');
    await expect(clearCode?.({})).resolves.toMatchObject({
      success: true,
      data: {
        clients: [],
      },
    });
    expectConnectionCodeForbidden(configManager, firstResponse.data?.connectionCode);

    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const secondResponse = await createCode?.({}, { label: 'Office Mac mini' }) as {
      success?: boolean;
      data?: { connectionCode?: string };
    };

    expect(secondResponse.success).toBe(true);
    expect(secondResponse.data?.connectionCode).toContain('pane-remote://');
    expect(secondResponse.data?.connectionCode).not.toBe(firstResponse.data?.connectionCode);
    expect(decodePaneRemoteConnection(secondResponse.data?.connectionCode ?? '').token)
      .not.toBe(decodePaneRemoteConnection(firstResponse.data?.connectionCode ?? '').token);
    expect(configManager.getConfig().remoteDaemon?.host.clients).toHaveLength(1);
    expectConnectionCodeForbidden(configManager, firstResponse.data?.connectionCode);
    expectConnectionCodeAuthenticates(configManager, secondResponse.data?.connectionCode);
  });

  it('fails host connection code creation when the generated client is not persisted', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.host.config.enabled = true;
    initialConfig.host.access = tailscaleAccess('https://office-mac.tailnet.ts.net', '100.127.116.52');
    vi.mocked(readConfiguredTailscaleServeAccess).mockResolvedValue({
      ok: true, access: initialConfig.host.access, tailnet: 'tailnet.ts.net', reapplied: false,
    });
    const ipcMain = createIpcMainStub();
    const configManager = createClientDroppingConfigManagerStub(initialConfig);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const createCode = ipcMain.handlers.get('remote-daemon:create-host-connection-code');
    await expect(createCode?.({}, { label: 'Office Mac mini' })).resolves.toEqual({
      success: false,
      error: 'Created remote connection code was not saved. Try again before sharing this code.',
    });
    expect(configManager.getConfig().remoteDaemon?.host.clients).toHaveLength(0);
  });

  it('normalizes stale remote mode back to local when no active profile remains', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.client = {
      profiles: [],
      activeProfileId: null,
      mode: 'remote',
    };

    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    await expect(ipcMain.handlers.get('remote-daemon:get-config')?.({})).resolves.toEqual({
      success: true,
      data: createDefaultRemoteDaemonConfig(),
    });
  });

  it('rejects connection profiles with empty auth or endpoint fields', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const upsertProfile = ipcMain.handlers.get('remote-daemon:upsert-connection-profile');

    await expect(upsertProfile?.({}, {
      id: 'profile-1',
      label: 'Broken profile',
      baseUrl: '   ',
      token: '',
      transport: 'http+sse',
    })).resolves.toEqual({
      success: false,
      error: 'This connection is not valid: it needs a name, a base URL, and a token or a Tailscale machine. Nothing was saved. Next: Fill in the connection name, base URL and token, then save it again.',
    });
  });

  it('keeps a Remote Access change made while a switch connects, when the switch commits (F-7)', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    registerTestRemoteDaemonHandlers(ipcMain, { configManager });
    const upsertProfile = ipcMain.handlers.get('remote-daemon:upsert-connection-profile');
    const updateClientState = ipcMain.handlers.get('remote-daemon:update-client-state');
    const updateHostConfig = ipcMain.handlers.get('remote-daemon:update-host-config');
    let connected: (() => void) | undefined;
    vi.spyOn(remotePaneClientController, 'activateProfile').mockImplementation(() => new Promise((resolve) => {
      connected = () => resolve({ mode: 'remote', status: 'connected', activeProfileId: 'profile-1', activeProfileLabel: 'Mac mini', activeBaseUrl: 'http://127.0.0.1:42137', lastError: null });
    }));
    vi.spyOn(remotePaneClientController, 'commitActivation').mockImplementation(() => undefined);
    await upsertProfile?.({}, { id: 'profile-1', label: 'Mac mini', baseUrl: 'http://127.0.0.1:42137', token: 'secret-token', transport: 'http+sse' });

    const switching = updateClientState?.({}, { activeProfileId: 'profile-1', mode: 'remote' });
    await vi.waitFor(() => expect(connected).toBeDefined());
    // Settings saves another computer and a host setting while the switch is still connecting.
    await upsertProfile?.({}, { id: 'profile-2', label: 'MacBook', baseUrl: 'http://127.0.0.1:42138', token: 'other-token', transport: 'http+sse' });
    await updateHostConfig?.({}, { enabled: true, listenHost: '127.0.0.1', listenPort: 42199 });
    connected?.();
    await expect(switching).resolves.toMatchObject({ success: true });

    const saved = configManager.getConfig().remoteDaemon;
    expect(saved?.client).toMatchObject({ activeProfileId: 'profile-1', mode: 'remote' });
    expect(saved?.client.computers.map(computer => computer.id)).toEqual(['profile-1', 'profile-2']);
    expect(saved?.host.config).toMatchObject({ enabled: true, listenPort: 42199 });
  });

  it('keeps a Remote Access save still being written when the dial is ready: the switch writes inside the queue (#1781 review F-3)', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createQueuedConfigManagerStub();
    registerTestRemoteDaemonHandlers(ipcMain, { configManager });
    const upsertProfile = ipcMain.handlers.get('remote-daemon:upsert-connection-profile');
    const updateClientState = ipcMain.handlers.get('remote-daemon:update-client-state');
    const updateHostConfig = ipcMain.handlers.get('remote-daemon:update-host-config');
    let connected: (() => void) | undefined;
    vi.spyOn(remotePaneClientController, 'activateProfile').mockImplementation(() => new Promise((resolve) => {
      connected = () => resolve({ mode: 'remote', status: 'connected', activeProfileId: 'profile-1', activeProfileLabel: 'Mac mini', activeBaseUrl: 'http://127.0.0.1:42137', lastError: null });
    }));
    vi.spyOn(remotePaneClientController, 'commitActivation').mockImplementation(() => undefined);
    await upsertProfile?.({}, { id: 'profile-1', label: 'Mac mini', baseUrl: 'http://127.0.0.1:42137', token: 'secret-token', transport: 'http+sse' });

    const switching = updateClientState?.({}, { activeProfileId: 'profile-1', mode: 'remote' });
    await vi.waitFor(() => expect(connected).toBeDefined());
    // A host setting is saved and still being written when the dial is ready.
    const release = configManager.holdWrites();
    const saving = updateHostConfig?.({}, { enabled: true, listenHost: '127.0.0.1', listenPort: 42199 });
    connected?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    release();
    await expect(saving).resolves.toMatchObject({ success: true });
    await expect(switching).resolves.toMatchObject({ success: true });

    const saved = configManager.getConfig().remoteDaemon;
    expect(saved?.client).toMatchObject({ activeProfileId: 'profile-1', mode: 'remote' });
    expect(saved?.host.config).toMatchObject({ enabled: true, listenPort: 42199 });
  });

  it('a switch cancelled after its dial was ready, before it commits, keeps the machine the window shows and commits nothing (QA 1781 F-3)', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    registerTestRemoteDaemonHandlers(ipcMain, { configManager });
    const upsertProfile = ipcMain.handlers.get('remote-daemon:upsert-connection-profile');
    const updateClientState = ipcMain.handlers.get('remote-daemon:update-client-state');
    vi.spyOn(remotePaneClientController, 'activateProfile').mockResolvedValue({ mode: 'remote', status: 'restoring', activeProfileId: 'profile-1', activeProfileLabel: 'Mac mini', activeBaseUrl: 'http://127.0.0.1:42137', lastError: null });
    const commit = vi.spyOn(remotePaneClientController, 'commitActivation').mockImplementation(() => undefined);
    // An arrow came while the config was being written.
    let writes = 0;
    vi.spyOn(remotePaneClientController, 'takeCancelBeforeCommit').mockImplementation(() => { writes += 1; return writes === 2; });
    await upsertProfile?.({}, { id: 'profile-1', label: 'Mac mini', baseUrl: 'http://127.0.0.1:42137', token: 'secret-token', transport: 'http+sse' });

    await expect(updateClientState?.({}, { activeProfileId: 'profile-1', mode: 'remote' })).resolves.toMatchObject({ success: false, error: expect.stringContaining('cancelled') });
    expect(configManager.getConfig().remoteDaemon?.client).toMatchObject({ mode: 'local', activeProfileId: null });
    expect(commit).not.toHaveBeenCalled();
  });

  it('keeps a newer local choice when a cancelled switch rolls back its queued write', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createQueuedConfigManagerStub();
    registerTestRemoteDaemonHandlers(ipcMain, { configManager });
    const select = ipcMain.handlers.get('remote-daemon:update-client-state')!;
    for (const id of ['studio', 'build']) {
      await ipcMain.handlers.get('remote-daemon:upsert-connection-profile')?.({}, {
        id, label: id, baseUrl: 'http://127.0.0.1:42137', token: id, transport: 'http+sse',
      });
    }
    vi.spyOn(remotePaneClientController, 'activateProfile').mockImplementation(async profile => ({
      mode: 'remote', status: 'restoring', activeProfileId: profile.id, activeProfileLabel: profile.label, activeBaseUrl: profile.baseUrl, lastError: null,
    }));
    await expect(select({}, { mode: 'remote', activeProfileId: 'studio' })).resolves.toMatchObject({ success: true });
    const release = configManager.holdWrites();
    const writes = vi.spyOn(configManager, 'updateConfigWith');
    const switching = select({}, { mode: 'remote', activeProfileId: 'build' });
    await vi.waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
    vi.spyOn(remotePaneClientController, 'takeCancelBeforeCommit').mockReturnValueOnce(true);
    const local = select({}, { mode: 'local', activeProfileId: null });
    await vi.waitFor(() => expect(writes).toHaveBeenCalledTimes(2));
    release();
    await expect(local).resolves.toMatchObject({ success: true });
    await expect(switching).resolves.toMatchObject({ success: false, code: 'ERR_REMOTE_SWITCH_CANCELLED' });
    expect(configManager.getConfig().remoteDaemon?.client).toMatchObject({ mode: 'local', activeProfileId: null });
  });

  it('cancels a running checklist through IPC without committing a host switch', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    registerTestRemoteDaemonHandlers(ipcMain, { configManager });
    await ipcMain.handlers.get('remote-daemon:upsert-connection-profile')?.({}, {
      id: 'build', label: 'Build', baseUrl: 'http://127.0.0.1:1', token: 'test-token', transport: 'http+sse',
    });
    const switching = ipcMain.handlers.get('remote-daemon:update-client-state')?.({}, { activeProfileId: 'build', mode: 'remote' });
    const check = remotePaneClientController.getConnectionState().check!;
    expect(check).toMatchObject({ outcome: 'running', profileId: 'build' });
    await expect(ipcMain.handlers.get('remote-daemon:dismiss-check')?.({}, check.id)).resolves.toMatchObject({ success: true });
    await expect(switching).resolves.toMatchObject({ success: false, code: 'ERR_REMOTE_SWITCH_CANCELLED' });
    expect(remotePaneClientController.getConnectionState().check).toBeNull();
    expect(configManager.getConfig().remoteDaemon?.client).toMatchObject({ mode: 'local', activeProfileId: null });
  });

  it('a cancel says whether it stopped the switch, came after it committed, or found nothing (review 1781 R4-SF-1)', async () => {
    const ipcMain = createIpcMainStub();
    registerTestRemoteDaemonHandlers(ipcMain, { configManager: createConfigManagerStub() });
    const cancel = ipcMain.handlers.get('remote-daemon:cancel-switch');
    vi.spyOn(remotePaneClientController, 'cancelSwitch').mockReturnValueOnce('committed').mockReturnValueOnce('nothing').mockReturnValueOnce('cancelled');
    await expect(cancel?.({}, 'build-box')).resolves.toEqual({ success: true, data: { cancelled: false, outcome: 'committed' } });
    await expect(cancel?.({}, 'build-box')).resolves.toEqual({ success: true, data: { cancelled: false, outcome: 'nothing' } });
    await expect(cancel?.({}, 'build-box')).resolves.toEqual({ success: true, data: { cancelled: true, outcome: 'cancelled' } });
  });

  it('a switch whose config write fails is abandoned, its staged connection closed, and nothing committed (review 1781 round 4)', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    registerTestRemoteDaemonHandlers(ipcMain, { configManager });
    const upsertProfile = ipcMain.handlers.get('remote-daemon:upsert-connection-profile');
    const updateClientState = ipcMain.handlers.get('remote-daemon:update-client-state');
    await upsertProfile?.({}, { id: 'profile-1', label: 'Mac mini', baseUrl: 'http://127.0.0.1:42137', token: 'secret-token', transport: 'http+sse' });
    vi.spyOn(remotePaneClientController, 'activateProfile').mockResolvedValue({ mode: 'remote', status: 'restoring', activeProfileId: 'profile-1', activeProfileLabel: 'Mac mini', activeBaseUrl: 'http://127.0.0.1:42137', lastError: null });
    const commit = vi.spyOn(remotePaneClientController, 'commitActivation').mockImplementation(() => undefined);
    const abandon = vi.spyOn(remotePaneClientController, 'abandonActivation').mockImplementation(() => undefined);
    vi.spyOn(configManager, 'updateConfigWith').mockRejectedValueOnce(new Error('disk full'));

    await expect(updateClientState?.({}, { activeProfileId: 'profile-1', mode: 'remote' })).resolves.toMatchObject({ success: false });
    expect(abandon).toHaveBeenCalledWith('profile-1');
    expect(commit).not.toHaveBeenCalled();
  });

  it('keeps the saved client mode local when remote activation fails', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const upsertProfile = ipcMain.handlers.get('remote-daemon:upsert-connection-profile');
    const updateClientState = ipcMain.handlers.get('remote-daemon:update-client-state');
    const getConfig = ipcMain.handlers.get('remote-daemon:get-config');

    vi.spyOn(remotePaneClientController, 'activateProfile').mockRejectedValue(new Error('Remote daemon not ready yet'));

    await upsertProfile?.({}, {
      id: 'profile-1',
      label: 'Mac mini',
      baseUrl: 'http://127.0.0.1:42137',
      token: 'secret-token',
      transport: 'http+sse',
    });

    await expect(updateClientState?.({}, {
      activeProfileId: 'profile-1',
      mode: 'remote',
    })).resolves.toEqual({
      success: false,
      error: 'Remote daemon not ready yet',
    });

    await expect(getConfig?.({})).resolves.toEqual({
      success: true,
      data: {
        host: {
          config: createDefaultRemoteDaemonConfig().host.config,
          clients: [],
          mobilePush: { registrations: [], attentionSequence: 0, panelStates: {} },
        },
        client: {
          computers: [{
            id: 'profile-1',
            label: 'Mac mini',
            routes: [{ id: 'public:http://127.0.0.1:42137', kind: 'public', source: 'manual', baseUrl: 'http://127.0.0.1:42137', token: 'secret-token' }],
          }],
          profiles: [],
          activeProfileId: null,
          mode: 'local',
        },
      },
    });
  });

  it('rejects enabling direct HTTP on a non-loopback listen host', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const updateHostConfig = ipcMain.handlers.get('remote-daemon:update-host-config');

    await expect(updateHostConfig?.({}, {
      enabled: true,
      listenHost: '0.0.0.0',
      listenPort: 42137,
    })).resolves.toEqual({
      success: false,
      error: 'Remote daemon direct HTTP only supports loopback listen hosts; keep listenHost on 127.0.0.1, ::1, or localhost and expose it through an SSH tunnel, Tailscale/VPN, or a reverse proxy.',
    });
  });

  it('persists disabled host config when stopping the remote host', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.host.config = {
      ...initialConfig.host.config,
      enabled: true,
      listenPort: 42138,
    };
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    const updateHostConfig = ipcMain.handlers.get('remote-daemon:update-host-config');

    await expect(updateHostConfig?.({}, {
      enabled: false,
    })).resolves.toEqual({
      success: true,
      data: {
        ...initialConfig.host.config,
        enabled: false,
      },
    });
    expect(configManager.getConfig().remoteDaemon?.host.config).toMatchObject({
      enabled: false,
      listenPort: 42138,
    });
  });

  it('clears glasses with the phone or computer that paired them, and keeps the owner\'s and those with no maker saved', async () => {
    const config = createDefaultRemoteDaemonConfig();
    const createdAt = '2026-11-14T00:00:00.000Z';
    const glasses = { createdAt, tokenHash: 'h', kind: 'glasses' as const };
    config.host.clients = [
      { id: 'phone', label: 'Phone', createdAt, tokenHash: 'h1' },
      { ...glasses, id: 'by-phone', label: 'G1', phoneId: 'p1', mintedBy: 'phone' },
      { ...glasses, id: 'before', label: 'G2', phoneId: 'p2' },
      { ...glasses, id: 'by-owner', label: 'G3', phoneId: 'p3', mintedBy: 'owner' },
    ];
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(config);
    const update = vi.spyOn(configManager, 'updateConfigWith');
    registerTestRemoteDaemonHandlers(ipcMain, { configManager });
    await expect(ipcMain.handlers.get('remote-daemon:clear-host-access')?.({})).resolves.toMatchObject({ success: true, data: { clients: [{ id: 'before' }, { id: 'by-owner' }] } });
    expect(update.mock.lastCall?.[0]({ remoteDaemon: config })).toMatchObject({ workspaces: { glassesRevokedPhoneIds: ['p1'] } });
  });

  it('clears cached remote host access and revokes existing host clients, but not glasses, without disabling the host', async () => {
    const initialConfig = createDefaultRemoteDaemonConfig();
    initialConfig.host.config = {
      ...initialConfig.host.config,
      enabled: true,
      listenPort: 42138,
    };
    initialConfig.host.clients = [
      {
        id: 'client-1',
        label: 'Old phone',
        tokenHash: 'old-token-hash',
        createdAt: '2026-05-20T18:00:00.000Z',
      },
      {
        id: 'glasses-1',
        label: 'Even G2',
        tokenHash: 'glasses-token-hash',
        createdAt: '2026-05-20T18:00:00.000Z',
        kind: 'glasses',
        phoneId: 'pane-native-phone-a',
      },
    ];
    initialConfig.host.access = {
      baseUrl: 'https://stale.tailnet.ts.net',
      tunnel: {
        kind: 'tailscale',
        selected: true,
        command: 'tailscale serve --bg http://127.0.0.1:42138',
        tailscaleIp: '100.75.154.34',
      },
      updatedAt: '2026-05-20T18:07:28.787Z',
    };
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(initialConfig);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    await expect(ipcMain.handlers.get('remote-daemon:clear-host-access')?.({})).resolves.toEqual({
      success: true,
      data: {
        config: initialConfig.host.config,
        clients: [expect.objectContaining({ id: 'glasses-1', kind: 'glasses' })],
        mobilePush: { registrations: [], attentionSequence: 0, panelStates: {} },
      },
    });
    expect(configManager.getConfig().remoteDaemon?.host.access).toBeUndefined();
    expect(configManager.getConfig().remoteDaemon?.host.clients?.map((client) => client.id)).toEqual(['glasses-1']);
    expect(configManager.getConfig().remoteDaemon?.host.config).toMatchObject({
      enabled: true,
      listenPort: 42138,
    });
    expect(disconnectActiveRemoteHostClients).toHaveBeenCalledWith();
  });

  it('disconnects live remote host clients through IPC', async () => {
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub();
    vi.mocked(disconnectActiveRemoteHostClients).mockReturnValue(2);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    await expect(ipcMain.handlers.get('remote-daemon:disconnect-host-clients')?.({}, ['client-1'])).resolves.toEqual({
      success: true,
      data: { disconnectedCount: 2 },
    });
    expect(disconnectActiveRemoteHostClients).toHaveBeenCalledWith(['client-1']);
  });

  it('drops a live remote host client when access is revoked', async () => {
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{
      id: 'client-1',
      label: 'Mac mini',
      createdAt: '2026-05-18T00:00:00.000Z',
      tokenHash: 'hashed-token',
    }];
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(config);

    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    await expect(ipcMain.handlers.get('remote-daemon:delete-client-record')?.({}, 'client-1')).resolves.toEqual({
      success: true,
      data: [],
    });
    expect(disconnectActiveRemoteHostClients).toHaveBeenCalledWith(['client-1']);
  });

  it('removes a phone here together with the computer links it minted and the phones those computers vouched for', async () => {
    const config = createDefaultRemoteDaemonConfig();
    const createdAt = '2026-11-14T00:00:00.000Z';
    config.host.clients = [
      { id: 'phone-ana', label: 'Ana’s iPhone', createdAt, tokenHash: 'h1' },
      { id: 'link-rogue', label: 'Rogue', createdAt, tokenHash: 'h2', kind: 'computer', computerId: 'roguerogueroguer', mintedBy: 'phone-ana' },
      { id: 'phone-granted', label: 'Rogue phone', createdAt, tokenHash: 'h3', grantedBy: 'roguerogueroguer' },
      { id: 'phone-ben', label: 'Ben’s Pixel', createdAt, tokenHash: 'h4' },
    ];
    const ipcMain = createIpcMainStub();
    registerTestRemoteDaemonHandlers(ipcMain, { configManager: createConfigManagerStub(config) });

    await expect(ipcMain.handlers.get('remote-daemon:delete-client-record')?.({}, 'phone-ana')).resolves.toMatchObject({
      success: true,
      data: [{ id: 'phone-ben' }],
    });
    expect(vi.mocked(disconnectActiveRemoteHostClients).mock.lastCall?.[0]?.toSorted()).toEqual(['link-rogue', 'phone-ana', 'phone-granted']);
  });

  it.each<[string, PaneCommandValue]>([
    ['remote-daemon:create-connection-pair', { label: 'New', baseUrl: 'https://new.example' }],
    ['remote-daemon:create-host-connection-code', {}],
    ['remote-daemon:update-host-config', { enabled: true }],
    ['remote-daemon:upsert-client-record', { id: 'new', label: 'New', createdAt: '2026-11-14T00:00:00.000Z', tokenHash: 'h9' }],
    ['remote-daemon:upsert-connection-profile', { id: 'new', label: 'New', baseUrl: 'https://new.example', token: 'new-token', transport: 'http+sse' }],
    ['remote-daemon:delete-client-record', 'phone-ben'],
    ['remote-daemon:setup-host', { label: 'Host', listenPort: 42137 }],
  ])('keeps a device removed when it was being removed as %s started', async (channel, request) => {
    const config = createDefaultRemoteDaemonConfig();
    const createdAt = '2026-11-14T00:00:00.000Z';
    config.host.clients = [
      { id: 'phone-ana', label: 'Ana’s iPhone', createdAt, tokenHash: 'h1' },
      { id: 'phone-ben', label: 'Ben’s Pixel', createdAt, tokenHash: 'h4' },
    ];
    vi.mocked(readConfiguredTailscaleServeAccess).mockResolvedValue({
      ok: true, access: tailscaleAccess('https://host.tail1234.ts.net', '100.65.125.102'), tailnet: 'example.com', reapplied: true,
    });
    vi.mocked(setupRemoteHost).mockImplementation(async (options) => {
      await options.writeConfig?.({ remoteDaemon: { ...config, host: { ...config.host, clients: [...config.host.clients, { id: 'new', label: 'New', createdAt, tokenHash: 'h9' }] } } });
      return createSetupResult();
    });
    const ipcMain = createIpcMainStub();
    const configManager = createQueuedConfigManagerStub();
    await configManager.updateConfig({ remoteDaemon: config });
    registerTestRemoteDaemonHandlers(ipcMain, { configManager });
    const release = configManager.holdWrites();
    const removing = ipcMain.handlers.get('remote-daemon:delete-client-record')?.({}, 'phone-ana');
    const other = ipcMain.handlers.get(channel)?.({}, request);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    release();
    await expect(removing).resolves.toMatchObject({ success: true });
    await expect(other).resolves.toMatchObject({ success: true });
    const ids = configManager.getConfig().remoteDaemon?.host.clients.map((client) => client.id) ?? [];
    expect(ids).not.toContain('phone-ana');
    expect(ids.includes('phone-ben')).toBe(channel !== 'remote-daemon:delete-client-record');
    if (channel === 'remote-daemon:setup-host') expect(ids).toEqual(['phone-ben', 'new']);
  });

  it.each([['phone-ana', [['Studio', false, '']]], ['link-studio', []]])('keeps a computer turned off with This is my computer listed until its own record is removed: %s', async (clientId, left) => {
    const config = createDefaultRemoteDaemonConfig();
    const createdAt = '2026-11-14T00:00:00.000Z';
    config.host.clients = [
      { id: 'phone-ana', label: 'Ana’s iPhone', createdAt, tokenHash: 'h1' },
      { id: 'link-studio', label: 'Studio', createdAt, tokenHash: 'h2', kind: 'computer', computerId: 'studiostudiostud', mintedBy: 'phone-ana' },
    ];
    config.client.computers = [{
      id: 'studio', label: 'Studio', mineOverride: false,
      routes: [{ id: 'relay:https://studiostudiostud.runpane.net', kind: 'relay', source: 'link', baseUrl: 'https://studiostudiostud.runpane.net', token: 'link-token', relay: { computerId: 'studiostudiostud', fingerprint: 'fp' } }],
    }];
    const ipcMain = createIpcMainStub();
    const configManager = createConfigManagerStub(config);
    registerTestRemoteDaemonHandlers(ipcMain, { configManager });

    await expect(ipcMain.handlers.get('remote-daemon:delete-client-record')?.({}, clientId)).resolves.toMatchObject({ success: true });
    expect(configManager.getConfig().remoteDaemon?.client.computers?.map((computer) => [computer.label, computer.mineOverride, computer.routes[0].token])).toEqual(left);
  });
});
