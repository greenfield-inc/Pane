import http from 'http';
import net, { type LookupFunction } from 'net';
import { EventEmitter } from 'events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultRemoteDaemonConfig,
  type RemoteConnectionCheck,
  type RemotePaneConnectionProfile,
} from '../../../../shared/types/remoteDaemon';
import { hashRemoteDaemonToken } from '../auth';
import { PaneCommandRegistry } from '../commandRegistry';
import { PaneRemoteHttpApiServer } from '../httpApiServer';
import type { WorkspaceProbeResult } from '../../services/tailnetMachines';
import { RemotePaneClientController } from './remotePaneClient';
import { versionNotice, versionRow, type ConnectionCheckDependencies } from './connectionChecks';

const controllers: RemotePaneClientController[] = [];
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  // Disconnect first: a host stopped under a connected client keeps its busy connection open,
  // the client reconnects over it, and the stop never finishes.
  for (const controller of controllers.splice(0)) await controller.switchToLocalMode();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A resolver that knows no names, as this computer is for a ts.net host before Tailscale answers. */
const resolvesNothing: LookupFunction = (hostname, _options, callback) => {
  const error: NodeJS.ErrnoException = Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
  queueMicrotask(() => callback(error, '', 0));
};

const TOKEN = 'check-token';

/** A real host API on loopback that accepts TOKEN and reports `paneVersion` on ready. */
async function startHost(paneVersion?: string): Promise<string> {
  const config = createDefaultRemoteDaemonConfig();
  config.host.config = { ...config.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
  config.host.clients = [{ id: 'laptop', label: 'Laptop', createdAt: new Date(0).toISOString(), tokenHash: hashRemoteDaemonToken(TOKEN) }];
  const host = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), { getConfig: () => ({ remoteDaemon: config }) }, { paneVersion });
  await host.start();
  cleanups.push(() => host.stop());
  return `http://127.0.0.1:${host.getAddress()!.port}`;
}

async function startServer(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  // SAFETY: a server listening on a TCP port reports an AddressInfo.
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
}

/** A loopback port with nothing listening on it. */
async function closedPort(): Promise<string> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  // SAFETY: a server listening on a TCP port reports an AddressInfo.
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

function profile(baseUrl: string, overrides: Partial<RemotePaneConnectionProfile> = {}): RemotePaneConnectionProfile {
  return { id: 'devbox', label: 'devbox', baseUrl, token: TOKEN, transport: 'http+sse', ...overrides };
}

function createController(dependencies: Partial<ConnectionCheckDependencies> = {}) {
  const events: Array<{ name: string; properties: object }> = [];
  const configManager = Object.assign(new EventEmitter(), {
    getConfig: () => ({ remoteDaemon: createDefaultRemoteDaemonConfig() }),
  });
  const controller = new RemotePaneClientController();
  controller.initialize({
    // SAFETY: the controller reads only getConfig and config-updated events.
    configManager: configManager as never,
    rendererEventSink: { send() {} },
    analyticsManager: { track: (name, properties) => { events.push({ name, properties: properties ?? {} }); } },
    appVersion: '2.4.202',
    checkDependencies: { listSshHosts: async () => [], runSsh: async () => {}, ...dependencies },
    dnsLookup: resolvesNothing,
  });
  controllers.push(controller);
  return { controller, events };
}

function rowsOf(check: RemoteConnectionCheck | null | undefined) {
  return (check?.rows ?? []).map(({ stage, status, label, fix }) => ({ stage, status, label, fix: fix?.label }));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('Timed out waiting for test condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('connection checklist', () => {
  it('passes every stage against a host on the same version and closes once the workspace loads', async () => {
    const { controller } = createController();
    await controller.activateProfile(profile(await startHost('2.4.202')));
    await waitFor(() => controller.getConnectionState().check?.outcome === 'passed');
    const check = controller.getConnectionState().check;
    expect(rowsOf(check)).toEqual([
      { stage: 'reachable', status: 'passed', label: 'Host reachable', fix: undefined },
      { stage: 'running', status: 'passed', label: 'Pane daemon running', fix: undefined },
      { stage: 'signed-in', status: 'passed', label: 'Signed in', fix: undefined },
      { stage: 'version', status: 'passed', label: 'Versions match', fix: undefined },
      { stage: 'workspace', status: 'passed', label: 'Workspace loaded', fix: undefined },
    ]);
    expect(check?.rows[0].metric).toMatch(/^\d+ ms$/);
    expect(check?.rows[3].metric).toBe('2.4.202');
    expect(controller.getConnectionState().status).toBe('connected');
  });

  it('names a refused connection as the daemon not running, offers the command, and counts it once', async () => {
    const { controller, events } = createController();
    await expect(controller.activateProfile(profile(await closedPort()))).rejects.toThrow('Pane daemon not running on devbox.');
    const check = controller.getConnectionState().check;
    expect(check?.outcome).toBe('failed');
    expect(rowsOf(check)).toEqual([
      { stage: 'reachable', status: 'passed', label: 'Host reachable', fix: undefined },
      { stage: 'running', status: 'failed', label: 'Pane daemon not running on devbox', fix: 'Copy command' },
      { stage: 'signed-in', status: 'waiting', label: 'Signed in', fix: undefined },
      { stage: 'version', status: 'waiting', label: 'Versions match', fix: undefined },
      { stage: 'workspace', status: 'waiting', label: 'Workspace loaded', fix: undefined },
    ]);
    expect(check?.rows[1].fix?.command).toBe('npx --yes runpane@latest daemon repair --yes');
    expect(controller.getConnectionState().mode).toBe('local');
    expect(events.filter((event) => event.name === 'remote_pane_client_connection_failed')).toEqual([{
      name: 'remote_pane_client_connection_failed',
      properties: expect.objectContaining({ failure_stage: 'connection_check', failed_check: 'pane_not_running' }),
    }]);
  });

  it('reads a 502 from a proxy in front of the host as the daemon not running', async () => {
    const { controller } = createController();
    const proxy = await startServer((_request, response) => { response.writeHead(502); response.end(); });
    await expect(controller.activateProfile(profile(proxy))).rejects.toThrow('Pane daemon not running on devbox.');
  });

  // The health check gives a silent host its full 5 s (CONNECTION_CHECK_TIMEOUT_MS) before calling it
  // unreachable, so this test takes a constant 5 s; the bound is twice that.
  it('names a host that never answers as unreachable, with the address it tried', async () => {
    const { controller } = createController();
    const silent = await startServer(() => {});
    await expect(controller.activateProfile(profile(silent))).rejects.toThrow("Can't reach devbox.");
    const failed = controller.getConnectionState().check?.rows.find((row) => row.status === 'failed');
    expect(failed?.detail).toContain(new URL(silent).host);
    expect(failed?.fix).toBeUndefined();
  }, 10_000);

  it('names a rejected sign-in and offers to paste a new code', async () => {
    const { controller } = createController();
    await expect(controller.activateProfile(profile(await startHost('2.4.202'), { token: 'revoked' })))
      .rejects.toThrow("devbox rejected this computer's sign-in.");
    expect(controller.getConnectionState().check?.rows[2].fix).toEqual({ kind: 'paste-code', label: 'Paste new code' });
  });

  it('continues to the workspace on its own when the host runs an older Pane, and leaves a version notice', async () => {
    const { controller } = createController();
    await controller.activateProfile(profile(await startHost('2.4.190')));
    // `passed` is the outcome that closes the card without a click.
    await waitFor(() => controller.getConnectionState().check?.outcome === 'passed');
    const state = controller.getConnectionState();
    expect(rowsOf(state.check).slice(3)).toEqual([
      { stage: 'version', status: 'passed', label: 'devbox runs an older Pane', fix: undefined },
      { stage: 'workspace', status: 'passed', label: 'Workspace loaded', fix: undefined },
    ]);
    expect(state.check?.rows[3].metric).toBe('2.4.190');
    expect(state.status).toBe('connected');
    expect(state.versionNotice).toEqual({ older: 'host', hostVersion: '2.4.190', appVersion: '2.4.202' });
  });

  it('continues on its own for a host too old to report its version', async () => {
    const { controller } = createController();
    await controller.activateProfile(profile(await startHost()));
    await waitFor(() => controller.getConnectionState().check?.outcome === 'passed');
    expect(controller.getConnectionState().check?.rows[3]).toMatchObject({ status: 'passed', label: 'devbox runs an older Pane', metric: 'version unknown' });
    expect(controller.getConnectionState().versionNotice).toEqual({ older: 'host', hostVersion: null, appVersion: '2.4.202' });
  });

  it('drops the version notice when the window goes back to this computer', async () => {
    const { controller } = createController();
    await controller.activateProfile(profile(await startHost('2.4.190')));
    await waitFor(() => controller.getConnectionState().status === 'connected');
    expect(controller.getConnectionState().versionNotice).not.toBeNull();
    await controller.switchToLocalMode();
    expect(controller.getConnectionState().versionNotice).toBeNull();
  });

  it('closes the card of a failed switch when the connected host is chosen again', async () => {
    const { controller } = createController();
    const connected = profile(await startHost('2.4.202'));
    await controller.activateProfile(connected);
    await waitFor(() => controller.getConnectionState().check?.outcome === 'passed');
    await expect(controller.activateProfile(profile(await closedPort(), { id: 'other', label: 'other' }))).rejects.toThrow();
    expect(controller.getConnectionState()).toMatchObject({ status: 'connected', activeProfileId: 'devbox', check: { profileId: 'other', outcome: 'failed' } });
    await controller.activateProfile(connected);
    expect(controller.getConnectionState().check).toBeNull();
  });

  it('continues on its own when the host is newer, and says this Pane is the older one', async () => {
    const { controller } = createController();
    await controller.activateProfile(profile(await startHost('2.4.210')));
    await waitFor(() => controller.getConnectionState().check?.outcome === 'passed');
    expect(controller.getConnectionState().check?.rows[3]).toMatchObject({ status: 'passed', label: 'This Pane is older than devbox', metric: '2.4.210' });
    expect(controller.getConnectionState().versionNotice).toEqual({ older: 'app', hostVersion: '2.4.210', appVersion: '2.4.202' });
  });

  it('starts the daemon over the one matching SSH host, and falls back to the command when ssh fails', async () => {
    const ran: string[][] = [];
    let sshFails = false;
    const { controller } = createController({
      listSshHosts: async () => ['devbox', 'other'],
      runSsh: async (alias, command) => {
        ran.push([alias, command]);
        if (sshFails) throw new Error('Permission denied (publickey).');
      },
    });
    // A Tailscale name whose lookup falls back to the saved Tailscale IP, here loopback.
    const port = new URL(await closedPort()).port;
    const target = profile(`http://devbox.tail1.ts.net:${port}`, { tunnel: { kind: 'tailscale', selected: true, tailscaleIp: '127.0.0.1' } });
    await expect(controller.activateProfile(target)).rejects.toThrow('Pane daemon not running on devbox.');
    const check = controller.getConnectionState().check;
    const running = check?.rows.find((row) => row.stage === 'running');
    expect(running?.fix).toEqual({ kind: 'run-on-host', label: 'Start it', command: 'npx --yes runpane@latest daemon repair --yes' });
    sshFails = true;
    expect(await controller.runCheckFix(check!.id, 'running')).toBeNull();
    expect(ran).toEqual([['devbox', 'npx --yes runpane@latest daemon repair --yes']]);
    expect(controller.getConnectionState().check?.rows.find((row) => row.stage === 'running')).toMatchObject({
      status: 'failed',
      fix: { kind: 'copy-command', label: 'Copy command', command: 'npx --yes runpane@latest daemon repair --yes' },
      detail: expect.stringContaining('ssh devbox failed: Permission denied (publickey).'),
    });
  });
});

describe('version rule', () => {
  const devbox = profile('http://devbox.test');

  it('has no notice for the same version, whatever the prefix or prerelease suffix', () => {
    expect(versionNotice('2.4.262', '2.4.262')).toBeNull();
    expect(versionNotice('v2.4.262', '2.4.262-beta.1')).toBeNull();
  });

  it('names the older side for a patch, minor or major difference, comparing numbers and not text', () => {
    expect(versionNotice('2.4.256', '2.4.262')).toEqual({ older: 'host', hostVersion: '2.4.256', appVersion: '2.4.262' });
    expect(versionNotice('2.4.262', '2.4.256')).toEqual({ older: 'app', hostVersion: '2.4.262', appVersion: '2.4.256' });
    expect(versionNotice('2.4.9', '2.4.10')?.older).toBe('host');
    expect(versionNotice('3.0.0', '2.9.9')?.older).toBe('app');
    expect(versionNotice(null, '2.4.262')).toEqual({ older: 'host', hostVersion: null, appVersion: '2.4.262' });
  });

  it('never makes a row that fails or offers a button, so no difference can hold the card', () => {
    for (const hostVersion of ['2.4.262', '2.4.256', '2.5.0', '1.0.0', null]) {
      const row = versionRow(devbox, versionNotice(hostVersion, '2.4.262'), '2.4.262');
      expect(row.status).toBe('passed');
      expect(row.fix).toBeUndefined();
    }
  });
});

describe('skipping the checklist for a host this window just used', () => {
  /** Every checklist this controller shows from now on, by outcome as it changes. */
  function shownChecks(controller: RemotePaneClientController): string[] {
    const shown: string[] = [];
    controller.on('state-changed', (state: { check?: RemoteConnectionCheck | null }) => {
      if (state.check && shown.at(-1) !== state.check.outcome) shown.push(state.check.outcome);
    });
    return shown;
  }

  it('dials a host it left a moment ago without running the checks again', async () => {
    const { controller } = createController();
    const devbox = profile(await startHost('2.4.202'));
    await controller.activateProfile(devbox);
    await waitFor(() => controller.getConnectionState().status === 'connected');
    await controller.switchToLocalMode();
    const shown = shownChecks(controller);
    await controller.activateProfile(devbox);
    await waitFor(() => controller.getConnectionState().status === 'connected');
    expect(shown).toEqual([]);
    expect(controller.getConnectionState().check).toBeNull();
  });

  it('runs the checks again once ten minutes have passed since it was connected', async () => {
    const { controller } = createController();
    const devbox = profile(await startHost('2.4.202'));
    await controller.activateProfile(devbox);
    await waitFor(() => controller.getConnectionState().status === 'connected');
    await controller.switchToLocalMode();
    const shown = shownChecks(controller);
    // Only the clock is faked: the host and the connection run on real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1_000);
    await controller.activateProfile(devbox);
    await waitFor(() => controller.getConnectionState().check?.outcome === 'passed');
    expect(shown).toEqual(['running', 'passed']);
  });

  it('never skips the checks of a host it has not connected to, or of a recheck', async () => {
    const { controller } = createController();
    const devbox = profile(await startHost('2.4.202'));
    const shown = shownChecks(controller);
    await controller.activateProfile(devbox);
    await waitFor(() => controller.getConnectionState().check?.outcome === 'passed');
    await controller.activateProfile(devbox, { recheck: true });
    await waitFor(() => shown.length === 4);
    expect(shown).toEqual(['running', 'passed', 'running', 'passed']);
  });

  it('falls back to the checklist, naming the stage, when the host it just left no longer answers', async () => {
    const config = createDefaultRemoteDaemonConfig();
    config.host.config = { ...config.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
    config.host.clients = [{ id: 'laptop', label: 'Laptop', createdAt: new Date(0).toISOString(), tokenHash: hashRemoteDaemonToken(TOKEN) }];
    const host = new PaneRemoteHttpApiServer(new PaneCommandRegistry(), { getConfig: () => ({ remoteDaemon: config }) }, { paneVersion: '2.4.202' });
    await host.start();
    const { controller } = createController();
    const devbox = profile(`http://127.0.0.1:${host.getAddress()!.port}`);
    await controller.activateProfile(devbox);
    await waitFor(() => controller.getConnectionState().status === 'connected');
    await controller.switchToLocalMode();
    await host.stop();
    await expect(controller.activateProfile(devbox)).rejects.toThrow();
    // The dial failed, so the checks run after all and the card names the stage.
    await waitFor(() => controller.getConnectionState().check?.outcome === 'failed');
    expect(controller.getConnectionState().check).toMatchObject({ profileId: 'devbox' });
    expect(controller.getConnectionState().check?.rows.find((row) => row.status === 'failed')).toMatchObject({ stage: 'running', label: 'Pane daemon not running on devbox' });
  });
});

describe('connection checklist for a machine on the tailnet', () => {
  const tailnetProfile = profile('https://devbox.tail1.ts.net:8443', { token: '', tailnetMachine: 'devbox', tailnetDomain: 'tail1.ts.net' });
  const status = (backend: string, peer: { online: boolean; os?: string }) => JSON.stringify({
    BackendState: backend,
    MagicDNSSuffix: 'tail1.ts.net',
    CurrentTailnet: { Name: 'example.org' },
    Self: { DNSName: 'laptop.tail1.ts.net.', UserID: 1, OS: 'macOS', Online: true, TailscaleIPs: ['100.64.0.1'] },
    Peer: { a: { DNSName: 'devbox.tail1.ts.net.', UserID: 1, OS: peer.os ?? 'linux', Online: peer.online, TailscaleIPs: ['100.64.0.2'] } },
    User: { 1: { LoginName: 'me@example.org' } },
  });
  const checkWith = async (statusJson: string | null, probe: WorkspaceProbeResult, ssh: string[] = []) => {
    const { controller } = createController({
      readTailscaleStatus: async () => statusJson,
      probeWorkspace: async () => probe,
      listSshHosts: async () => ssh,
    });
    await expect(controller.activateProfile(tailnetProfile)).rejects.toThrow();
    return controller.getConnectionState().check?.rows.find((row) => row.status === 'failed');
  };

  it('starts with Tailscale on this computer', async () => {
    expect(await checkWith(JSON.stringify({ BackendState: 'NeedsLogin' }), { kind: 'unreachable' })).toMatchObject({
      stage: 'tailscale', label: 'Tailscale is signed out on this computer', fix: { kind: 'open-tailscale' },
    });
    expect(await checkWith(null, { kind: 'unreachable' })).toMatchObject({
      stage: 'tailscale', label: 'Tailscale is not installed on this computer', fix: { kind: 'download-tailscale' },
    });
  });

  it('names an offline machine, a closed Pane, a password and an owner-only machine', async () => {
    expect(await checkWith(status('Running', { online: false }), { kind: 'unreachable' }))
      .toMatchObject({ stage: 'reachable', label: 'devbox is offline on Tailscale' });
    expect(await checkWith(status('Running', { online: true }), { kind: 'unreachable' }))
      .toMatchObject({ stage: 'running', label: 'Pane is not open on devbox', detail: 'Open Pane on devbox, then retry.' });
    expect(await checkWith(status('Running', { online: true }), { kind: 'password-required' }))
      .toMatchObject({ stage: 'signed-in', label: 'devbox needs a password', fix: { kind: 'enter-password' } });
    expect(await checkWith(status('Running', { online: true }), { kind: 'refused' }))
      .toMatchObject({ stage: 'signed-in', label: "Only devbox's owner can connect", detail: 'Ask them to allow everyone on the tailnet.' });
  });

  it('opens Pane on a Mac over its SSH host', async () => {
    expect(await checkWith(status('Running', { online: true, os: 'macOS' }), { kind: 'unreachable' }, ['devbox']))
      .toMatchObject({ stage: 'running', fix: { kind: 'run-on-host', label: 'Start it', command: 'open -a Pane' } });
  });
});
