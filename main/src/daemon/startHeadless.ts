import { app } from 'electron';
import { createPaneDaemonHost, type PaneDaemonHost } from './bootstrap';
import {
  applyAppDirectoryOverrideFromArgs,
  getAppDirectory,
  migrateDataDirectory,
} from '../utils/appDirectory';
import { setupConsoleWrapper } from '../utils/consoleWrapper';
import { usageManager } from '../services/usage/usageManager';
import { MachineConnections } from '../services/machineConnections';
import { readTailscaleStatus, resolveTailnetMachineUrl } from '../services/tailnetMachines';
import { prepareSavedRoute } from './client/remotePaneClient';
import { ensureSshRoute } from './sshRoute';

let startup: ReturnType<typeof startHeadlessHost> | undefined;
let shutdownInProgress = false;
let startupRegistered = false;

export async function startHeadlessHost(
  createHost: () => Promise<PaneDaemonHost>,
  usage: Pick<typeof usageManager, 'start' | 'stop'>,
) {
  const host = await createHost();
  const { configManager } = host.services;
  const machines = new MachineConnections({
    configManager,
    invokeLocal: (channel, args) => host.commandRegistry.invoke(channel, args),
    routes: {
      prepare: route => prepareSavedRoute(route, configManager, machine => resolveTailnetMachineUrl(machine, readTailscaleStatus), ensureSshRoute),
    },
  });
  const stop = async () => {
    usage.stop();
    await machines.stop().catch(() => console.warn('[Pane daemon] Could not close all remote connections.'));
    await host.shutdown();
  };
  try {
    machines.followSessionMembers(host.services);
    machines.start();
    await usage.start();
    return { paneDaemonServer: host.paneDaemonServer, shutdown: stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function shutdown(exitCode: number): Promise<void> {
  if (shutdownInProgress) {
    return;
  }

  shutdownInProgress = true;
  try {
    // A failed start already stopped the services it opened.
    const host = await startup?.catch(() => undefined);
    await host?.shutdown();
  } finally {
    process.exit(exitCode);
  }
}

export function startHeadlessPaneProcess(): void {
  if (startupRegistered) {
    return;
  }

  startupRegistered = true;

  const overrideDir = applyAppDirectoryOverrideFromArgs();
  if (overrideDir) {
    console.log(`[Pane daemon] Using custom Pane directory: ${overrideDir}`);
  }

  migrateDataDirectory();
  setupConsoleWrapper();

  if (process.platform === 'darwin') {
    app.dock?.hide();
  }
  // The only windows here are the hidden ones holding agents' browser tabs: the host keeps running
  // when the last of them closes, as it does before the first opens.
  app.on('window-all-closed', () => {});

  app.whenReady().then(async () => {
    startup = startHeadlessHost(() => createPaneDaemonHost({
      app,
      getMainWindow: () => null,
      getPtyHostRuntime: () => null,
      mode: 'headless',
      restoreSpotlights: false,
    }), usageManager);
    const daemonHost = await startup;
    if (shutdownInProgress) return;

    const endpoint = daemonHost.paneDaemonServer?.getEndpoint();
    if (endpoint) {
      console.log(`[Pane daemon] Headless host ready on ${endpoint.transport}:${endpoint.path}`);
    } else {
      console.log(`[Pane daemon] Headless host ready in ${getAppDirectory()} (local daemon endpoint unavailable)`);
    }
  }).catch(async (error) => {
    console.error('[Pane daemon] Failed to start headless host:', error);
    await shutdown(1);
  });

  app.on('before-quit', event => {
    event.preventDefault();
    void shutdown(0);
  });
  process.on('SIGINT', () => {
    void shutdown(0);
  });

  process.on('SIGTERM', () => {
    void shutdown(0);
  });
}
