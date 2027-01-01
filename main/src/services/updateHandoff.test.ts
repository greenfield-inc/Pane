import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { PaneDaemonServer } from '../daemon/server';
import { PaneError } from '../../../shared/paneError';
import { main } from '../../../packages/runpane/src/cli';
import { runUpdateHelper } from '../../../packages/runpane/src/update';
import { writeUpdateJson } from '../../../packages/runpane/src/updateOperation';

// Drives `runpane update` through the CLI entry point against a real daemon
// socket, for hosts where the independent update refuses to start.
let root: string;
let paneDir: string;
let server: PaneDaemonServer | null;
let output: string[];
const inApp = vi.fn();
const checkpoint = vi.fn();
const electronVersion = Object.getOwnPropertyDescriptor(process.versions, 'electron');
const argv1 = process.argv[1];
let runningVersion: string;
let working: number;
/** False for a Pane whose built-in updater stops agents without asking. */
let asksToStopAgents: boolean;

function host(executable: string) {
  return { protocol: 1, machine: os.hostname(), bootId: 'boot', pid: process.pid, executable, version: runningVersion, paneDir, userData: path.join(root, 'profile'), packaged: true, remoteEnabled: false, remoteHealthy: true, endpointFingerprint: 'fingerprint', active: working, idle: 0, blocked: 0, asksToStopAgents: asksToStopAgents || undefined };
}

async function startDesktop({ inAppUpdate = true, updateHost = true, executable = path.join(root, 'Pane.app/Contents/MacOS/Pane'), linuxUpdateMode = '' } = {}) {
  const registry = new PaneCommandRegistry();
  if (updateHost) registry.register('runpane:update:host', () => ({ ...host(executable), linuxUpdateMode: linuxUpdateMode || undefined }));
  if (inAppUpdate) registry.register('runpane:update:in-app', request => inApp(request));
  registry.register('runpane:update:checkpoint', () => checkpoint());
  server = new PaneDaemonServer(registry, paneDir);
  await server.start();
}

/** The Electron-hosted managed CLI, as Pane's terminal shim runs it. */
function runAsManagedCli(pathDirectory: string) {
  Object.defineProperty(process.versions, 'electron', { value: '43.8.3', configurable: true });
  fs.mkdirSync(path.join(paneDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(paneDir, 'bin/runpane.cjs'), '');
  fs.writeFileSync(path.join(paneDir, 'bin/runpane'), '#!/bin/sh\n# pane-managed-runpane-shim v1\n');
  process.argv[1] = path.join(paneDir, 'bin/runpane.cjs');
  vi.stubEnv('PATH', pathDirectory);
}

const update = (...args: string[]) => main(['update', '--json', '--pane-dir', paneDir, ...args]);
const printed = () => {
  // Background work shares this worker's console. Parse complete log entries as
  // JSON documents instead of joining unrelated diagnostics into the CLI result.
  const documents = output.flatMap(line => {
    try {
      const parsed = JSON.parse(line);
      return parsed !== null && Object.getPrototypeOf(parsed) === Object.prototype ? [parsed] : [];
    } catch {
      return [];
    }
  });
  expect(documents, `expected one JSON result in console output:\n${output.join('\n')}`).toHaveLength(1);
  return documents[0]!;
};

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-update-handoff-')));
  paneDir = path.join(root, 'pane');
  fs.mkdirSync(paneDir);
  server = null;
  output = [];
  runningVersion = '2.4.201';
  working = 0;
  asksToStopAgents = true;
  // The helper's tests end here, before it stops anything.
  checkpoint.mockReset().mockImplementation(() => { throw new PaneError('ERR_TEST_END', 'reached the checkpoint', ''); });
  inApp.mockReset().mockReturnValue({ state: 'installing', fromVersion: '2.4.201', version: '2.4.202' });
  vi.stubEnv('RUNPANE_TELEMETRY_DISABLED', '1');
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    // An earlier file's timer can still log in this worker ("[ArchiveProgressManager] …"); the CLI prints no such line.
    if (!/^\[[A-Za-z]+\] /.test(line)) output.push(line);
  });
});

afterEach(async () => {
  await server?.stop();
  if (electronVersion) Object.defineProperty(process.versions, 'electron', electronVersion);
  else Reflect.deleteProperty(process.versions, 'electron');
  process.argv[1] = argv1;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform !== 'linux')('Linux update targets', () => {
  beforeEach(() => {
    vi.stubEnv('HOME', root);
    vi.stubEnv('PANE_DIR', path.join(root, '.pane'));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected release request')));
  });

  it.each(['.pane_remote', 'custom daemon'])(
    'keeps the service in %s when the desktop socket is missing',
    async directory => {
      paneDir = path.join(root, directory);
      const launcher = path.join(paneDir, 'remote-daemon/start.sh');
      fs.mkdirSync(path.dirname(launcher), { recursive: true });
      fs.writeFileSync(launcher, `exec /opt/Pane/pane --daemon-headless --pane-dir "${paneDir}"\n`);
      if (directory !== '.pane_remote') {
        const unit = path.join(root, '.config/systemd/user/pane-remote-daemon.service');
        fs.mkdirSync(path.dirname(unit), { recursive: true });
        fs.writeFileSync(unit, `[Service]\nEnvironment="PANE_DIR=${paneDir}"\nExecStart="${launcher}"\n`);
      }
      await startDesktop({ executable: '/opt/Pane/pane' });
      runAsManagedCli(path.join(root, 'empty'));
      await expect(main(['update'])).rejects.toMatchObject({
        code: 'ERR_UPDATE_HOST_UNSUPPORTED', next: expect.stringContaining('systemctl --user restart pane-remote-daemon.service'),
      });
      await expect(update('--yes')).rejects.toMatchObject({ code: 'ERR_UPDATE_HOST_UNSUPPORTED' });
      expect(fetch).not.toHaveBeenCalled();
      expect(inApp).not.toHaveBeenCalled();
      expect(fs.readFileSync(launcher, 'utf8')).toContain(`--pane-dir "${paneDir}"`);
      expect(fs.existsSync(path.join(root, '.local/bin/pane'))).toBe(false);
    },
  );

  it('protects an older AppImage daemon with no service, launcher or reported launch mode', async () => {
    paneDir = path.join(root, '.pane_remote');
    await startDesktop({ executable: path.join(root, 'Pane.AppImage') });
    await expect(main(['update', '--pane-only'])).rejects.toMatchObject({ code: 'ERR_UPDATE_HOST_UNSUPPORTED' });
    await expect(update('--pane-only', '--yes')).rejects.toMatchObject({ code: 'ERR_UPDATE_HOST_UNSUPPORTED' });
    expect(fetch).not.toHaveBeenCalled();
    expect(inApp).not.toHaveBeenCalled();
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it('respects the headless launch mode in a custom data directory', async () => {
    await startDesktop({ executable: path.join(root, 'Pane.AppImage'), linuxUpdateMode: 'headless' });
    await expect(update('--pane-only', '--yes')).rejects.toMatchObject({ code: 'ERR_UPDATE_HOST_UNSUPPORTED' });
    expect(inApp).not.toHaveBeenCalled();
  });

  it('refuses a running .deb before handoff or shutdown, even with --yes', async () => {
    await startDesktop({ executable: '/opt/Pane/pane' });
    for (const args of [['--pane-only', '--dry-run'], ['--pane-only']]) {
      await expect(update(...args)).rejects.toMatchObject({
        code: 'ERR_UPDATE_HOST_UNSUPPORTED', next: expect.stringContaining('sudo apt install'),
      });
    }
    runAsManagedCli(path.join(root, 'empty'));
    await expect(update('--yes')).rejects.toMatchObject({ code: 'ERR_UPDATE_HOST_UNSUPPORTED' });
    expect(fetch).not.toHaveBeenCalled();
    expect(inApp).not.toHaveBeenCalled();
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it('hands the running desktop AppImage to its updater even when a separate daemon exists', async () => {
    fs.mkdirSync(path.join(root, '.pane_remote/remote-daemon'), { recursive: true });
    fs.writeFileSync(path.join(root, '.pane_remote/remote-daemon/start.sh'), '');
    await startDesktop({ executable: path.join(root, '.local/bin/pane') });
    runAsManagedCli(path.join(root, 'empty'));
    expect(await update('--yes')).toBe(0);
    expect(inApp).toHaveBeenCalledOnce();
    expect(printed()).toMatchObject({ mode: 'in-app', phase: 'installing' });
  });
});

describe('runpane update hands off to the in-app updater', () => {
  it('installs through the running desktop when no standalone Node is available', async () => {
    await startDesktop();
    runAsManagedCli(path.join(root, 'empty'));
    expect(await update()).toBe(0);
    expect(inApp).toHaveBeenCalledOnce();
    expect(printed()).toMatchObject({
      mode: 'in-app', phase: 'installing', fromVersion: '2.4.201', version: '2.4.202', cliUpdated: true,
      independentRefusal: { code: 'ERR_UPDATE_PREFLIGHT', message: expect.stringContaining('No independent Node runtime') },
    });
  });

  it.skipIf(process.platform === 'win32')('installs through the running desktop when standalone Node is too old', async () => {
    await startDesktop();
    const bin = path.join(root, 'old-node');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\necho 20.18.0\n', { mode: 0o755 });
    runAsManagedCli(bin);
    expect(await update()).toBe(0);
    expect(printed()).toMatchObject({ mode: 'in-app', phase: 'installing', independentRefusal: { code: 'ERR_NODE_RUNTIME' } });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('installs through the running desktop when the installation is not writable', async () => {
    const executable = path.join(root, 'Pane.app/Contents/MacOS/Pane');
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(executable, '', { mode: 0o555 });
    await startDesktop({ executable });
    expect(await update('--pane-only')).toBe(0);
    // This test process is not Pane's managed CLI, so the app update leaves it as it was.
    expect(printed()).toMatchObject({ mode: 'in-app', phase: 'installing', cliUpdated: false, independentRefusal: { code: 'EACCES' } });
    expect(printed().next).not.toContain('This CLI was not updated');
  });

  it('says when this CLI is a separate installation the desktop update leaves behind', async () => {
    await startDesktop();
    Object.defineProperty(process.versions, 'electron', { value: '43.8.3', configurable: true });
    vi.stubEnv('PATH', path.join(root, 'empty'));
    expect(await update()).toBe(0);
    expect(printed()).toMatchObject({ cliUpdated: false, next: expect.stringContaining('npm install --global runpane@latest') });
  });

  it('with --wait, returns only after Pane relaunches on the new version', async () => {
    inApp.mockImplementation(() => {
      setTimeout(() => {
        runningVersion = '2.4.202';
        // A completed archive in an earlier file can still log in this shared worker.
        console.log('[ArchiveProgressManager] Emitting progress:', { tasks: 0, activeCount: 0, totalCount: 0 });
      }, 500);
      return { state: 'installing', fromVersion: '2.4.201', version: '2.4.202' };
    });
    await startDesktop();
    runAsManagedCli(path.join(root, 'empty'));
    expect(await update('--wait')).toBe(0);
    expect(runningVersion).toBe('2.4.202');
    expect(printed()).toMatchObject({ mode: 'in-app', phase: 'complete', version: '2.4.202', cliUpdated: true, next: 'Pane 2.4.202 is running.' });
  });

  it('reports a pip CLI delegating through the managed engine as not updated', async () => {
    await startDesktop();
    runAsManagedCli(path.join(root, 'empty'));
    vi.stubEnv('PANE_UPDATE_PYTHON', '/usr/bin/python3');
    vi.stubEnv('PANE_UPDATE_PYTHON_ENTRYPOINT', path.join(root, 'site-packages/runpane/cli.py'));
    expect(await update()).toBe(0);
    expect(printed()).toMatchObject({ cliUpdated: false, next: expect.stringContaining('pip install --upgrade runpane') });
    output = [];
    expect(await update('--pane-only')).toBe(0);
    expect(printed()).toMatchObject({ cliUpdated: false });
  });

  it('reports a current desktop without restarting it', async () => {
    inApp.mockReturnValue({ state: 'current', fromVersion: '2.4.202', version: '2.4.202' });
    await startDesktop();
    runAsManagedCli(path.join(root, 'empty'));
    expect(await update()).toBe(0);
    expect(printed()).toMatchObject({ phase: 'current', cliUpdated: false, next: 'Pane 2.4.202 is the latest release.' });
  });

  it('tells the desktop whether the person said yes', async () => {
    working = 2;
    await startDesktop();
    runAsManagedCli(path.join(root, 'empty'));
    await update();
    await update('--yes');
    expect(inApp.mock.calls).toEqual([[{ yes: false }], [{ yes: true }]]);
  });

  it('asks for a desktop too old to ask before it stops agents', async () => {
    asksToStopAgents = false;
    working = 2;
    await startDesktop();
    runAsManagedCli(path.join(root, 'empty'));
    await expect(update()).rejects.toMatchObject({ code: 'ERR_UPDATE_STOPS_AGENTS', message: expect.stringContaining('2 agents'), next: expect.stringContaining('--yes') });
    expect(inApp).not.toHaveBeenCalled();
    expect(await update('--yes')).toBe(0);
    working = 0;
    expect(await update()).toBe(0);
    expect(inApp).toHaveBeenCalledTimes(2);
  });

  it('falls through to reinstalling the release when the desktop is not running', async () => {
    runAsManagedCli(path.join(root, 'empty'));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled in test')));
    await expect(update()).rejects.toThrow('network disabled in test');
    expect(output.join('\n')).toContain('Pane is not running on this machine, so runpane installs the release');
  });

  it('points a desktop older than the handoff at its Settings Update button', async () => {
    await startDesktop({ inAppUpdate: false });
    runAsManagedCli(path.join(root, 'empty'));
    await expect(update()).rejects.toMatchObject({ code: 'ERR_UPDATE_IN_APP_UNAVAILABLE', next: expect.stringContaining('Settings') });
  });

  it('tells a desktop older than runpane update how to get it, instead of to run runpane update', async () => {
    await startDesktop({ inAppUpdate: false, updateHost: false });
    const tooOld = {
      code: 'ERR_UPDATE_HOST_UNSUPPORTED',
      message: expect.stringContaining('The running Pane is older than runpane update'),
      next: expect.stringContaining('runpane install client'),
    };
    // The independent update reaches the host lookup, so preflight reports it, pinned or not.
    for (const args of [['--pane-only'], ['--pane-only', '--dry-run'], ['--pane-only', '--version', '2.4.190']]) {
      const failure = update(...args);
      await expect(failure).rejects.toMatchObject(tooOld);
      await expect(failure).rejects.not.toMatchObject({ next: expect.stringContaining('Update Pane with `runpane update`') });
    }
    // The managed CLI without standalone Node is refused before the host lookup, then the fallback asks.
    runAsManagedCli(path.join(root, 'empty'));
    await expect(update()).rejects.toMatchObject(tooOld);
    expect(inApp).not.toHaveBeenCalled();
  });

  it('relays a desktop that cannot install updates itself', async () => {
    inApp.mockImplementation(() => { throw new PaneError('ERR_UPDATE_IN_APP_UNAVAILABLE', 'In-app update is unsupported in a development build. Nothing was changed.', 'Use a packaged Pane installation.'); });
    await startDesktop();
    runAsManagedCli(path.join(root, 'empty'));
    await expect(update()).rejects.toMatchObject({
      code: 'ERR_UPDATE_IN_APP_UNAVAILABLE', next: 'Use a packaged Pane installation.',
      message: expect.stringContaining('The independent update had already refused this host: No independent Node runtime is available'),
    });
  });

  it('keeps reporting the refusal for requests the in-app updater cannot honor', async () => {
    await startDesktop();
    runAsManagedCli(path.join(root, 'empty'));
    await expect(update('--version', '2.4.190')).rejects.toMatchObject({ code: 'ERR_UPDATE_PREFLIGHT' });
    await expect(update('--cli-only')).rejects.toMatchObject({ code: 'ERR_UPDATE_PREFLIGHT' });
    await expect(update('--pane-path', path.join(root, 'elsewhere'))).rejects.toMatchObject({ code: 'ERR_UPDATE_PREFLIGHT' });
    expect(inApp).not.toHaveBeenCalled();
  });
});

// Real preflight: standalone Node runs Pane's managed CLI beside a writable app. An update already holds
// this Pane's lock, so one that gets that far answers with that operation and starts nothing.
describe.skipIf(process.platform === 'win32')('runpane update when it can run the independent update', () => {
  const updates = () => path.join(paneDir, 'updates');
  const scopes = () => fs.readdirSync(updates()).filter(name => !name.startsWith('.') && name !== 'running')
    .map(id => JSON.parse(fs.readFileSync(path.join(updates(), id, 'status.json'), 'utf8')).scope);

  async function startInstalled({ pane, cli = pane, latest, agents }: { pane: string; cli?: string; latest: string; agents: number }) {
    runningVersion = pane;
    working = agents;
    const executable = process.platform === 'darwin' ? path.join(root, 'Pane.app/Contents/MacOS/Pane') : path.join(root, 'Pane.AppImage');
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(executable, '', { mode: 0o755 });
    fs.mkdirSync(path.join(root, 'profile'));
    await startDesktop({ executable });
    fs.mkdirSync(path.join(paneDir, 'bin'));
    fs.writeFileSync(path.join(paneDir, 'bin/runpane.cjs'), '');
    fs.writeFileSync(path.join(paneDir, 'bin/runpane'), '#!/bin/sh\n# pane-managed-runpane-shim v1\n');
    process.argv[1] = path.join(paneDir, 'bin/runpane.cjs');
    // Linux asks systemctl whether this login has a supervisor; a CI runner has none.
    fs.mkdirSync(path.join(root, 'tools'));
    fs.writeFileSync(path.join(root, 'tools/systemctl'), '#!/bin/sh\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${path.join(root, 'tools')}${path.delimiter}${process.env.PATH}`);
    vi.stubEnv('RUNPANE_BUNDLED_VERSION', cli);
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => Response.json({ tag_name: `v${latest}`, name: '', body: '', html_url: '', published_at: '', prerelease: false, draft: false })));
    const statusFile = path.join(updates(), 'running/status.json');
    writeUpdateJson(statusFile, { id: 'running', host: 'here', scope: 'both', version: latest, phase: 'stage', completed: [], helperPid: process.pid, updatedAt: '2026-12-23T08:00:00.000Z', appUpdated: false, cliUpdated: false, hostReachable: false, restored: [] });
    writeUpdateJson(path.join(updates(), '.operation-lock/owner.json'), { id: 'running', statusFile });
  }

  it.each(['2.4.202', '2.4.203'])('leaves Pane %s and its agents running when 2.4.202 is the latest release', async pane => {
    await startInstalled({ pane, latest: '2.4.202', agents: 3 });
    expect(await update()).toBe(0);
    expect(printed()).toMatchObject({ phase: 'current', version: pane, cliUpdated: false, next: expect.stringContaining('older npm runpane with `runpane doctor --fix`') });
    expect(scopes()).toEqual([]);
  });

  it('updates only an older command when Pane is current, without asking about agents', async () => {
    await startInstalled({ pane: '2.4.202', cli: '2.4.200', latest: '2.4.202', agents: 3 });
    await update();
    expect(printed()).toMatchObject({ id: 'running' });
    expect(scopes()).toEqual(['cli']);
  });

  it('says how many agents a newer release would stop, and updates only after --yes', async () => {
    await startInstalled({ pane: '2.4.201', latest: '2.4.202', agents: 3 });
    await expect(update()).rejects.toMatchObject({ code: 'ERR_UPDATE_STOPS_AGENTS', message: expect.stringContaining('3 agents'), next: expect.stringContaining('--yes') });
    await expect(update('--version', '2.4.202')).rejects.toMatchObject({ code: 'ERR_UPDATE_STOPS_AGENTS' });
    expect(scopes()).toEqual([]);
    await update('--yes');
    expect(scopes()).toEqual(['both']);
  });

  it('stops before Pane does when an agent started during the download', async () => {
    await startInstalled({ pane: '2.4.201', latest: '2.4.202', agents: 1 });
    const executable = fs.readdirSync(root).includes('Pane.AppImage') ? path.join(root, 'Pane.AppImage') : path.join(root, 'Pane.app/Contents/MacOS/Pane');
    const run = async (id: string, yes: boolean, setupPid?: number) => {
      const directory = path.join(updates(), id);
      writeUpdateJson(path.join(directory, 'status.json'), { id, host: 'here', scope: 'pane', version: '2.4.202', phase: 'accepted', completed: [], setupPid, updatedAt: '2026-12-24T08:00:00.000Z', appUpdated: false, cliUpdated: false, hostReachable: false, restored: [] });
      writeUpdateJson(path.join(directory, 'preflight.json'), { machine: os.hostname(), paneDir, scope: 'pane', requestedVersion: 'latest', host: { ...host(executable), active: 0 }, cli: null, runtimeSource: process.execPath, lockDirectory: path.join(updates(), '.operation-lock'), additionalLockDirectories: [], limitations: [], yes });
      writeUpdateJson(path.join(directory, 'staged.json'), { app: { version: '2.4.202', artifact: 'artifact', installPath: executable, backupPath: 'backup', sha256: 'hash' }, cli: null });
      expect(await runUpdateHelper(directory)).toBe(1);
      return JSON.parse(fs.readFileSync(path.join(directory, 'status.json'), 'utf8'));
    };
    expect(await run('unasked', false)).toMatchObject({ phase: 'failed', completed: ['stage'], error: expect.stringMatching(/1 agent that is.*--yes/) });
    expect(checkpoint).not.toHaveBeenCalled();
    expect(await run('agreed', true)).toMatchObject({ phase: 'failed', error: expect.stringContaining('reached the checkpoint') });
    // One that starts while the update waits for its caller to end counts too.
    working = 0;
    checkpoint.mockClear();
    const caller = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300)']);
    caller.on('exit', () => { working = 1; });
    expect(await run('waited', false, caller.pid)).toMatchObject({ phase: 'failed', error: expect.stringMatching(/1 agent that is/) });
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it('updates without asking when no agent is working', async () => {
    await startInstalled({ pane: '2.4.201', latest: '2.4.202', agents: 0 });
    await update();
    expect(scopes()).toEqual(['both']);
  });
});
