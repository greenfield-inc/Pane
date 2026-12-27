import { computerName } from '../utils/computerName';
import type { PaneCommandRegistry, PaneCommandValue } from './commandRegistry';
import { isRemotePaneCommand, paneCommandCaller } from './commandRegistry';
import { PaneError } from '../../../shared/paneError';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { normalizeRemoteDaemonConfig, type RemoteDaemonClientRecord } from '../../../shared/types/remoteDaemon';
import { isWatchedComputer, linkToMark, usableRoutes, type ComputerOs, type ComputerRoutesReport, type RemoteComputer } from '../../../shared/types/remoteComputers';
import type { RelayComputer } from '../../../shared/types/relay';
import type { AppConfig } from '../types/config';
import { stopSshRoute } from './sshRoute';
import { isKeptSeparate } from '../services/computerSeparation';

/** Where this computer's routes come from: the relay while phone access is on, the Tailscale listener while it serves. */
export interface RoutesReportSources {
  relay(): RelayComputer | undefined;
  tailnet(): { dnsName: string; machineName: string; port: number } | null;
}

interface ComputerCommandsConfig {
  getConfig(): Pick<AppConfig, 'machineId' | 'remoteDaemon' | 'keepSeparate'>;
  updateConfigWith(update: (current: AppConfig) => Partial<AppConfig>): Promise<object>;
  /** Throws while config.json may hold computers Pane has never read. */
  assertConfigRead(): void;
}

const COMPUTER_COMMANDS = {
  list: 'computers:list',
  reorderRoutes: 'computers:reorder-routes',
  removeRoute: 'computers:remove-route',
  routesReport: 'computers:routes-report',
  setPublicUrl: 'computers:set-public-url',
  setMine: 'computers:set-mine',
  /** → `{separate}`: whether "Keep this computer separate" is on. */
  separate: 'computers:separate',
  /** `{separate}` → `{separate}`. Answers only this computer; an agent's tab can turn it on, never off. */
  setSeparate: 'computers:set-separate',
} as const;

let currentSources: { config: ComputerCommandsConfig; sources: RoutesReportSources } | null = null;

function thisOs(): ComputerOs | undefined {
  if (process.platform === 'darwin') return 'macOS';
  if (process.platform === 'win32') return 'Windows';
  if (process.platform === 'linux') return 'Linux';
  return undefined;
}

/** This computer's name as the relay gives it. */
function thisName(): string {
  return computerName() || 'This computer';
}

/** What this computer says about itself on every `ready` event and in a link's answer. Undefined before it has an install id. */
export function buildRoutesReport(): ComputerRoutesReport | undefined {
  if (!currentSources) return undefined;
  const { config, sources } = currentSources;
  const machineId = config.getConfig().machineId;
  if (!machineId) return undefined;
  const report: ComputerRoutesReport = { machineId, name: thisName() };
  const os = thisOs();
  if (os) report.os = os;
  const relay = sources.relay();
  if (relay) report.relay = { id: relay.id, address: relay.address, fingerprint: relay.fingerprint, local: relay.local };
  const tailnet = sources.tailnet();
  if (tailnet) {
    const dnsName = tailnet.dnsName.replace(/\.$/u, '');
    report.tailnet = { dnsName, machine: tailnet.machineName, domain: dnsName.split('.').slice(1).join('.'), port: tailnet.port };
  }
  const publicUrl = normalizeRemoteDaemonConfig(config.getConfig().remoteDaemon).host.publicUrl;
  if (publicUrl) report.publicUrl = publicUrl;
  // Only said when on, so clients show it and link nothing with this computer; the refusals here do not depend on them.
  if (isKeptSeparate(config.getConfig())) report.separate = true;
  return report;
}

function onThisComputerOnly(): void {
  if (isRemotePaneCommand()) {
    throw new PaneError('ERR_COMPUTERS_LOCAL_ONLY', 'Saved computers can be read and changed only on the computer itself, so nothing changed.', 'Open Pane on that computer: Settings › Remote Access.');
  }
}

function checkPublicUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new PaneError('ERR_PUBLIC_URL_INVALID', `"${value}" is not an address.`, 'Enter the full HTTPS address, such as https://pane.example.com.');
  }
  if (url.protocol !== 'https:') {
    throw new PaneError('ERR_PUBLIC_URL_NOT_HTTPS', `${url.origin} is not HTTPS, so it was not saved.`, 'Put your HTTPS reverse proxy in front of Pane and enter its https:// address.');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;
}

/** `computers:*`: the saved computers and this computer's own routes. */
export function registerComputerCommands(registry: PaneCommandRegistry, config: ComputerCommandsConfig, sources: RoutesReportSources): void {
  currentSources = { config, sources };
  const computers = () => normalizeRemoteDaemonConfig(config.getConfig().remoteDaemon).client.computers;
  const updateComputers = async (change: (list: RemoteComputer[], clients: readonly RemoteDaemonClientRecord[]) => RemoteComputer[]): Promise<void> => {
    await config.updateConfigWith((current) => {
      const remote = normalizeRemoteDaemonConfig(current.remoteDaemon);
      const next = change(remote.client.computers, remote.host.clients);
      const forgetsActive = remote.client.activeProfileId !== null && !next.some((computer) => computer.id === remote.client.activeProfileId);
      return {
        remoteDaemon: {
          ...remote,
          client: {
            ...remote.client,
            computers: next,
            activeProfileId: forgetsActive ? null : remote.client.activeProfileId,
            mode: forgetsActive ? 'local' : remote.client.mode,
          },
        },
      };
    });
  };
  const find = (computerId: string): RemoteComputer => {
    const computer = computers().find((candidate) => candidate.id === computerId);
    if (!computer) throw new PaneError('ERR_COMPUTER_UNKNOWN', `No saved computer has the id "${computerId}", so nothing changed.`, 'List your computers with runpane workspace list.');
    return computer;
  };

  registry.register(COMPUTER_COMMANDS.list, () => {
    onThisComputerOnly();
    // An empty list would let runpane take a saved computer's name for another computer's.
    config.assertConfigRead();
    // runpane calls computers on these, so a route that only keeps a turned-off computer listed is left out.
    return computers().map((computer) => ({ ...computer, routes: usableRoutes(computer) }));
  });

  registry.register(COMPUTER_COMMANDS.reorderRoutes, async (request: PaneCommandValue) => {
    onThisComputerOnly();
    const { computerId, routeIds } = decodeBoundary(request, boundary.object({ computerId: boundary.nonEmptyString, routeIds: boundary.array(boundary.string) }));
    const computer = find(computerId);
    const ordered = [
      ...routeIds.flatMap((id) => computer.routes.filter((route) => route.id === id)),
      ...computer.routes.filter((route) => !routeIds.includes(route.id)),
    ];
    const updated = { ...computer, routes: ordered };
    await updateComputers((list) => list.map((candidate) => (candidate.id === computerId ? updated : candidate)));
    return updated;
  });

  registry.register(COMPUTER_COMMANDS.removeRoute, async (request: PaneCommandValue) => {
    onThisComputerOnly();
    const { computerId, routeId } = decodeBoundary(request, boundary.object({ computerId: boundary.nonEmptyString, routeId: boundary.nonEmptyString }));
    const computer = find(computerId);
    const removed = computer.routes.find((route) => route.id === routeId);
    if (removed?.kind === 'ssh') stopSshRoute(removed);
    const routes = computer.routes.filter((route) => route.id !== routeId);
    const updated = routes.length ? { ...computer, routes } : null;
    await updateComputers((list) => (updated
      ? list.map((candidate) => (candidate.id === computerId ? updated : candidate))
      : list.filter((candidate) => candidate.id !== computerId)));
    return updated;
  });

  // "This is my computer" (D-500): true or false wins over the Tailscale check; null goes back to it.
  registry.register(COMPUTER_COMMANDS.setMine, async (request: PaneCommandValue) => {
    onThisComputerOnly();
    const { computerId, mine } = decodeBoundary(request, boundary.object({ computerId: boundary.nonEmptyString, mine: boundary.nullable(boundary.boolean) }));
    const computer = find(computerId);
    if (isWatchedComputer(computer)) {
      throw new PaneError('ERR_COMPUTER_READ_ONLY', `This computer only watches ${computer.label}, so it can't be marked as yours and nothing changed.`, `Ask ${computer.label}'s owner for full access first.`);
    }
    await updateComputers((list, clients) => list.map((candidate) => {
      if (candidate.id !== computerId) return candidate;
      const { mineLink: _mineLink, mineOverride: _mineOverride, ...updated }: RemoteComputer = candidate;
      if (mine === null) return updated;
      // On covers only the link the computer has now.
      const mineLink = mine ? linkToMark(candidate, clients) : undefined;
      return mineLink ? { ...updated, mineOverride: mine, mineLink } : { ...updated, mineOverride: mine };
    }));
    return find(computerId);
  });

  registry.register(COMPUTER_COMMANDS.routesReport, () => buildRoutesReport() ?? null);

  registry.register(COMPUTER_COMMANDS.setPublicUrl, async (request: PaneCommandValue) => {
    onThisComputerOnly();
    const { url } = decodeBoundary(request, boundary.object({ url: boundary.nullable(boundary.string) }));
    const publicUrl = url?.trim() ? checkPublicUrl(url) : undefined;
    await config.updateConfigWith((current) => {
      const remote = normalizeRemoteDaemonConfig(current.remoteDaemon);
      const host = { ...remote.host };
      if (publicUrl) host.publicUrl = publicUrl;
      else delete host.publicUrl;
      return { remoteDaemon: { ...remote, host } };
    });
    return buildRoutesReport() ?? null;
  });

  registry.register(COMPUTER_COMMANDS.separate, () => {
    onThisComputerOnly();
    return { separate: isKeptSeparate(config.getConfig()) };
  });
  registry.register(COMPUTER_COMMANDS.setSeparate, async (request: PaneCommandValue) => {
    // Never a phone, a linked computer or a workspace caller: any of them could otherwise undo it from afar.
    if (isRemotePaneCommand()) {
      throw new PaneError('ERR_SEPARATE_LOCAL_ONLY', 'Keep this computer separate can be changed only on the computer itself, so nothing changed.', 'Open Pane on that computer: Settings › Remote Access.');
    }
    const { separate } = decodeBoundary(request, boundary.object({ separate: boundary.boolean }));
    // Turning it off is the person's choice. An agent's tab names itself on the control socket, so this stops an agent
    // that follows the rules; one that hides its tab, or edits config.json, is not stopped here.
    if (!separate && paneCommandCaller()) {
      throw new PaneError('ERR_SEPARATE_PERSON_ONLY', 'Only the person can turn off Keep this computer separate, so nothing changed.', 'Ask them to turn it off on this computer: Settings › Remote Access.');
    }
    await config.updateConfigWith(() => ({ keepSeparate: separate }));
    return { separate: isKeptSeparate(config.getConfig()) };
  });
}
