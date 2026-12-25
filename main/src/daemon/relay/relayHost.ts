import { computerName } from '../../utils/computerName';
import { getPaneEventSink } from '../../core/runtime';
import { systemSecretBackend } from '../../services/paneSecrets';
import { KeychainItemMissing } from '../../services/keychain';
import { readTailscaleStatus, tailnetRelayKey } from '../../services/tailnetMachines';
import type { ConfigManager } from '../../services/configManager';
import type { PaneCommandRegistry } from '../commandRegistry';
import { servePreviews, type PreviewFiles, type PreviewProxy } from '../previewProxy';
import type { PairingRoute } from '../httpApiServer';
import { registerRelayCommands } from './relayCommands';
import { RelayPreviews } from './relayPreviews';
import { RelayService, type RelaySecretStore } from './relayService';
import { createComputerCaller, createComputerPoster, createRenewalPoster, RelayLinks } from './relayLinks';
import { ComputerLinking, createPairingRoute } from './computerLinking';
import { buildRoutesReport } from '../computerCommands';
import { disconnectActiveRemoteHostClients } from '../remoteTransportController';
import { remoteHostRuntimeStateStore } from '../remoteHostRuntimeState';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import path from 'path';
import { confirmedSharers } from './confirmedSharers';
import { setRelayPushChannel } from '../mobilePushSender';
import { setLinkTokenRenewer } from '../client/remotePaneClient';
import { isDevelopmentBuild } from '../../utils/appDirectory';

export interface RelayHost {
  service: RelayService;
  links: RelayLinks;
  linking: ComputerLinking;
  previews: RelayPreviews;
  pairing: PairingRoute;
  suspend(): void;
  resume(): void;
  stop(): Promise<void>;
}

/** A secret that was never stored reads as null; any other failure (a locked keychain) is thrown, so the key is never replaced by mistake. */
function relaySecrets(dataDir: string): RelaySecretStore {
  const backend = systemSecretBackend(dataDir);
  return {
    async read(key) {
      try {
        return await backend.read(key);
      } catch (error) {
        if (error instanceof KeychainItemMissing || (error instanceof Error && error.message.startsWith('No value is stored'))) return null;
        throw error;
      }
    },
    write: (key, value) => backend.write(key, value),
  };
}


/** Phone access through the relay: the service, previews under the computer's names, and its commands. */
export async function createRelayHost(deps: {
  commandRegistry: PaneCommandRegistry;
  configManager: ConfigManager;
  dataDir: string;
  isForwardedPort(port: number): boolean;
  files: PreviewFiles;
  log(line: string): void;
}): Promise<RelayHost> {
  const { configManager } = deps;
  const remote = () => configManager.getConfig().remoteDaemon;
  let service: RelayService | null = null;
  const previews = new RelayPreviews({
    id: () => service?.getStatus().id ?? null,
    domain: () => service?.getStatus().domain ?? null,
    isForwardedPort: deps.isForwardedPort,
    clientActive: (clientId) => remote()?.host.clients.some((client) => client.id === clientId) ?? false,
  });
  let proxy: PreviewProxy | null = null;
  const dial = process.env.PANE_RELAY_DIAL ? /^(.+):(\d+)$/u.exec(process.env.PANE_RELAY_DIAL) : null;
  const dialOptions = {
    dial: dial ? { host: dial[1], port: Number(dial[2]) } : undefined,
    extraCa: process.env.PANE_RELAY_EXTRA_CA ? readFileSync(process.env.PANE_RELAY_EXTRA_CA, 'utf8') : undefined,
  };
  const call = createComputerCaller(dialOptions);
  // Relay ids only, never a token.
  const waitingFile = path.join(deps.dataDir, 'relay', 'unlink-waiting.json');
  const links = new RelayLinks({
    config: configManager,
    self: () => service?.computerInfo(),
    call,
    disconnect: (ids) => {
      disconnectActiveRemoteHostClients(ids);
      for (const id of ids) {
        previews.revokeClient(id);
        proxy?.disconnectClient(id);
      }
    },
    sharerConfirmed: (id) => confirmedSharers.confirm(id),
    tailnetRelayKey: (machine, secret) => tailnetRelayKey(machine, secret, readTailscaleStatus),
    connectedClientIds: () => new Set(remoteHostRuntimeStateStore.getState().connectedClients.map((client) => client.clientId).filter((id): id is string => id !== null)),
    sign: (to, challenge) => service?.signRenewal(to, challenge),
    renew: createRenewalPoster(dialOptions),
    waiting: {
      read: () => {
        try {
          return readFileSync(waitingFile, 'utf8');
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
          throw error;
        }
      },
      write: (text) => {
        mkdirSync(path.dirname(waitingFile), { recursive: true, mode: 0o700 });
        const next = `${waitingFile}.next`;
        writeFileSync(next, text, { mode: 0o600 });
        chmodSync(next, 0o600);
        renameSync(next, waitingFile);
      },
    },
    log: deps.log,
  });
  service = new RelayService({
    settings: () => remote()?.relay,
    onSettingsChanged: (listener) => {
      configManager.on('config-updated', listener);
      remoteHostRuntimeStateStore.on('state-changed', listener);
      return () => {
        configManager.off('config-updated', listener);
        remoteHostRuntimeStateStore.off('state-changed', listener);
      };
    },
    secrets: relaySecrets(deps.dataDir),
    dataDir: deps.dataDir,
    developmentBuild: isDevelopmentBuild(),
    // The port the listener bound, never the configured one: another app may hold that.
    pairingListener: () => {
      const listener = remoteHostRuntimeStateStore.getState();
      if (listener.status === 'live' && listener.listenPort !== null) return { port: listener.listenPort };
      if (listener.status === 'error') return { error: listener.lastError ?? 'it could not start' };
      return { error: remote()?.host.config.enabled ? 'it is still starting' : 'it is turned off' };
    },
    previewPort: () => proxy?.port ?? null,
    displayName: computerName,
    // Pairing the same phone or computer again replaces its earlier token here.
    addClient: (record, replaces) => links.addClient(record, replaces),
    log: deps.log,
  });
  const relay = service;
  const linking = new ComputerLinking({
    links,
    self: () => relay.computerInfo(),
    routesReport: buildRoutesReport,
    post: createComputerPoster(dialOptions),
    call,
    log: deps.log,
  });
  proxy = await servePreviews(previews.route, deps.files);
  registerRelayCommands(deps.commandRegistry, relay, previews, links, linking, configManager);
  relay.onStatus((status) => getPaneEventSink().send('relay:status-changed', status));
  // Linked computers keep read-only tokens only for devices still paired here. They hear of every
  // change, whichever way a device was removed, and both sides compare whenever one comes back.
  let shared = JSON.stringify(links.readDevices());
  const tellIfChanged = () => {
    const now = JSON.stringify(links.readDevices());
    if (now === shared) return;
    shared = now;
    void links.tellReadDevices();
  };
  configManager.on('config-updated', tellIfChanged);
  let ready = false;
  relay.onStatus((status) => {
    const back = status.phase === 'ready' && !ready;
    ready = status.phase === 'ready';
    if (back) {
      void Promise.all([links.tellReadDevices(), links.followReadDevices()]);
      // Back online: tell what was missed, and ask for this computer's own tokens where they were replaced.
      links.renewSoon();
      links.start();
    }
  });
  relay.start();
  setLinkTokenRenewer((computerId) => links.renewedToken(computerId));
  // A computer without the Pane app's push keys sends its phones' alerts through its relay.
  setRelayPushChannel({
    available: () => relay.isOnline(),
    id: () => relay.computerId(),
    send: (alert) => relay.sendAlert(alert),
    grant: (request) => relay.requestGrant(request),
  });
  return {
    service: relay,
    previews,
    links,
    linking,
    pairing: createPairingRoute({
      host: relay,
      links,
      routesReport: buildRoutesReport,
      onPaired: (event) => getPaneEventSink().send('relay:paired', event),
    }),
    suspend: () => {
      confirmedSharers.clear();
      relay.suspend();
    },
    resume: () => relay.resume(),
    stop: async () => {
      setRelayPushChannel(null);
      setLinkTokenRenewer(null);
      configManager.off('config-updated', tellIfChanged);
      links.stop();
      await relay.stop();
      await proxy?.close();
    },
  };
}
