import { isTailscaleDisabled } from '../utils/env';
import { runRemoteSetupCommand, type RemoteSetupCommandRunner } from './remote-setup-command';
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'child_process';
import { existsSync, readSync } from 'fs';
import os from 'os';
import path from 'path';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';

export interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export interface ResolvedCommand {
  command: string;
  displayCommand: string;
  env?: NodeJS.ProcessEnv;
}

export interface TailscaleSetupDependencies {
  spawnSync: typeof spawnSync;
}

const defaultTailscaleSetupDependencies: TailscaleSetupDependencies = { spawnSync };

interface InstallAttempt {
  attempted: boolean;
  command: string;
  stdout: string;
  stderr: string;
  reason?: string;
}

/** A Tailscale problem as a person sees it: what is wrong, and the one step that fixes it. */
export interface TailscaleIssue {
  summary: string;
  /** Starts lowercase, because it follows "To fix it:". */
  fix: string;
  /** A command the fix asks for, shown on its own so it can be copied. */
  command?: string;
}

/** One line, because Settings, logs and the CLI do not keep line breaks. */
export function formatTailscaleIssue(issue: TailscaleIssue): string {
  return `${issue.summary} To fix it: ${issue.fix}`;
}

const UNREACHABLE = 'so other devices can\'t reach this Pane';

export function tailscaleNotInstalledIssue(): TailscaleIssue {
  return {
    summary: `Tailscale isn't installed on this machine, ${UNREACHABLE}.`,
    fix: 'install it from https://tailscale.com/download, sign in, then try again.',
  };
}

/** Why `tailscale status` itself failed. */
export function tailscaleStatusFailureIssue(output: string, cli: ResolvedCommand): TailscaleIssue {
  if (/doesn't appear to be running|failed to connect to local tailscale|is tailscaled running/i.test(output)) {
    const summary = `Tailscale is installed but not running, ${UNREACHABLE}.`;
    return process.platform === 'linux'
      ? { summary, fix: 'start it with "sudo systemctl start tailscaled", then try again.', command: 'sudo systemctl start tailscaled' }
      : { summary, fix: 'open the Tailscale app and make sure it is connected, then try again.' };
  }
  const command = `${cli.displayCommand} status`;
  return {
    summary: `Pane couldn't read Tailscale's status: ${firstLine(output) || 'no output'}.`,
    fix: `run "${command}" in a terminal to see the full error, fix what it reports, then try again.`,
    command,
  };
}

/** The step that fixes a refused `tailscale serve` change. */
export function tailscaleServeFailureFix(output: string, command: string): Pick<TailscaleIssue, 'fix' | 'command'> {
  if (isTailscaleServeDisabled(output)) {
    const url = /https:\/\/login\.tailscale\.com\/\S+/.exec(output)?.[0] ?? 'https://login.tailscale.com/admin';
    return { fix: `turn on Tailscale Serve for your tailnet at ${url}, then try again.` };
  }
  if (process.platform === 'linux' && isTailscaleServePermissionDenied(output)) {
    const operator = 'sudo tailscale set --operator=$USER';
    return { fix: `let Pane change Serve settings by running "${operator}" once, then try again.`, command: operator };
  }
  return { fix: `run "${command}" in a terminal to see the full error, fix what it reports, then try again.`, command };
}

/** The tailnet this machine is on right now, from `tailscale status --json`. */
export type TailnetIdentity =
  | { ok: true; tailnetName: string; dnsName: string; tailscaleIp: string | null }
  | { ok: false; issue: TailscaleIssue };

const tailnetIdentitySchema = boundary.object({
  BackendState: boundary.string,
  Self: boundary.optional(boundary.nullable(boundary.object({
    DNSName: boundary.string,
    TailscaleIPs: boundary.optional(boundary.nullable(boundary.array(boundary.string))),
  }))),
  CurrentTailnet: boundary.optional(boundary.nullable(boundary.object({
    Name: boundary.optional(boundary.string),
    MagicDNSSuffix: boundary.optional(boundary.string),
  }))),
});

export function readTailnetIdentity(statusJson: string): TailnetIdentity {
  let parsed: ReturnType<typeof tailnetIdentitySchema.decode> | undefined;
  try {
    parsed = decodeOptionalBoundary(JSON.parse(statusJson), tailnetIdentitySchema);
  } catch {
    parsed = undefined;
  }
  if (!parsed) {
    return {
      ok: false,
      issue: {
        summary: 'Pane couldn\'t understand Tailscale\'s status, which usually means this Tailscale version is too old.',
        fix: 'update Tailscale from https://tailscale.com/download, then try again.',
      },
    };
  }
  const dnsName = parsed.Self?.DNSName.replace(/\.$/, '') ?? '';
  if (parsed.BackendState !== 'Running' || !dnsName) {
    return { ok: false, issue: backendStateIssue(parsed.BackendState) };
  }
  const tailnetName = parsed.CurrentTailnet?.Name
    || parsed.CurrentTailnet?.MagicDNSSuffix
    || dnsName.split('.').slice(1).join('.');
  const tailscaleIp = parsed.Self?.TailscaleIPs?.find(isIpv4Address) ?? null;
  return { ok: true, tailnetName, dnsName, tailscaleIp };
}

function backendStateIssue(backendState: string): TailscaleIssue {
  switch (backendState) {
    case 'Stopped':
      return {
        summary: `Tailscale is disconnected on this machine, ${UNREACHABLE}.`,
        fix: 'open Tailscale and click Connect (or run "tailscale up"), then try again.',
      };
    case 'Starting':
      return { summary: 'Tailscale is still connecting on this machine.', fix: 'wait a few seconds for it to connect, then try again.' };
    case 'NeedsMachineAuth':
      return {
        summary: `This machine is waiting for approval from your tailnet admin, ${UNREACHABLE}.`,
        fix: 'approve it at https://login.tailscale.com/admin/machines (or ask your admin to), then try again.',
      };
    default:
      return { summary: `Tailscale is signed out on this machine, ${UNREACHABLE}.`, fix: 'open Tailscale and sign in, then try again.' };
  }
}

const serveConfigSchema = boundary.object({
  TCP: boundary.optional(boundary.nullable(boundary.jsonObject)),
  Web: boundary.optional(boundary.nullable(boundary.jsonObject)),
  AllowFunnel: boundary.optional(boundary.nullable(boundary.jsonObject)),
});
const tcpHandlerSchema = boundary.object({
  TCPForward: boundary.optional(boundary.string),
  TerminateTLS: boundary.optional(boundary.string),
});
const webSiteSchema = boundary.object({
  Handlers: boundary.optional(boundary.nullable(boundary.jsonObject)),
});
const webProxySchema = boundary.object({
  Proxy: boundary.optional(boundary.string),
});

/** The Serve handlers on the current tailnet profile, from `tailscale serve status --json`. */
export interface TailscaleServeHandlers {
  /** Whether `:443` terminates TLS and forwards raw TCP to `127.0.0.1:<listenPort>`. */
  hasTlsTerminatedForward(listenPort: number): boolean;
  /** Where `:443` sends traffic now (its `TCPForward`, or a description), or null when nothing serves it. */
  port443Target(): string | null;
  /**
   * The reverse-proxy URL for `<dnsName>:<port>`, or null when that site has no single proxy.
   * The mount at `/` wins when several are set.
   */
  httpsProxyTarget(dnsName: string, port: number): string | null;
  /** Whether Funnel publishes `<dnsName>:<port>` to the internet. */
  funnelOn(dnsName: string, port: number): boolean;
}

export function readTailscaleServeHandlers(serveStatusJson: string): TailscaleServeHandlers {
  let parsed: ReturnType<typeof serveConfigSchema.decode> | undefined;
  try {
    parsed = decodeOptionalBoundary(JSON.parse(serveStatusJson), serveConfigSchema);
  } catch {
    parsed = undefined;
  }
  const tcp = parsed?.TCP ?? {};
  const web = parsed?.Web ?? {};
  return {
    hasTlsTerminatedForward(listenPort) {
      const handler = decodeOptionalBoundary(tcp['443'], tcpHandlerSchema);
      const forward = handler?.TCPForward ?? '';
      return Boolean(handler?.TerminateTLS)
        && [`127.0.0.1:${listenPort}`, `localhost:${listenPort}`].includes(forward);
    },
    port443Target() {
      if (tcp['443'] === undefined) return null;
      return decodeOptionalBoundary(tcp['443'], tcpHandlerSchema)?.TCPForward || 'a different Serve handler';
    },
    httpsProxyTarget(dnsName, port) {
      const mounts = decodeOptionalBoundary(web[`${dnsName}:${port}`], webSiteSchema)?.Handlers;
      if (!mounts) return null;
      const root = decodeOptionalBoundary(mounts['/'], webProxySchema)?.Proxy;
      if (root) return root;
      const proxies = Object.values(mounts).flatMap((handler) => {
        const proxy = decodeOptionalBoundary(handler, webProxySchema)?.Proxy;
        return proxy ? [proxy] : [];
      });
      return proxies.length === 1 ? proxies[0] : null;
    },
    funnelOn(dnsName, port) {
      return parsed?.AllowFunnel?.[`${dnsName}:${port}`] === true;
    },
  };
}

const SERVE_BUSY_RETRIES = 4;

/**
 * Runs `tailscale serve <args>`. Serve accepts one writer at a time and refuses the others with
 * "Another client is changing the serve config", so a refused change is retried after a pause.
 */
export async function runTailscaleServe(
  run: RemoteSetupCommandRunner,
  tailscale: ResolvedCommand,
  args: string[],
  timeoutMs?: number,
): ReturnType<RemoteSetupCommandRunner> {
  for (let attempt = 0; ; attempt += 1) {
    const result = await run(tailscale.command, ['serve', ...args], { env: tailscale.env, timeoutMs });
    const busy = !result.ok && /another client is changing the serve config/iu.test(`${result.stderr}\n${result.stdout}`);
    if (!busy || attempt === SERVE_BUSY_RETRIES) return result;
    await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
  }
}

export function isIpv4Address(value: string): boolean {
  const parts = value.split('.');
  return parts.length === 4 && parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) {
      return false;
    }

    const numericPart = Number(part);
    return numericPart >= 0 && numericPart <= 255;
  });
}

export function buildTailscaleServeCommand(command: ResolvedCommand | null, port: number): string {
  return `${command?.displayCommand ?? 'tailscale'} serve --bg --tls-terminated-tcp=443 ${port}`;
}

export function installTailscaleCommandOrThrow(
  dependencies: TailscaleSetupDependencies = defaultTailscaleSetupDependencies,
): ResolvedCommand {
  const installAttempt = installTailscaleForPlatform({ interactive: false }, dependencies);
  const resolvedCommand = resolveTailscaleCommand(dependencies);
  if (resolvedCommand) {
    return resolvedCommand;
  }

  throw new Error(buildTailscaleInstallError(installAttempt));
}

export function resolveTailscaleCommand(
  dependencies: TailscaleSetupDependencies = defaultTailscaleSetupDependencies,
  pathExists: (candidate: string) => boolean = existsSync,
): ResolvedCommand | null {
  return tailscaleCandidates(pathExists).find(command => commandExistsWithArgs(command, ['version'], dependencies)) ?? null;
}

export async function resolveTailscaleCommandAsync(
  run: RemoteSetupCommandRunner = runRemoteSetupCommand,
  pathExists: (candidate: string) => boolean = existsSync,
): Promise<ResolvedCommand | null> {
  for (const command of tailscaleCandidates(pathExists)) {
    if ((await run(command.command, ['version'], { env: command.env })).ok) return command;
  }
  return null;
}

export function ensureTailscaleInstalledInteractive(
  dependencies: TailscaleSetupDependencies = defaultTailscaleSetupDependencies,
): ResolvedCommand {
  const existingCommand = resolveTailscaleCommand(dependencies);
  if (existingCommand) {
    return existingCommand;
  }

  const installAttempt = installTailscaleForPlatform({ interactive: true }, dependencies);
  const resolvedCommand = resolveTailscaleCommand(dependencies);
  if (resolvedCommand) {
    return resolvedCommand;
  }

  throw new Error(buildTailscaleInstallError(installAttempt));
}

export function runTailscaleUpInteractive(
  command: ResolvedCommand,
  dependencies: TailscaleSetupDependencies = defaultTailscaleSetupDependencies,
): void {
  const isLinux = process.platform === 'linux';
  const executable = isLinux ? 'sudo' : command.command;
  const args = isLinux ? [command.command, 'up'] : ['up'];
  const result = dependencies.spawnSync(executable, args, {
    stdio: 'inherit',
    env: command.env ?? process.env,
    shell: false,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.signal) {
    throw new Error(`Tailscale authentication stopped with signal ${result.signal}`);
  }

  if (result.status !== null && result.status !== 0) {
    throw new Error(`Tailscale authentication exited with code ${result.status}`);
  }
}

export function runTailscaleServeInteractive(
  command: ResolvedCommand,
  port: number,
  dependencies: TailscaleSetupDependencies = defaultTailscaleSetupDependencies,
): CommandResult {
  const args = ['serve', '--bg', '--tls-terminated-tcp=443', String(port)];
  let serve = runCommand(command, args, {}, dependencies);
  if (serve.ok) {
    return serve;
  }

  let output = firstNonEmpty(serve.stderr, serve.stdout, 'unknown error');
  if (isTailscaleServeDisabled(output) && waitForTailscaleServeEnablement(output)) {
    serve = runCommand(command, args, {}, dependencies);
    if (serve.ok) {
      return serve;
    }
    output = firstNonEmpty(serve.stderr, serve.stdout, 'unknown error');
  }

  if (process.platform === 'linux' && isTailscaleServePermissionDenied(output)) {
    console.log('Pane remote setup: Tailscale Serve needs elevated permission; running sudo tailscale serve...');
    const sudoServe = runCommandInteractive('sudo', [command.command, ...args], { timeoutMs: 300000 }, dependencies);
    if (sudoServe.ok) {
      return sudoServe;
    }
    return {
      ok: false,
      stdout: sudoServe.stdout,
      stderr: firstNonEmpty(sudoServe.stderr, output),
    };
  }

  return serve;
}

export function runCommand(
  command: string | ResolvedCommand,
  args: string[],
  options: { timeoutMs?: number } = {},
  dependencies: TailscaleSetupDependencies = defaultTailscaleSetupDependencies,
): CommandResult {
  const resolved = command instanceof Object
    ? { command: command.command, env: command.env ?? process.env }
    : { command, env: process.env };
  const result = dependencies.spawnSync(resolved.command, args, {
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 30000,
    env: resolved.env,
  } satisfies SpawnSyncOptionsWithStringEncoding);

  return {
    ok: !result.error && result.status === 0,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? (result.error ? result.error.message : ''),
  };
}

function runCommandInteractive(
  command: string | ResolvedCommand,
  args: string[],
  options: { timeoutMs?: number } = {},
  dependencies: TailscaleSetupDependencies = defaultTailscaleSetupDependencies,
): CommandResult {
  const resolved = command instanceof Object
    ? { command: command.command, env: command.env ?? process.env }
    : { command, env: process.env };
  const result = dependencies.spawnSync(resolved.command, args, {
    stdio: 'inherit',
    timeout: options.timeoutMs ?? 30000,
    env: resolved.env,
  });

  return {
    ok: !result.error && result.status === 0,
    stdout: '',
    stderr: result.error ? result.error.message : '',
  };
}

function runShellCommand(
  command: string,
  options: { timeoutMs?: number } = {},
  dependencies: TailscaleSetupDependencies = defaultTailscaleSetupDependencies,
): CommandResult {
  const result = dependencies.spawnSync(command, {
    encoding: 'utf8',
    shell: true,
    timeout: options.timeoutMs ?? 30000,
  });

  return {
    ok: !result.error && result.status === 0,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? (result.error ? result.error.message : ''),
  };
}

function runShellCommandInteractive(
  command: string,
  options: { timeoutMs?: number } = {},
  dependencies: TailscaleSetupDependencies = defaultTailscaleSetupDependencies,
): CommandResult {
  const result = dependencies.spawnSync(command, {
    shell: true,
    stdio: 'inherit',
    timeout: options.timeoutMs ?? 30000,
  });

  return {
    ok: !result.error && result.status === 0,
    stdout: '',
    stderr: result.error ? result.error.message : '',
  };
}

export function getTailscaleSetupInstructions(): string {
  switch (process.platform) {
    case 'darwin':
      return 'Pane installs Tailscale on macOS with "brew install --cask tailscale" when Homebrew is available. Open Tailscale, sign in, then run setup again.';
    case 'win32':
      return 'Pane installs Tailscale on Windows with "winget install --id Tailscale.Tailscale --exact". Open Tailscale, sign in, then run setup again.';
    case 'linux':
      if (isWsl()) {
        return 'Pane installs Tailscale inside WSL with the official install script when curl is available. Run "sudo tailscale up" in the distro, then run setup again.';
      }
      return 'Pane installs Tailscale on Linux with "curl -fsSL https://tailscale.com/install.sh | sh" when curl is available. Run "sudo tailscale up", then run setup again.';
    default:
      return 'Install Tailscale from https://tailscale.com/download, sign in, then run setup again.';
  }
}

export function getTailscaleServeSetupInstructions(port?: number): string {
  const target = port ? ` --tls-terminated-tcp=443 ${port}` : '';
  if (process.platform === 'linux') {
    return [
      'Tailscale is installed and authenticated, but Pane could not configure Tailscale Serve.',
      `If Serve is disabled, enable it from the Tailscale URL above and run setup again.`,
      `If Serve needs elevated permission, run "sudo tailscale serve --bg${target}".`,
      'To avoid sudo for future Serve changes, run "sudo tailscale set --operator=$USER" once.',
    ].join(' ');
  }

  return [
    'Tailscale is installed and authenticated, but Pane could not configure Tailscale Serve.',
    'If Serve is disabled, enable it from the Tailscale URL above and run setup again.',
  ].join(' ');
}

function tailscaleCandidates(pathExists: (candidate: string) => boolean = existsSync): ResolvedCommand[] {
  // Isolated test Panes (tests/isolatedPane.ts, D-288) see no Tailscale, so they never probe a real machine.
  if (isTailscaleDisabled()) return [];
  const commands: ResolvedCommand[] = [{ command: 'tailscale', displayCommand: 'tailscale' }];
  if (process.platform === 'darwin') {
    // GUI and updater relaunches may omit Homebrew from PATH.
    for (const candidate of ['/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale']) {
      if (pathExists(candidate)) commands.push({ command: candidate, displayCommand: quoteForPosix(candidate) });
    }
    for (const candidate of [
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
      path.join(os.homedir(), 'Applications', 'Tailscale.app', 'Contents', 'MacOS', 'Tailscale'),
    ]) {
      if (pathExists(candidate)) commands.push({
        command: candidate,
        displayCommand: `TAILSCALE_BE_CLI=1 ${quoteForPosix(candidate)}`,
        env: { ...process.env, TAILSCALE_BE_CLI: '1' },
      });
    }
  }
  if (process.platform === 'win32') {
    for (const directory of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]) {
      if (!directory) continue;
      const candidate = path.join(directory, 'Tailscale', 'tailscale.exe');
      if (pathExists(candidate)) commands.push({ command: candidate, displayCommand: quoteForWindows(candidate) });
    }
  }
  if (process.platform === 'linux' || process.platform === 'darwin') {
    // Snap and Nix installs sit outside the PATH a desktop launcher or relaunch may give Pane.
    // XDG ignores a relative XDG_STATE_HOME; probing it would run a file from the working directory.
    const xdgStateHome = process.env.XDG_STATE_HOME;
    const stateHome = xdgStateHome && path.isAbsolute(xdgStateHome) ? xdgStateHome : path.join(os.homedir(), '.local', 'state');
    for (const candidate of [
      '/snap/bin/tailscale',
      '/var/lib/snapd/snap/bin/tailscale',
      '/run/current-system/sw/bin/tailscale',
      path.join(os.homedir(), '.nix-profile', 'bin', 'tailscale'),
      path.join(stateHome, 'nix', 'profile', 'bin', 'tailscale'),
    ]) {
      if (pathExists(candidate)) commands.push({ command: candidate, displayCommand: quoteForPosix(candidate) });
    }
  }
  return commands;
}

function installTailscaleForPlatform(
  options: { interactive: boolean },
  dependencies: TailscaleSetupDependencies,
): InstallAttempt {
  if (process.platform === 'darwin') {
    return installTailscaleWithBrew(options, dependencies);
  }

  if (process.platform === 'win32') {
    return installTailscaleWithWinget(options, dependencies);
  }

  if (process.platform === 'linux') {
    return installTailscaleWithOfficialScript(options, dependencies);
  }

  return {
    attempted: false,
    command: '',
    stdout: '',
    stderr: '',
    reason: `Automatic Tailscale installation is not configured for ${process.platform}.`,
  };
}

function installTailscaleWithBrew(
  options: { interactive: boolean },
  dependencies: TailscaleSetupDependencies,
): InstallAttempt {
  const brewCommand = resolveBrewCommand(dependencies);
  const command = `${brewCommand?.displayCommand ?? 'brew'} install --cask tailscale`;
  if (!brewCommand) {
    return {
      attempted: false,
      command,
      stdout: '',
      stderr: '',
      reason: 'Homebrew was not found.',
    };
  }

  const install = options.interactive
    ? runCommandInteractive(brewCommand, ['install', '--cask', 'tailscale'], { timeoutMs: 300000 }, dependencies)
    : runCommand(brewCommand, ['install', '--cask', 'tailscale'], { timeoutMs: 300000 }, dependencies);
  if (install.ok) {
    runCommand('open', ['-a', 'Tailscale'], { timeoutMs: 30000 }, dependencies);
  }

  return {
    attempted: true,
    command,
    stdout: install.stdout,
    stderr: install.stderr,
  };
}

function resolveBrewCommand(dependencies: TailscaleSetupDependencies): ResolvedCommand | null {
  if (commandExists('brew', dependencies)) {
    return {
      command: 'brew',
      displayCommand: 'brew',
    };
  }

  for (const candidate of ['/opt/homebrew/bin/brew', '/usr/local/bin/brew']) {
    if (!existsSync(candidate)) {
      continue;
    }

    const command = {
      command: candidate,
      displayCommand: quoteForPosix(candidate),
    };
    if (commandExistsWithArgs(command, ['--version'], dependencies)) {
      return command;
    }
  }

  return null;
}

function installTailscaleWithWinget(
  options: { interactive: boolean },
  dependencies: TailscaleSetupDependencies,
): InstallAttempt {
  const command = 'winget install --id Tailscale.Tailscale --exact --accept-package-agreements --accept-source-agreements';
  if (!commandExists('winget', dependencies)) {
    return {
      attempted: false,
      command,
      stdout: '',
      stderr: '',
      reason: 'winget was not found.',
    };
  }

  const args = [
    'install',
    '--id',
    'Tailscale.Tailscale',
    '--exact',
    '--accept-package-agreements',
    '--accept-source-agreements',
  ];
  const install = options.interactive
    ? runCommandInteractive('winget', args, { timeoutMs: 300000 }, dependencies)
    : runCommand('winget', args, { timeoutMs: 300000 }, dependencies);

  return {
    attempted: true,
    command,
    stdout: install.stdout,
    stderr: install.stderr,
  };
}

function installTailscaleWithOfficialScript(
  options: { interactive: boolean },
  dependencies: TailscaleSetupDependencies,
): InstallAttempt {
  const command = 'curl -fsSL https://tailscale.com/install.sh | sh';
  if (!commandExists('curl', dependencies)) {
    return {
      attempted: false,
      command,
      stdout: '',
      stderr: '',
      reason: 'curl was not found.',
    };
  }

  const install = options.interactive
    ? runShellCommandInteractive(command, { timeoutMs: 300000 }, dependencies)
    : runShellCommand(command, { timeoutMs: 300000 }, dependencies);
  return {
    attempted: true,
    command,
    stdout: install.stdout,
    stderr: install.stderr,
  };
}

function buildTailscaleInstallError(installAttempt: InstallAttempt): string {
  const lines = [
    'Tailscale is required for cross-device remote setup, but Pane could not find the tailscale CLI after attempting setup.',
  ];

  if (installAttempt.command) {
    lines.push(`Install command: ${installAttempt.command}`);
  }
  if (installAttempt.reason) {
    lines.push(`Reason: ${installAttempt.reason}`);
  }
  if (installAttempt.attempted) {
    lines.push(`Install stdout: ${firstNonEmpty(installAttempt.stdout, '(empty)')}`);
    lines.push(`Install stderr: ${firstNonEmpty(installAttempt.stderr, '(empty)')}`);
  }

  lines.push('');
  lines.push(getTailscaleSetupInstructions());
  return lines.join('\n');
}

function isTailscaleServeDisabled(output: string): boolean {
  return output.toLowerCase().includes('serve is not enabled on your tailnet');
}

function isTailscaleServePermissionDenied(output: string): boolean {
  const normalized = output.toLowerCase();
  return normalized.includes('serve config denied')
    || normalized.includes('access denied');
}

function waitForTailscaleServeEnablement(output: string): boolean {
  console.error(`Tailscale Serve setup needs one-time tailnet enablement:\n${output.trim()}`);
  if (!process.stdin.isTTY) {
    return false;
  }

  process.stdout.write('\nEnable Tailscale Serve in the opened page, then press Enter to continue...');
  const buffer = Buffer.alloc(1);
  while (true) {
    try {
      const bytesRead = readSync(0, buffer, 0, 1, null);
      if (bytesRead === 0 || buffer[0] === 10 || buffer[0] === 13) {
        process.stdout.write('\n');
        return true;
      }
    } catch {
      process.stdout.write('\n');
      return false;
    }
  }
}

function commandExists(command: string, dependencies: TailscaleSetupDependencies): boolean {
  return commandExistsWithArgs(command, ['--version'], dependencies);
}

function commandExistsWithArgs(
  command: string | ResolvedCommand,
  args: string[],
  dependencies: TailscaleSetupDependencies,
): boolean {
  const result = runCommand(command, args, {}, dependencies);
  return result.ok;
}

function isWsl(): boolean {
  return Boolean(process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP);
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0]?.trim() ?? '';
}

function firstNonEmpty(...values: string[]): string {
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return '';
}

function quoteForPosix(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function quoteForWindows(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}
