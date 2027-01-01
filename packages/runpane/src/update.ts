import { assertUpdateCapacity, copyUpdateSnapshot } from './updateCapacity';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { ParsedArgs } from './commands';
import { boundary, decodeBoundary } from './boundaryDecoder';
import { fetchRelease } from './releases';
import { compareVersions } from './version';
import { invokeDaemon, PaneDaemonClientError, resolvePaneDirectory } from './daemonClient';
import { describeFailure, RunpaneError, type RunpaneFailure } from './errors';
import { assertUpdateOptions, preflightUpdate, readUpdateHost, UPDATE_HOST_UNSUPPORTED, updateHostSchema, type UpdateHost, type UpdatePreflight } from './updatePreflight';
import { stageUpdateRuntime } from './updateRuntime';
import { checkUpdateSupervisor, startUpdateSupervisor, removeUpdateSupervisor } from './updateSupervisor';
import { assertUpdateQuiescence, claimUpdateLock, releaseUpdateLock, executeUpdate, readUpdateJournal, updateEnded, updateLockReleasable, UPDATE_ID_PATTERN, UPDATE_STOPS_AGENTS, updateStopsAgents, waitForUpdateCaller, writeUpdateJson } from './updateOperation';
import { activateManagedCli, runNpm, stageCliPackage, stageUpdateCode, type StagedCli } from './updatePackage';
import { identifyPythonCli, stagePythonCli, installPythonCli } from './updatePython';
import { stageApp, installStagedApp, type StagedApp } from './updateArtifacts';
import { pruneReplacedUpdates } from './updateRetention';

const preflightSchema = boundary.object({
  machine: boundary.nonEmptyString, paneDir: boundary.nonEmptyString,
  scope: boundary.enumeration('both', 'pane', 'cli'), requestedVersion: boundary.nonEmptyString,
  host: boundary.nullable(updateHostSchema),
  cli: boundary.nullable(boundary.object({ owner: boundary.enumeration('managed', 'npm', 'pip'), entrypoint: boundary.nonEmptyString, version: boundary.nonEmptyString, prefix: boundary.nonEmptyString, packageManager: boundary.optional(boundary.nonEmptyString), pipUser: boundary.optional(boundary.boolean) })),
  disableOsIntegration: boundary.optional(boundary.boolean),
  npmSource: boundary.optional(boundary.nonEmptyString),
  snapshotSkipped: boundary.optional(boundary.array(boundary.string)),
  runtimeSource: boundary.nonEmptyString, lockDirectory: boundary.nonEmptyString, additionalLockDirectories: boundary.array(boundary.nonEmptyString),
  limitations: boundary.array(boundary.string),
  yes: boundary.optional(boundary.boolean),
});
const stagedSchema = boundary.object({
  app: boundary.nullable(boundary.object({ version: boundary.string, artifact: boundary.string, installPath: boundary.string, backupPath: boundary.string, sha256: boundary.string })),
  cli: boundary.nullable(boundary.object({ version: boundary.string, archive: boundary.string, packageRoot: boundary.string })),
  npm: boundary.optional(boundary.string),
});
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
function operationDirectory(paneDir: string, id: string): string {
  if (!UPDATE_ID_PATTERN.test(id)) throw new RunpaneError('ERR_UPDATE_ID', 'Invalid update operation ID. Nothing was changed.', 'Use the ID returned by runpane update.');
  return path.join(paneDir, 'updates', id);
}
function processExists(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) {
    const code = decodeBoundary(error, boundary.object({ code: boundary.optional(boundary.string) })).code;
    if (code === 'ESRCH') return false;
    throw error;
  }
}

/** An update that restarts Pane stops the agents mid-turn or waiting for an answer there, so it needs `--yes`. */
function assertAgentsMayStop(host: UpdateHost, yes: boolean | undefined): void {
  const agents = host.active + host.blocked;
  if (yes || agents === 0) return;
  const { code, message, next } = updateStopsAgents(agents);
  throw new RunpaneError(code, message, next);
}

export async function runUpdate(parsed: ParsedArgs): Promise<number> {
  const paneDir = path.resolve(resolvePaneDirectory(parsed.paneDir));
  if (parsed.updateStatus) return presentUpdate(path.join(operationDirectory(paneDir, parsed.updateStatus), 'status.json'), parsed);
  assertUpdateOptions(parsed);
  let preflight: UpdatePreflight;
  try {
    preflight = await preflightUpdate(parsed, parsed.updateScope ?? 'both');
  } catch (error) {
    // A pinned release or a named --pane-path is the caller's request; the in-app updater installs only the latest release into the running Pane.
    if (parsed.dryRun || parsed.updateScope === 'cli' || parsed.paneVersion !== 'latest' || parsed.panePath) throw error;
    // Neither a system installation nor a Pane older than the handoff can update itself here.
    if (error instanceof RunpaneError && error.code === UPDATE_HOST_UNSUPPORTED) throw error;
    return updateInApp(parsed, paneDir, describeFailure(error));
  }
  if (parsed.dryRun) { console.log(JSON.stringify({ preflight, changed: false }, null, 2)); return 0; }
  const host = preflight.host;
  if (host && parsed.paneVersion === 'latest') {
    const latest = (await fetchRelease('latest')).tag_name;
    if (compareVersions(latest, host.version) <= 0) {
      if (!preflight.cli || compareVersions(latest, preflight.cli.version) <= 0) return presentCurrent(parsed, host.version, latest);
      if (!parsed.json) console.log(`Pane ${host.version} is up to date, so only the runpane command is updated. Pane and its agents keep running.`);
      preflight = await preflightUpdate(parsed, 'cli');
    }
  }
  if (preflight.host) assertAgentsMayStop(preflight.host, parsed.yes);
  if (!parsed.json) console.log(`Updating ${preflight.scope} on ${preflight.machine}. Pane: ${preflight.host?.executable ?? 'not selected'}; CLI: ${preflight.cli ? `${preflight.cli.owner} ${preflight.cli.entrypoint}` : 'not selected'}.`);
  const id = randomUUID();
  const directory = operationDirectory(paneDir, id);
  const file = path.join(directory, 'status.json');
  writeUpdateJson(file, { id, host: preflight.machine, scope: preflight.scope, version: preflight.requestedVersion, phase: 'accepted', completed: [], setupPid: process.pid, setupExpiresAt: Date.now() + 120_000, updatedAt: new Date().toISOString(), appUpdated: false, cliUpdated: false, hostReachable: false, restored: [] });
  const acquired: string[] = [];
  try {
    for (const target of [...new Set([preflight.lockDirectory, ...preflight.additionalLockDirectories])].sort()) {
      const lock = claimUpdateLock(target, id, file);
      if (!lock.acquired) {
        for (const owned of acquired) releaseUpdateLock(owned, id);
        return presentUpdate(lock.statusFile, parsed);
      }
      acquired.push(target);
    }
  } catch (error) {
    for (const owned of acquired) releaseUpdateLock(owned, id);
    throw error;
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    const runtime = stageUpdateRuntime(preflight.runtimeSource, path.join(directory, 'runtime'));
    const helper = stageUpdateCode(process.argv[1], path.join(directory, 'helper'));
    writeUpdateJson(path.join(directory, 'preflight.json'), { ...preflight, runtimeSource: runtime, yes: parsed.yes });
    // Verify the staged helper can load every runtime import without depending
    // on the active npm package or the installed Electron executable.
    execFileSync(runtime, [helper, '--version'], { timeout: 15_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '', RUNPANE_NO_HANDOFF: '1' } });
    startUpdateSupervisor({ id, directory, executable: runtime, args: [helper, '__update-runner', directory] });
    const deadline = Date.now() + 20_000;
    while (!readUpdateJournal(file).helperPid && Date.now() < deadline) await pause(100);
    if (!readUpdateJournal(file).helperPid) throw new RunpaneError('ERR_UPDATE_HELPER_NOT_READY', 'The supervisor did not acknowledge startup. Pane was not shut down.', `Inspect ${directory} and retry after resolving the supervisor error.`);
  } catch (error) {
    // A queued task must not wake later and shut down a host after its caller
    // reported failure. Fence independently of the mutable journal: a helper
    // may be publishing its acknowledgment concurrently with this failure.
    writeUpdateJson(path.join(directory, 'canceled.json'), { id, reason: error instanceof Error ? error.message : String(error) });
    // A supervisor command can fail after launching its task. Once the helper
    // acknowledged, it owns reconciliation and any post-shutdown locks; never
    // overwrite its progress or release those locks from the requesting CLI.
    if (readUpdateJournal(file).helperPid) return presentUpdate(file, parsed);
    writeUpdateJson(file, { ...readUpdateJournal(file), phase: 'failed', error: error instanceof Error ? error.message : String(error) });
    try { removeUpdateSupervisor(id); } catch { /* the operation is durably failed */ }
    for (const lock of [preflight.lockDirectory, ...preflight.additionalLockDirectories]) releaseUpdateLock(lock, id);
    throw error;
  }
  return presentUpdate(file, parsed);
}

/** Neither Pane nor this CLI is older than the latest release, so nothing is staged and Pane keeps running. */
function presentCurrent(parsed: ParsedArgs, version: string, latest: string): number {
  const next = `Pane ${version} is up to date (the latest release is ${latest.replace(/^v/, '')}). Nothing was changed. Update an older npm runpane with \`runpane doctor --fix\`.`;
  console.log(parsed.json ? JSON.stringify({ phase: 'current', fromVersion: version, version, cliUpdated: false, next }, null, 2) : next);
  return 0;
}

const inAppSchema = boundary.object({ state: boundary.enumeration('installing', 'current'), fromVersion: boundary.nonEmptyString, version: boundary.nonEmptyString });

/**
 * The independent update refused this host before changing anything, most
 * often because the managed CLI runs inside Electron with no standalone Node.
 * The running Pane installs the release itself with electron-updater instead.
 */
async function updateInApp(parsed: ParsedArgs, paneDir: string, refusal: RunpaneFailure): Promise<number> {
  // Even with consent to stop agents, check which Linux installation would receive the update.
  if (!parsed.yes || process.platform === 'linux') {
    const host = await readUpdateHost(paneDir, 10_000);
    if (!host.asksToStopAgents) assertAgentsMayStop(host, parsed.yes);
  }
  let result: ReturnType<typeof inAppSchema.decode>;
  try {
    result = await invokeDaemon('runpane:update:in-app', [{ yes: parsed.yes }], inAppSchema, { paneDir, timeoutMs: 15 * 60_000 });
  } catch (error) {
    // Pane not running: the caller installs the release instead (updateOrReinstall).
    if (error instanceof PaneDaemonClientError && error.connectionFailure) throw error;
    const failure = describeFailure(error);
    if (failure.code === UPDATE_STOPS_AGENTS) throw error;
    if (failure.code !== 'ERR_UNKNOWN_CHANNEL') throw new RunpaneError(failure.code, `${failure.message} The independent update had already refused this host: ${refusal.message}`, failure.next);
    // Preflight can refuse before it asks for the host (no standalone Node), so ask now:
    // a Pane that predates runpane update entirely gets the same error as from preflight.
    try { await readUpdateHost(paneDir, 10_000); } catch (probe) {
      if (probe instanceof RunpaneError && probe.code === UPDATE_HOST_UNSUPPORTED) throw probe;
      // Any other answer means only the handoff is missing.
    }
    throw new RunpaneError('ERR_UPDATE_IN_APP_UNAVAILABLE', `Updating from runpane is unsupported by this Pane: it is older than the in-app update handoff, and the independent update refused this host (${refusal.message}).`, 'Open Pane, go to Settings, and click Update. Then runpane update works directly next time.');
  }
  // Pane rewrites its managed copy of the CLI at startup, so the new app brings
  // the matching CLI. A pinned managed, npm or pip CLI is its own installation;
  // a pip CLI delegates here through the managed engine, so check its owner first.
  const pipCli = Boolean(process.env.PANE_UPDATE_PYTHON && process.env.PANE_UPDATE_PYTHON_ENTRYPOINT);
  const bundled = path.join(paneDir, 'bin', 'runpane.cjs');
  const cliFollowsApp = !pipCli && fs.existsSync(bundled) && fs.realpathSync(process.argv[1]) === fs.realpathSync(bundled);
  let phase: 'installing' | 'complete' | 'current' = result.state;
  if (phase === 'installing' && parsed.updateWait) {
    await waitForRelaunch(paneDir, result.version);
    phase = 'complete';
  }
  const next = phase === 'installing'
    ? `Pane ${result.version} installs and relaunches in about a minute; run runpane doctor --json afterwards to confirm.`
    : phase === 'complete' ? `Pane ${result.version} is running.` : `Pane ${result.version} is the latest release.`;
  const cliNext = cliFollowsApp || parsed.updateScope === 'pane' ? '' : ` This CLI was not updated; update it with ${pipCli ? 'pip install --upgrade runpane' : 'its package manager (npm install --global runpane@latest or pip install --upgrade runpane)'}.`;
  if (parsed.json) {
    console.log(JSON.stringify({ mode: 'in-app', phase, fromVersion: result.fromVersion, version: result.version, cliUpdated: phase !== 'current' && cliFollowsApp, independentRefusal: refusal, next: next + cliNext }, null, 2));
  } else {
    console.log(`The independent update cannot run here (${refusal.message}), so Pane's built-in updater is handling it.`);
    console.log(`${phase === 'current' ? 'Pane is up to date.' : `Pane is updating itself from ${result.fromVersion} to ${result.version}.`} ${next}${cliNext}`);
  }
  return 0;
}

const RELAUNCH_TIMEOUT_MS = 10 * 60_000;

/** --wait: return once the relaunched Pane answers with the new version. */
async function waitForRelaunch(paneDir: string, version: string): Promise<void> {
  const deadline = Date.now() + RELAUNCH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      if ((await invokeDaemon('runpane:update:host', [], updateHostSchema, { paneDir, timeoutMs: 5_000 })).version === version) return;
    } catch { /* Pane is quitting, installing or starting */ }
    await pause(2_000);
  }
  throw new RunpaneError('ERR_UPDATE_IN_APP_TIMEOUT', `Timed out after 10 minutes waiting for Pane to come back as ${version} from its built-in update. The install may still be running, or it may have failed and left the previous version.`, 'Open Pane and check its version in Settings, then run runpane doctor --json.');
}

async function presentUpdate(file: string, parsed: ParsedArgs): Promise<number> {
  let journal = readUpdateJournal(file);
  if (parsed.updateWait) {
    while (!updateEnded(journal)) { await pause(500); journal = readUpdateJournal(file); }
  }
  console.log(JSON.stringify({ ...journal, statusFile: file, next: `runpane update --status ${journal.id} --pane-dir ${JSON.stringify(path.dirname(path.dirname(path.dirname(file))))} --wait --json` }, null, 2));
  return journal.phase === 'failed' || journal.phase === 'needs-attention' ? 1 : 0;
}

/** Entry point executed solely from the independently staged code and runtime. */
export interface UpdateArtifactStager {
  stageApplication: typeof stageApp;
}

export async function runUpdateHelper(directory: string, artifacts: UpdateArtifactStager = { stageApplication: stageApp }): Promise<number> {
  const file = path.join(directory, 'status.json');
  const preflight = decodeBoundary(JSON.parse(fs.readFileSync(path.join(directory, 'preflight.json'), 'utf8')), preflightSchema);
  const options = { paneDir: preflight.paneDir, timeoutMs: 15_000 };
  const host = preflight.host;
  const id = readUpdateJournal(file).id;
  if (path.resolve(directory) !== operationDirectory(preflight.paneDir, id)) throw new Error('Update operation path does not match its target.');
  const request = { id, bootId: host?.bootId ?? '' };
  const manifest = path.join(directory, 'staged.json');
  const result = await executeUpdate(file, { run: async (step, journal) => {
    if (step === 'stage') {
      checkUpdateSupervisor();
      if (fs.existsSync(manifest)) {
        const staged = decodeBoundary(JSON.parse(fs.readFileSync(manifest, 'utf8')), stagedSchema);
        return { version: staged.app?.version ?? staged.cli!.version };
      }
      for (const folder of ['app', 'cli']) fs.rmSync(path.join(directory, folder), { recursive: true, force: true });
      let app: StagedApp | null = null;
      let cli: StagedCli | null = null;
      const npm = preflight.npmSource;
      if (host) app = await artifacts.stageApplication(host, preflight.requestedVersion, path.join(directory, 'app'));
      if (preflight.cli) cli = preflight.cli.owner === 'pip'
        ? stagePythonCli(preflight.cli.packageManager!, app?.version ?? preflight.requestedVersion, path.join(directory, 'cli'))
        : stageCliPackage(preflight.runtimeSource, npm!, app?.version ?? preflight.requestedVersion, path.join(directory, 'cli'));
      if (preflight.cli?.owner === 'pip' && cli) execFileSync(preflight.cli.packageManager!, ['-m', 'pip', 'install', '--dry-run', '--no-index', '--no-deps', ...(preflight.cli.pipUser ? ['--user'] : []), cli.archive], { timeout: 30_000, stdio: 'pipe' });
      writeUpdateJson(manifest, { app, cli, npm });
      return { version: app?.version ?? cli!.version };
    }
    const staged = decodeBoundary(JSON.parse(fs.readFileSync(manifest, 'utf8')), stagedSchema);
    if (step === 'checkpoint' && host) {
      // Before agents are counted: one could start while this waits, up to a minute for a caller with --wait.
      await waitForUpdateCaller(journal);
      assertUpdateCapacity(preflight.paneDir, host, staged.app!.installPath, preflight.cli?.prefix);
      const current = await invokeDaemon('runpane:update:host', [], updateHostSchema, options);
      if (current.bootId !== host.bootId || current.executable !== host.executable || current.endpointFingerprint !== host.endpointFingerprint) throw new Error('The target host changed after preflight. Pane remains running.');
      // Agents may have started since the command counted them. The journal keeps only a message, so it carries the next step too.
      const agents = current.active + current.blocked;
      if (!preflight.yes && agents > 0) {
        const { message, next } = updateStopsAgents(agents);
        throw new Error(`${message} ${next}`);
      }
      await invokeDaemon('runpane:update:checkpoint', [request], boundary.jsonObject, options);
    }
    if (step === 'stop' && host) {
      // Reconcile an acknowledged stop after a helper restart. Never kill a
      // reused PID, another Pane installation, or a replacement daemon.
      if (processExists(host.pid)) {
        try { await invokeDaemon('runpane:update:stop', [request], boundary.object({ accepted: boundary.boolean }), options); }
        catch (error) { if (processExists(host.pid)) throw error; }
      }
      const deadline = Date.now() + 30_000;
      while (processExists(host.pid) && Date.now() < deadline) await pause(200);
      if (processExists(host.pid)) throw new Error('Pane did not exit within 30 seconds. No installer was started. Inspect the host before retrying.');
      assertUpdateQuiescence(directory, { id, bootId: host.bootId, pid: host.pid });
    }
    if (step === 'snapshot' && host) {
      const snapshot = path.join(directory, 'snapshot');
      const ready = path.join(snapshot, 'complete.json');
      if (!fs.existsSync(ready)) {
        fs.rmSync(snapshot, { recursive: true, force: true });
        fs.mkdirSync(snapshot, { recursive: true, mode: 0o700 });
        copyUpdateSnapshot(host.paneDir, path.join(snapshot, 'data'), true);
        copyUpdateSnapshot(host.userData, path.join(snapshot, 'profile'), false);
        writeUpdateJson(ready, { version: host.version, createdAt: new Date().toISOString() });
      }
    }
    if (step === 'install') {
      if (staged.app) {
        installStagedApp(staged.app);
        writeUpdateJson(file, { ...readUpdateJournal(file), appUpdated: true });
      }
      if (staged.cli && preflight.cli) {
        if (preflight.cli.owner === 'pip') installPythonCli(preflight.cli.packageManager!, staged.cli.archive, preflight.cli.pipUser ?? false);
        else if (preflight.cli.owner === 'npm') runNpm(preflight.runtimeSource, staged.npm!, ['install', '--global', '--prefix', preflight.cli.prefix, '--ignore-scripts', '--offline', staged.cli.archive]);
        else {
          const target = path.join(preflight.cli.prefix, 'cli', id);
          const packageRoot = path.join(target, 'package');
          fs.mkdirSync(target, { recursive: true, mode: 0o700 });
          fs.cpSync(staged.cli.packageRoot, packageRoot, { recursive: true });
          const runtimeDirectory = path.join(target, 'runtime');
          const runtime = fs.existsSync(runtimeDirectory) ? path.join(runtimeDirectory, process.platform === 'win32' ? 'node.exe' : 'node') : stageUpdateRuntime(preflight.runtimeSource, runtimeDirectory);
          activateManagedCli(preflight.paneDir, staged.cli.version, path.join(packageRoot, 'dist/cli.js'), runtime);
        }
      }
      return { appUpdated: Boolean(staged.app), cliUpdated: Boolean(staged.cli) };
    }
    if (step === 'launch' && host) {
      let running = false;
      try { const current = await invokeDaemon('runpane:update:host', [], updateHostSchema, options); running = current.bootId !== host.bootId; } catch { /* expected after shutdown */ }
      if (!running) {
        const env: NodeJS.ProcessEnv = { PANE_DIR: preflight.paneDir };
        if (preflight.disableOsIntegration) env.PANE_DISABLE_OS_INTEGRATION = '1';
        delete env.ELECTRON_RUN_AS_NODE;
        if (process.platform === 'darwin') {
          execFileSync('/usr/bin/open', ['-n', '-a', path.resolve(host.executable, '../../..'), '--env', `PANE_DIR=${preflight.paneDir}`, ...(preflight.disableOsIntegration ? ['--env', 'PANE_DISABLE_OS_INTEGRATION=1'] : []), '--args', `--user-data-dir=${host.userData}`], { timeout: 30_000 });
        } else {
          // Relaunch has its own supervisor lifetime. Completing/removing the
          // updater task must not tear down the new app with the helper's job.
          const launcher = path.join(directory, 'launch-app.cjs');
          fs.writeFileSync(launcher, `const {spawn}=require('node:child_process');const env={...process.env,...${JSON.stringify(env)}};delete env.ELECTRON_RUN_AS_NODE;const child=spawn(${JSON.stringify(host.executable)},${JSON.stringify([`--user-data-dir=${host.userData}`])},{stdio:'ignore',env});child.on('error',()=>process.exit(1));child.on('exit',code=>process.exit(code||0));`, { mode: 0o600 });
          startUpdateSupervisor({ id: `${id}-app`, directory, executable: preflight.runtimeSource, args: [launcher] });
        }
      }
    }
    if (step === 'health' && staged.cli && preflight.cli) {
      const actual = preflight.cli.owner === 'pip'
        ? identifyPythonCli(preflight.cli.packageManager!, preflight.cli.entrypoint).version
        : execFileSync(preflight.runtimeSource, [preflight.cli.owner === 'managed' ? path.join(preflight.cli.prefix, 'cli', id, 'package/dist/cli.js') : preflight.cli.entrypoint, '--version'], { encoding: 'utf8', timeout: 15_000, env: { ...process.env, RUNPANE_NO_HANDOFF: '1' } }).trim().split(/\s+/).pop();
      if (actual !== staged.cli.version) throw new Error(`The active CLI reports ${actual}, expected ${staged.cli.version}.`);
    }
    if (step === 'health' && host) {
      const deadline = Date.now() + 90_000;
      let failure = '';
      while (Date.now() < deadline) {
        try {
          const current = await invokeDaemon('runpane:update:host', [], updateHostSchema, options);
          if (!current.remoteHealthy || current.bootId === host.bootId || current.version !== journal.version || current.paneDir !== host.paneDir || current.userData !== host.userData || current.executable !== host.executable || current.endpointFingerprint !== host.endpointFingerprint) throw new Error('Relaunched host version, identity, or endpoint/auth configuration does not match.');
          if (process.platform === 'win32') removeUpdateSupervisor(`${id}-app`);
          return { hostReachable: true };
        } catch (error) { failure = error instanceof Error ? error.message : String(error); await pause(500); }
      }
      throw new Error(`The new host failed its health check: ${failure}. The data snapshot is preserved; no automatic database downgrade was attempted.`);
    }
    if (step === 'restore' && host) {
      const deadline = Date.now() + 30 * 60_000;
      while (Date.now() < deadline) {
        const progress = await invokeDaemon('runpane:update:restore', [{ id }], boundary.object({ complete: boundary.boolean, restored: boundary.array(boundary.object({ panelId: boundary.string, outcome: boundary.string, reason: boundary.string })) }), options);
        writeUpdateJson(file, { ...readUpdateJournal(file), restored: progress.restored });
        if (progress.complete) return { restored: progress.restored };
        await pause(500);
      }
      throw new Error('Panel restoration exceeded its deadline. Durable per-panel progress is preserved; inspect the operation before taking further action.');
    }
    return {};
  } });
  if (updateEnded(result)) {
    // A new operation gets its own directory; this journal and snapshot stay until a later update completes.
    if (updateLockReleasable(result)) for (const lock of [preflight.lockDirectory, ...preflight.additionalLockDirectories]) releaseUpdateLock(lock, id);
    try { removeUpdateSupervisor(id); } catch { /* terminal journal prevents another execution */ }
  }
  if (result.phase === 'complete') {
    // A completed update replaces every earlier operation's snapshot and app copy.
    try {
      const pruned = pruneReplacedUpdates(preflight.paneDir);
      for (const removed of pruned.removed) console.error(`Removed ${removed}: a newer update completed.`);
      for (const failure of pruned.failed) console.error(`Could not remove ${failure.path} (${failure.error}); runpane machine cleanup --kind update-snapshot --yes retries it.`);
    } catch (error) {
      console.error(`Could not prune earlier updates: ${error instanceof Error ? error.message : String(error)}. runpane machine cleanup --kind update-snapshot --yes retries it.`);
    }
  }
  return result.phase === 'complete' ? 0 : 1;
}
