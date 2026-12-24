import { resolvePaneDirEnv } from '../utils/env';
import { runRemoteSetupCommand, type RemoteSetupCommandRunner } from './remote-setup-command';
import fs from 'fs/promises';
import net from 'net';
import os from 'os';
import path from 'path';
import {
  DEFAULT_REMOTE_DAEMON_HOST_CONFIG,
  encodePaneRemoteConnection,
  normalizeRemoteDaemonConfig,
  type PaneRemoteConnectionImportPayload,
  type RemoteHostSetupProgress,
  type RemoteHostSetupRequest,
  type RemoteHostSetupStep,
  type RemoteHostSetupServiceResult,
  type RemoteHostSetupResult,
  type RemoteDaemonConfig,
  type RemoteDaemonHostAccess,
  type RemoteSetupTunnelPreference,
} from '../../../shared/types/remoteDaemon';
import {
  createPaneRemoteConnectionImportPayload,
  createRemoteDaemonConnectionPair,
} from './remotePairing';
import {
  buildTailscaleServeCommand,
  getTailscaleServeSetupInstructions,
  getTailscaleSetupInstructions,
  installTailscaleCommandOrThrow,
  isIpv4Address,
  readTailnetIdentity,
  readTailscaleServeHandlers,
  tailscaleNotInstalledIssue,
  tailscaleServeFailureFix,
  tailscaleStatusFailureIssue,
  resolveTailscaleCommand,
  resolveTailscaleCommandAsync,
  runCommand as runTailscaleCommand,
  runTailscaleServeInteractive,
  type ResolvedCommand,
  type TailscaleIssue,
  type TailscaleSetupDependencies,
} from './tailscaleSetup';
import {
  boundary,
  decodeBoundary,
  type JsonObject,
} from '../../../shared/validation/boundaryDecoder';
import {
  assertRemoteDaemonServiceCanBeInstalled,
  buildManualRemoteDaemonCommand,
  installRemoteDaemonService,
  type RemoteDaemonServiceDependencies,
} from './remoteDaemonService';
import { readLiveHostPort, type LiveHostPort } from './liveHostPort';

export interface SetupRemoteHostOptions extends Omit<RemoteHostSetupRequest, 'dataDirectoryMode'> {
  printOnly?: boolean;
  interactiveTailscaleSetup?: boolean;
  autoSelectListenPort?: boolean;
  existingConfig?: object;
  writeConfig?: (config: RemoteHostConfigDocument) => Promise<void>;
  serviceDependencies?: RemoteDaemonServiceDependencies;
  tailscaleDependencies?: TailscaleSetupDependencies;
  asyncCommandRunner?: RemoteSetupCommandRunner;
  onProgress?: (progress: RemoteHostSetupProgress) => void;
  /** The port the Pane of `paneDir` serves other devices on now (`readLiveHostPort`). */
  liveHostPort?: (paneDir: string) => Promise<LiveHostPort>;
}

interface RemoteHostConfigDocument {
  remoteDaemon: RemoteDaemonConfig;
}

type WritableConfigDocument = JsonObject | RemoteHostConfigDocument;

export type SetupRemoteHostResult = Omit<RemoteHostSetupResult, 'dataDirectoryMode'>;

interface TunnelSelection {
  baseUrl: string;
  tunnel: PaneRemoteConnectionImportPayload['tunnel'];
  fallbackCommands: string[];
}

const DEFAULT_REMOTE_PANE_DIR = '.pane_remote';
const DEFAULT_TUNNEL_PREFERENCE: RemoteSetupTunnelPreference = 'tailscale';

type RunSetupStep = <T>(step: RemoteHostSetupStep, work: () => T | Promise<T>) => Promise<T>;

const failedSetupSteps = new WeakMap<Error, RemoteHostSetupStep>();

/** The setup step that threw `error`, or undefined when it came from outside every step. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Callers pass whatever a failed setup threw.
export function getFailedRemoteHostSetupStep(error: unknown): RemoteHostSetupStep | undefined {
  return error instanceof Error ? failedSetupSteps.get(error) : undefined;
}

function createSetupStepRunner(onProgress: SetupRemoteHostOptions['onProgress']): RunSetupStep {
  return async (step, work) => {
    onProgress?.({ step, status: 'running' });
    try {
      const value = await work();
      onProgress?.({ step, status: 'passed' });
      return value;
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      failedSetupSteps.set(failure, step);
      onProgress?.({ step, status: 'failed', detail: failure.message });
      throw failure;
    }
  };
}

export async function setupRemoteHost(options: SetupRemoteHostOptions = {}): Promise<SetupRemoteHostResult> {
  const serviceDependencies = options.asyncCommandRunner
    ? { ...options.serviceDependencies, asyncCommandRunner: options.asyncCommandRunner }
    : options.serviceDependencies;
  const paneDir = path.resolve(options.paneDir ?? resolvePaneDirEnv() ?? path.join(os.homedir(), DEFAULT_REMOTE_PANE_DIR));
  // Steps that don't apply to this run (no service install, a non-Tailscale tunnel) report nothing.
  const step = createSetupStepRunner(options.onProgress);
  const installsService = !options.printOnly && options.installService !== false;
  if (installsService) {
    await step('service', () => assertRemoteDaemonServiceCanBeInstalled(serviceDependencies));
  }
  const configPath = path.join(paneDir, 'config.json');
  const listenPort = await step('port', async () => {
    // Devices already added connect to the port this host has: setup moves it only when asked to.
    const live = await (options.liveHostPort ?? readLiveHostPort)(paneDir);
    const savedPort = await savedHostPort(options, configPath);
    // A host that runs but doesn't say its port is itself what keeps the saved one busy.
    const ownPort = live === 'unsaid' ? savedPort : live;
    const preferredListenPort = normalizePort(options.listenPort ?? ownPort ?? savedPort ?? DEFAULT_REMOTE_DAEMON_HOST_CONFIG.listenPort);
    return options.autoSelectListenPort === true && preferredListenPort !== ownPort
      ? findAvailableLoopbackPort(preferredListenPort)
      : preferredListenPort;
  });
  const label = normalizeLabel(options.label);
  const channel = options.channel ?? 'stable';
  const manualDaemonCommand = buildManualRemoteDaemonCommand(paneDir, serviceDependencies);
  const tunnelSelection = await selectTunnel({
    listenPort,
    preferTunnel: options.preferTunnel ?? DEFAULT_TUNNEL_PREFERENCE,
    exposeTailscale: options.exposeTailscale !== false,
    printOnly: options.printOnly === true,
    interactiveTailscaleSetup: options.interactiveTailscaleSetup === true,
    manualBaseUrl: options.baseUrl,
    tailscaleDependencies: options.tailscaleDependencies,
    asyncCommandRunner: options.asyncCommandRunner,
    step,
  });
  const { connectionCode, wroteConfig } = await step('code', async () => {
    const pair = createRemoteDaemonConnectionPair({
      label,
      baseUrl: tunnelSelection.baseUrl,
    });
    const importPayload = createPaneRemoteConnectionImportPayload(pair, tunnelSelection.tunnel);
    const code = encodePaneRemoteConnection(importPayload);
    if (options.printOnly) {
      return { connectionCode: code, wroteConfig: false };
    }
    const existingConfig = options.existingConfig
      ? decodeBoundary(options.existingConfig, boundary.jsonObject)
      : await readConfigFile(configPath);
    const nextRemoteDaemon = buildNextRemoteDaemonConfig(
      existingConfig.remoteDaemon,
      pair.client,
      listenPort,
      createRemoteHostAccess(tunnelSelection.baseUrl, tunnelSelection.tunnel),
    );
    const nextConfig = {
      ...existingConfig,
      remoteDaemon: nextRemoteDaemon,
    };
    if (options.writeConfig) {
      await options.writeConfig(nextConfig);
    } else {
      await writeConfigFileAtomically(paneDir, configPath, nextConfig);
    }
    return { connectionCode: code, wroteConfig: true };
  });

  const service = installsService
    ? await step('daemon', () => installRemoteDaemonService(paneDir, serviceDependencies))
    : {
        strategy: options.printOnly ? 'skipped' : 'manual',
        installed: false,
        started: false,
        message: options.printOnly
          ? 'Print-only mode did not write config or install a daemon service.'
          : 'Service installation disabled; use the manual daemon command.',
      } satisfies RemoteHostSetupServiceResult;

  const result: SetupRemoteHostResult = {
    paneDir,
    configPath,
    label,
    listenPort,
    channel,
    connectionCode,
    tunnel: tunnelSelection.tunnel,
    fallbackTunnelCommands: tunnelSelection.fallbackCommands,
    service,
    manualDaemonCommand,
    wroteConfig,
  };
  if (options.repoRef) {
    result.repoRef = options.repoRef;
  }
  return result;
}

export function formatSetupRemoteHostResult(result: SetupRemoteHostResult): string {
  const lines = [
    'Pane remote daemon setup',
    `Data directory: ${result.paneDir}`,
    `Config: ${result.configPath}`,
    `Channel: ${result.channel}${result.repoRef ? ` (${result.repoRef})` : ''}`,
    `Service: ${result.service.strategy} - ${result.service.message}`,
    `Config written: ${result.wroteConfig ? 'yes' : 'no'}`,
    '',
    'Connection code:',
    result.connectionCode,
    '',
  ];

  if (result.tunnel?.command) {
    lines.push('Connection/tunnel command:');
    lines.push(result.tunnel.command);
    lines.push('');
  }

  if (result.tunnel?.note) {
    lines.push(`Connection note: ${result.tunnel.note}`);
    lines.push('');
  }

  const fallbackCommands = result.fallbackTunnelCommands.filter((command) => command !== result.tunnel?.command);
  if (fallbackCommands.length > 0) {
    lines.push('Fallback tunnel options:');
    for (const command of fallbackCommands) {
      lines.push(command);
    }
    lines.push('');
  }

  if (!result.service.started) {
    lines.push('Manual daemon command:');
    lines.push(result.manualDaemonCommand);
    lines.push('');
  }

  lines.push('Paste the full pane-remote:// code into Settings > Remote Access > Tailscale > Paste a connection code in desktop Pane, or into https://runpane.com/app/.');
  return lines.join('\n');
}

function createRemoteHostAccess(
  baseUrl: string,
  tunnel?: PaneRemoteConnectionImportPayload['tunnel'],
): RemoteDaemonHostAccess {
  const access: RemoteDaemonHostAccess = {
    baseUrl,
    updatedAt: new Date().toISOString(),
  };
  if (tunnel) {
    access.tunnel = tunnel;
  }
  return access;
}

export type TailscaleServeAccessResult =
  | { ok: true; access: RemoteDaemonHostAccess; tailnet: string; reapplied: boolean }
  | { ok: false; issue: TailscaleIssue };

/**
 * Remote daemon access on the tailnet this machine is on now. Only the TLS-terminated
 * `:443 -> 127.0.0.1:<listenPort>` forward counts, never the Workspaces `:8443` proxy.
 * Serve config belongs to one tailnet profile, so `reapply` re-creates a forward that a
 * tailnet switch dropped.
 */
export async function readConfiguredTailscaleServeAccess(
  listenPort: number,
  options: { run?: RemoteSetupCommandRunner; reapply?: boolean; pathExists?: (candidate: string) => boolean } = {},
): Promise<TailscaleServeAccessResult> {
  const run = options.run ?? runRemoteSetupCommand;
  const tailscaleCli = await resolveTailscaleCommandAsync(run, options.pathExists);
  if (!tailscaleCli) {
    return { ok: false, issue: tailscaleNotInstalledIssue() };
  }
  const tailscale = (args: string[]) => run(tailscaleCli.command, args, { env: tailscaleCli.env });

  const status = await tailscale(['status', '--json']);
  if (!status.ok) {
    return { ok: false, issue: tailscaleStatusFailureIssue(firstNonEmpty(status.stderr, status.stdout), tailscaleCli) };
  }
  const identity = readTailnetIdentity(status.stdout);
  if (!identity.ok) {
    return { ok: false, issue: identity.issue };
  }

  const tailnet = identity.tailnetName;
  const thisPane = `this Pane (127.0.0.1:${listenPort})`;
  const tailscaleCommand = buildTailscaleServeCommand(tailscaleCli, listenPort);
  const readHandlers = async () => readTailscaleServeHandlers((await tailscale(['serve', 'status', '--json'])).stdout);
  const handlers = await readHandlers();
  let reapplied = false;
  let confirmed = handlers.hasTlsTerminatedForward(listenPort);
  const otherTarget = confirmed ? null : handlers.port443Target();
  if (otherTarget) {
    // Another Pane data directory, or something outside Pane, owns :443; taking it over would break that.
    return {
      ok: false,
      issue: {
        summary: `Port 443 on tailnet ${tailnet} already forwards to ${otherTarget}, not to ${thisPane}, so Pane left it alone.`,
        fix: `if another Pane or app on this machine still uses it, keep it and share that Pane's code instead; to move it to this Pane, run "${tailscaleCommand}", then try again.`,
        command: tailscaleCommand,
      },
    };
  }
  if (!confirmed && options.reapply) {
    const serve = await tailscale(['serve', '--bg', '--tls-terminated-tcp=443', String(listenPort)]);
    if (!serve.ok) {
      const output = firstNonEmpty(serve.stderr, serve.stdout, 'no output');
      return {
        ok: false,
        issue: {
          summary: `Tailscale Serve couldn't forward port 443 to this Pane on tailnet ${tailnet}, so other devices can't connect. Tailscale said: ${firstLine(output)}.`,
          ...tailscaleServeFailureFix(output, tailscaleCommand),
        },
      };
    }
    reapplied = true;
    confirmed = (await readHandlers()).hasTlsTerminatedForward(listenPort);
    if (!confirmed) {
      const statusCommand = `${tailscaleCli.displayCommand} serve status`;
      return {
        ok: false,
        issue: {
          summary: `Pane ran "${tailscaleCommand}", but Tailscale still doesn't list a port 443 forward to ${thisPane} on tailnet ${tailnet}.`,
          fix: `run "${statusCommand}" to see what Tailscale has, compare it with "${tailscaleCommand}", then try again.`,
          command: statusCommand,
        },
      };
    }
  }
  if (!confirmed) {
    return {
      ok: false,
      issue: {
        summary: `Nothing on tailnet ${tailnet} forwards port 443 to ${thisPane} yet, so a connection code wouldn't connect.`,
        fix: `run "${tailscaleCommand}" on this machine, or run remote setup again, then try again.`,
        command: tailscaleCommand,
      },
    };
  }

  const tunnel: NonNullable<PaneRemoteConnectionImportPayload['tunnel']> = {
    kind: 'tailscale',
    selected: true,
    command: tailscaleCommand,
    note: 'Tailscale Serve is configured for this tailnet. Keep Pane running on this host when using current data mode. If another device cannot connect immediately, wait a few minutes for Tailscale Serve to finish provisioning, then retry.',
  };
  if (identity.tailscaleIp) {
    tunnel.tailscaleIp = identity.tailscaleIp;
  }
  return {
    ok: true,
    access: createRemoteHostAccess(`https://${identity.dnsName}`, tunnel),
    tailnet: identity.tailnetName,
    reapplied,
  };
}

function buildNextRemoteDaemonConfig(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Saved config is normalized before host setup reads or updates its fields.
  value: unknown,
  client: RemoteDaemonConfig['host']['clients'][number],
  listenPort: number,
  access: RemoteDaemonHostAccess,
): RemoteDaemonConfig {
  const current = normalizeRemoteDaemonConfig(value);
  return normalizeRemoteDaemonConfig({
    ...current,
    host: {
      ...current.host,
      config: {
        ...current.host.config,
        enabled: true,
        listenHost: DEFAULT_REMOTE_DAEMON_HOST_CONFIG.listenHost,
        listenPort,
        pairingRequired: true,
        allowInsecureHttpOnLoopback: true,
      },
      clients: upsertById(current.host.clients, client),
      access,
    },
  });
}

/** The port the saved settings give this host. Settings that can't be read are reported by the step that writes them. */
async function savedHostPort({ existingConfig }: Pick<SetupRemoteHostOptions, 'existingConfig'>, configPath: string): Promise<number | undefined> {
  const saved = existingConfig ? decodeBoundary(existingConfig, boundary.jsonObject) : await readConfigFile(configPath).catch(() => undefined);
  const { config } = normalizeRemoteDaemonConfig(saved?.remoteDaemon).host;
  return config.enabled ? config.listenPort : undefined;
}

async function readConfigFile(configPath: string): Promise<JsonObject> {
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed = decodeBoundary(JSON.parse(raw), boundary.json);
    return isRecord(parsed) ? parsed : {};
  } catch (error) {
    if (isNodeErrorWithCode(error, 'ENOENT')) {
      return {};
    }
    throw error;
  }
}

async function writeConfigFileAtomically(
  paneDir: string,
  configPath: string,
  config: WritableConfigDocument,
): Promise<void> {
  await fs.mkdir(paneDir, { recursive: true });
  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    await fs.rename(tmpPath, configPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

async function selectTunnel(options: {
  listenPort: number;
  preferTunnel: RemoteSetupTunnelPreference;
  exposeTailscale: boolean;
  printOnly: boolean;
  interactiveTailscaleSetup: boolean;
  manualBaseUrl?: string;
  tailscaleDependencies?: TailscaleSetupDependencies;
  asyncCommandRunner?: RemoteSetupCommandRunner;
  step: RunSetupStep;
}): Promise<TunnelSelection> {
  const sshCommand = buildSshForwardCommand(options.listenPort);
  const fallbackCommands = [sshCommand, buildTailscaleServeCommand(null, options.listenPort)];
  const manualBaseUrl = options.manualBaseUrl?.trim();

  if (manualBaseUrl) {
    return {
      baseUrl: manualBaseUrl,
      fallbackCommands,
      tunnel: {
        kind: 'manual',
        selected: true,
        note: 'Use the configured HTTPS tunnel or reverse proxy before connecting.',
      },
    };
  }

  if (options.preferTunnel === 'manual') {
    return options.step('https', () => {
      throw new Error('Manual HTTPS remote setup requires a base URL. Use an HTTPS tunnel or choose SSH Tunnel for local forwarding.');
    });
  }

  if (options.preferTunnel === 'ssh') {
    return {
      baseUrl: `http://127.0.0.1:${options.listenPort}`,
      fallbackCommands,
      tunnel: {
        kind: 'ssh',
        selected: true,
        command: sshCommand,
        note: 'Run this SSH tunnel command on the client machine before connecting. SSH tunnel mode is intended for advanced local forwarding, not zero-config cross-device setup.',
      },
    };
  }

  if (options.preferTunnel === 'tailscale' || options.preferTunnel === 'auto') {
    return selectTailscaleTunnel({
      listenPort: options.listenPort,
      exposeTailscale: options.exposeTailscale,
      printOnly: options.printOnly,
      interactiveTailscaleSetup: options.interactiveTailscaleSetup,
      sshCommand,
      tailscaleDependencies: options.tailscaleDependencies,
      asyncCommandRunner: options.asyncCommandRunner,
      step: options.step,
    });
  }

  return assertNeverTunnelPreference(options.preferTunnel);
}

async function selectTailscaleTunnel(options: {
  listenPort: number;
  exposeTailscale: boolean;
  printOnly: boolean;
  interactiveTailscaleSetup: boolean;
  sshCommand: string;
  tailscaleDependencies?: TailscaleSetupDependencies;
  asyncCommandRunner?: RemoteSetupCommandRunner;
  step: RunSetupStep;
}): Promise<TunnelSelection> {
  const { tailscaleCli, fallbackCommands } = await options.step('tailscale', async () => {
    const initialTailscaleCli = options.asyncCommandRunner
      ? await resolveTailscaleCommandAsync(options.asyncCommandRunner)
      : resolveTailscaleCommand(options.tailscaleDependencies);
    const initialFallbackCommands = [options.sshCommand, buildTailscaleServeCommand(initialTailscaleCli, options.listenPort)];
    if (!options.exposeTailscale) {
      throw new Error(`Tailscale is required for cross-device remote setup. Remove --no-tailscale-serve or choose SSH Tunnel under advanced options.\n\n${getTailscaleSetupInstructions()}`);
    }

    if (options.printOnly) {
      throw new Error('Tailscale setup cannot run in print-only mode because Pane must configure Tailscale Serve before it can create a cross-device connection code.');
    }

    if (!initialTailscaleCli && options.asyncCommandRunner) {
      throw new Error('Tailscale is not installed. Install it from https://tailscale.com/download and sign in, or use the remote setup terminal, then try again.');
    }
    return {
      tailscaleCli: initialTailscaleCli ?? installTailscaleCommandOrThrow(options.tailscaleDependencies),
      fallbackCommands: initialFallbackCommands,
    };
  });
  return options.step('https', () => serveTailscaleTunnel({ ...options, tailscaleCli, fallbackCommands }));
}

async function serveTailscaleTunnel(options: {
  listenPort: number;
  interactiveTailscaleSetup: boolean;
  tailscaleCli: ResolvedCommand;
  fallbackCommands: string[];
  tailscaleDependencies?: TailscaleSetupDependencies;
  asyncCommandRunner?: RemoteSetupCommandRunner;
}): Promise<TunnelSelection> {
  const tailscaleCli = options.tailscaleCli;
  const asyncRun = options.asyncCommandRunner;
  const run = asyncRun
    ? (args: string[]) => asyncRun(tailscaleCli.command, args, { env: tailscaleCli.env })
    : (args: string[]) => runTailscaleCommand(tailscaleCli, args, {}, options.tailscaleDependencies);
  const tailscaleCommand = buildTailscaleServeCommand(tailscaleCli, options.listenPort);

  const tailscaleServe = options.interactiveTailscaleSetup && !options.asyncCommandRunner
    ? runTailscaleServeInteractive(tailscaleCli, options.listenPort, options.tailscaleDependencies)
    : await run(['serve', '--bg', '--tls-terminated-tcp=443', String(options.listenPort)]);
  if (!tailscaleServe.ok) {
    const instructions = options.interactiveTailscaleSetup || options.asyncCommandRunner
      ? getTailscaleServeSetupInstructions(options.listenPort)
      : getTailscaleSetupInstructions();
    throw new Error(`Tailscale Serve setup failed: ${firstNonEmpty(tailscaleServe.stderr, tailscaleServe.stdout, 'unknown error')}\n\n${instructions}`);
  }

  const serveStatus = await run(['serve', 'status']);
  const serveUrl = extractRemoteDaemonServeUrl([
    tailscaleServe.stdout,
    tailscaleServe.stderr,
    serveStatus.ok ? serveStatus.stdout : '',
    serveStatus.ok ? serveStatus.stderr : '',
  ].join('\n'));

  if (!serveUrl) {
    throw new Error(`Tailscale Serve was configured, but Pane could not find an HTTPS Tailscale URL in the command output. Run "${tailscaleCommand}" manually and confirm Tailscale is logged in.\n\n${getTailscaleSetupInstructions()}`);
  }

  const tailscaleIp = await readTailscaleIpv4(tailscaleCli, options.tailscaleDependencies, options.asyncCommandRunner);

  const tunnel: NonNullable<TunnelSelection['tunnel']> = {
    kind: 'tailscale',
    selected: true,
    command: tailscaleCommand,
    note: 'Tailscale Serve is configured for this tailnet. Keep Pane running on this host when using current data mode. If another device cannot connect immediately, wait a few minutes for Tailscale Serve to finish provisioning, then retry.',
  };
  if (tailscaleIp) {
    tunnel.tailscaleIp = tailscaleIp;
  }

  return {
    baseUrl: serveUrl,
    fallbackCommands: options.fallbackCommands.includes(tailscaleCommand)
      ? options.fallbackCommands
      : [options.fallbackCommands[0], tailscaleCommand],
    tunnel,
  };
}

function assertNeverTunnelPreference(value: never): never {
  throw new Error(`Unsupported remote setup tunnel preference: ${String(value)}`);
}

function buildSshForwardCommand(port: number): string {
  const username = safeUsername();
  const hostname = os.hostname();
  return `ssh -N -L ${port}:127.0.0.1:${port} ${username}@${hostname}`;
}

function safeUsername(): string {
  try {
    return os.userInfo().username || 'user';
  } catch {
    return 'user';
  }
}

function normalizeLabel(label: string | undefined): string {
  const trimmed = label?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : `${os.hostname()} Pane daemon`;
}

function normalizePort(value: number): number {
  if (!Number.isInteger(value) || value <= 0 || value > 65535) {
    throw new Error('Remote daemon listen port must be between 1 and 65535');
  }
  return value;
}

async function findAvailableLoopbackPort(preferredPort: number): Promise<number> {
  const maxAttempts = 100;
  for (let offset = 0; offset < maxAttempts; offset += 1) {
    const port = preferredPort + offset;
    if (port > 65535) {
      break;
    }
    if (await isLoopbackPortAvailable(port)) {
      return port;
    }
  }

  throw new Error(`Could not find an available remote daemon port starting at ${preferredPort}`);
}

function isLoopbackPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    let settled = false;

    const cleanup = () => {
      server.removeAllListeners();
    };
    const resolveOnce = (value: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(value);
    };

    server.once('error', (error) => {
      if (isNodeErrorWithCode(error, 'EADDRINUSE') || isNodeErrorWithCode(error, 'EACCES')) {
        resolveOnce(false);
        return;
      }
      cleanup();
      reject(error);
    });
    server.once('listening', () => {
      server.close((error) => {
        if (error) {
          cleanup();
          reject(error);
          return;
        }
        resolveOnce(true);
      });
    });
    server.listen(port, '127.0.0.1');
  });
}

/** The remote daemon's URL in `tailscale serve` output: the :443 forward, never another port such as Workspaces' 8443. */
function extractRemoteDaemonServeUrl(output: string): string | null {
  const tlsForwardMatch = output.match(/tcp:\/\/([^/\s|"'<>:]+):443\s+\(TLS terminated\)/);
  if (tlsForwardMatch) {
    return `https://${tlsForwardMatch[1]}`;
  }

  for (const httpsMatch of output.matchAll(/https:\/\/[^\s|"'<>]+/g)) {
    const url = httpsMatch[0].replace(/[),.]+$/g, '');
    if (!/^https:\/\/[^/]+:(?!443(?:\/|$))\d+/.test(url)) {
      return url;
    }
  }

  const tailscaleTcpMatch = output.match(/tcp:\/\/([^/\s|"'<>:]+)(?::443)?(?:\s+\(TLS terminated\))?(?=[\s|"'<>]|$)/);
  if (!tailscaleTcpMatch) {
    return null;
  }

  return `https://${tailscaleTcpMatch[1]}`;
}

async function readTailscaleIpv4(
  tailscaleCli: ResolvedCommand,
  dependencies?: TailscaleSetupDependencies,
  run?: RemoteSetupCommandRunner,
): Promise<string | null> {
  const result = run
    ? await run(tailscaleCli.command, ['ip', '-4'], { env: tailscaleCli.env })
    : runTailscaleCommand(tailscaleCli, ['ip', '-4'], {}, dependencies);
  if (!result.ok) {
    return null;
  }

  return result.stdout
    .split(/\s+/)
    .map((value) => value.trim())
    .find(isIpv4Address)
    ?? null;
}

function upsertById<T extends { id: string }>(items: T[], nextItem: T): T[] {
  const existingIndex = items.findIndex((item) => item.id === nextItem.id);
  if (existingIndex === -1) {
    return [...items, nextItem];
  }

  return items.map((item, index) => (index === existingIndex ? nextItem : item));
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Setup parses external command JSON before reading its fields.
function isRecord(value: unknown): value is JsonObject {
  try {
    decodeBoundary(value, boundary.jsonObject);
    return true;
  } catch {
    return false;
  }
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Caught OS errors are decoded before inspecting their error code.
function isNodeErrorWithCode(error: unknown, code: string): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  try {
    const decoded = decodeBoundary(error, boundary.object({ code: boundary.string }));
    return decoded.code === code;
  } catch {
    return false;
  }
}


function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0]?.trim() ?? '';
}

function firstNonEmpty(...values: string[]): string {
  return values.find((value) => value.trim().length > 0)?.trim() ?? '';
}
