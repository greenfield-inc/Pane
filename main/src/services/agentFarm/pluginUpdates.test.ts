import { execFile } from 'child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { promisify } from 'util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginManagement } from '../../../../shared/types/pluginManagement';
import { PLUGIN_UPDATE_CHECK_INTERVAL_MS } from '../../../../shared/types/pluginUpdates';
import { PROFILE_SYNC_CHANNELS, sameSave, type ProfileSyncRecord } from '../../../../shared/types/profileSync';
import { agentFarmConfigRoot, bundledAgentFarm, bundledAgentFarmProcess, installBundledAgentFarm } from './bundledAgentFarm';
import { runGit } from './pluginManagement';
import { failedFile, PluginUpdates, redactCredentials, runProfileSyncCommandKeepingVersions, scheduleUpdateChecks, type PluginUpdatesOptions } from './pluginUpdates';
import { ProfileSyncHost } from './profileSync';
import { ProfileSyncCoordinator, type ProfileSyncPeer } from './profileSyncCoordinator';
import { defaultSourceReader, githubReader, type HttpFetch } from './pluginSources';
import { readProfileSync, writeProfileSync } from './profileSyncFile';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';

const execFileAsync = promisify(execFile);
const temporary: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'pane-plugin-updates-')));
  temporary.push(dir);
  return dir;
}

const bundle = bundledAgentFarm();
if (!bundle) throw new Error('Expected the pinned @greenfieldco/agent-farm package');

async function agentFarm(paneDir: string, args: string[]): Promise<string> {
  const run = bundledAgentFarmProcess(bundle!, args, agentFarmConfigRoot(paneDir));
  return (await execFileAsync(run.executable, run.args, { env: run.env })).stdout;
}

async function git(cwd: string, args: string[]): Promise<string> {
  return runGit(args, { cwd, isolated: true });
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), content);
  }
}

function pluginFiles(name: string, version: string, marker: string) {
  return {
    'plugin.yaml': `name: ${name}\nversion: ${version}\ncli_major: 0\n`,
    'profiles/overseer.yaml': 'agent: overseer\n',
    'profiles/pager.yaml': 'agent: overseer\n',
    'agents/overseer.md': `---\nharness: claude\nmodel: claude-opus-5-5\ndescription: Watches a fleet\n---\n\n# Overseer\n\nMarker: ${marker}\n`,
  };
}

/** A fixture source: a Git repository standing in for a plugin's GitHub repository. */
async function upstream(name: string): Promise<{ dir: string; commit: (message: string, files: Record<string, string>) => Promise<string> }> {
  const dir = path.join(tempDir(), `${name}-source`);
  mkdirSync(dir, { recursive: true });
  await git(dir, ['init', '-q', '--initial-branch=main']);
  return {
    dir,
    commit: async (message, files) => {
      writeFiles(dir, files);
      await git(dir, ['add', '-A']);
      await git(dir, ['commit', '-q', '--no-verify', '-m', message]);
      return (await git(dir, ['rev-parse', 'HEAD'])).trim();
    },
  };
}

/** Packs and installs the source's HEAD with the real Agent Farm, as an install from GitHub would. */
async function installFrom(paneDir: string, source: string): Promise<void> {
  const checkout = path.join(tempDir(), 'checkout');
  await git(path.dirname(checkout), ['clone', '-q', source, checkout]);
  const packed = path.join(tempDir(), 'pack');
  await agentFarm(paneDir, ['plugin', 'pack', checkout, packed]);
  await agentFarm(paneDir, ['plugin', 'install', packed]);
}

async function record(paneDir: string, plugin: string, management: PluginManagement): Promise<void> {
  const configRoot = agentFarmConfigRoot(paneDir);
  const data = await readProfileSync(configRoot);
  const next: ProfileSyncRecord = { state: 'saved', hash: 'h', savedAt: 1, machine: 'm', ...management };
  data.plugins[plugin] = next;
  await writeProfileSync(configRoot, data);
}

function receipt(paneDir: string, plugin: string): { version: string; source: { commit?: string } } {
  return JSON.parse(readFileSync(path.join(agentFarmConfigRoot(paneDir), '.plugins', `${plugin}.json`), 'utf8'));
}

function tree(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const visit = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) visit(full);
      else files.set(path.relative(root, full), readFileSync(full, 'utf8'));
    }
  };
  visit(root);
  return files;
}

/** Profile sync on one computer, as ipc/profiles.ts builds it: updates run under its lock and record there. */
function syncHost(paneDir: string, id = 'a-id', name = 'studio'): ProfileSyncHost {
  return new ProfileSyncHost({ paneDir, machine: () => id, name: () => name, bundle });
}

/** How the desktop reaches another computer: its daemon's commands, with answers as JSON on the wire. */
function peer(name: string, host: ProfileSyncHost, paneDir: string): ProfileSyncPeer {
  return {
    key: `machine-${name}`,
    name,
    async invoke(channel, args) {
      // As ipc/profiles.ts routes another computer's calls.
      const answer = await runProfileSyncCommandKeepingVersions(host, agentFarmConfigRoot(paneDir), channel, JSON.parse(JSON.stringify(args[0] ?? null)));
      return JSON.parse(JSON.stringify(answer ?? null));
    },
  };
}

async function syncRecord(paneDir: string, plugin: string): Promise<ProfileSyncRecord | undefined> {
  return (await readProfileSync(agentFarmConfigRoot(paneDir))).plugins[plugin];
}

/** A paneDir with plugin `orchestra` installed from a fixture source at its first commit, managed by its source. */
async function setUp(name = 'orchestra', options: Partial<PluginUpdatesOptions> = {}) {
  const paneDir = tempDir();
  const source = await upstream(name);
  const first = await source.commit('first', pluginFiles(name, '0.1.10', 'APPLE'));
  await installFrom(paneDir, source.dir);
  await record(paneDir, name, { managedBy: 'plugin', source: { repository: source.dir, commit: first }, profiles: ['overseer', 'pager'] });
  const host = syncHost(paneDir);
  // The install recorded as profile sync records it (its real hash), keeping who manages it.
  await host.state();
  let now = 1_000;
  const updates = new PluginUpdates({ configRoot: agentFarmConfigRoot(paneDir), host, bundle, log: () => undefined, now: () => now, onChanged: () => undefined, ...options });
  return { paneDir, source, first, host, updates, tick: (ms: number) => { now += ms; } };
}

describe('PluginUpdates (T-164 P-4..P-6)', { timeout: 120_000 }, () => {
  it('a check finds the new commit on the default branch and changes nothing installed', async () => {
    const { paneDir, source, first, updates } = await setUp();
    const pluginRoot = path.join(agentFarmConfigRoot(paneDir), 'plugins', 'orchestra');
    const before = tree(pluginRoot);
    const second = await source.commit('overseer: page on two failed runs', { ...pluginFiles('orchestra', '0.1.12', 'BANANA') });
    const state = await updates.check();
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({ plugin: 'orchestra', from: { version: '0.1.10', commit: first }, to: { version: '0.1.12', commit: second }, profiles: ['overseer', 'pager'], skipped: false, bundled: false });
    expect(state.updates[0].changes.map(change => change.message)).toEqual(['overseer: page on two failed runs']);
    // The Update sheet (R4, QA F-8): where it comes from and the files it changes.
    expect(state.updates[0].source).toMatch(/^a folder on this computer \(/);
    expect(state.updates[0].files).toEqual(expect.arrayContaining(['agents/overseer.md', 'plugin.yaml']));
    expect(state.pending).toEqual(['orchestra']);
    expect(state.profiles).toBe(2);
    expect(state.checkedAt).toBe(1_000);
    expect(receipt(paneDir, 'orchestra').source.commit).toBe(first);
    expect(tree(pluginRoot)).toEqual(before);
  });

  it('Update fetches, packs, validates and installs; the dot clears; the version before is kept', async () => {
    const { paneDir, source, first, updates, tick } = await setUp();
    const second = await source.commit('second', pluginFiles('orchestra', '0.1.12', 'BANANA'));
    await updates.check();
    tick(10);
    const run = await updates.update('orchestra');
    expect(run.results).toEqual([expect.objectContaining({ plugin: 'orchestra', ok: true, to: { version: '0.1.12', commit: second } })]);
    expect(receipt(paneDir, 'orchestra')).toMatchObject({ version: '0.1.12', source: { commit: second } });
    expect(readFileSync(path.join(agentFarmConfigRoot(paneDir), 'plugins', 'orchestra', 'agents', 'overseer.md'), 'utf8')).toContain('BANANA');
    expect((await syncRecord(paneDir, 'orchestra'))?.source).toEqual({ repository: source.dir, commit: second });
    const state = await updates.state();
    expect(state.updates).toEqual([]);
    expect(state.pending).toEqual([]);
    expect(state.versions.orchestra.map(entry => [entry.version, entry.commit, entry.inUse])).toEqual([['0.1.12', second, true], ['0.1.10', first, false]]);
    expect(state.lastRun?.results[0].ok).toBe(true);
  });

  it('a version that fails its checks installs nothing, keeps its dot with the reason, and Update all leaves it until the source moves on', async () => {
    const { paneDir, source, first, updates } = await setUp();
    const broken = await source.commit('broken', { 'profiles/overseer.yaml': 'agent: missing-agent\n' });
    await updates.check();
    const run = await updates.update('orchestra');
    expect(run.results[0]).toMatchObject({ ok: false });
    expect(run.results[0].reason).toMatch(/missing-agent/);
    // QA F-5: no work folder or "/source" checkout fragment in the words people read.
    expect(run.results[0].reason).not.toMatch(/\/source|drafts|\.update-|versions/);
    expect(run.results[0].reason).toBe('ENOENT: missing agent orchestra/missing-agent: agents/missing-agent.md');
    expect(receipt(paneDir, 'orchestra').source.commit).toBe(first);
    let state = await updates.state();
    expect(state.pending).toEqual(['orchestra']);
    expect(state.updates[0].failed).toMatchObject({ commit: broken });
    expect(existsSync(path.join(agentFarmConfigRoot(paneDir), 'versions', 'orchestra', broken))).toBe(false);
    await expect(updates.updateAll()).rejects.toMatchObject({ code: 'PLUGIN_UP_TO_DATE' });
    // A single Update doesn't try the known bad version again either (review).
    await expect(updates.update('orchestra')).rejects.toMatchObject({ code: 'PLUGIN_UPDATE_FAILED_CHECKS' });
    await source.commit('fixed', { 'profiles/overseer.yaml': 'agent: overseer\n' });
    state = await updates.check();
    expect(state.updates[0].failed).toBeUndefined();
  });

  it('Update all runs one at a time; one that fails does not stop the other', async () => {
    const good = await setUp('orchestra');
    const otherSource = await upstream('pager');
    const otherFirst = await otherSource.commit('first', pluginFiles('pager', '0.2.0', 'ONE'));
    await installFrom(good.paneDir, otherSource.dir);
    await record(good.paneDir, 'pager', { managedBy: 'plugin', source: { repository: otherSource.dir, commit: otherFirst } });
    await good.source.commit('good', pluginFiles('orchestra', '0.1.12', 'TWO'));
    await otherSource.commit('broken', { 'profiles/overseer.yaml': 'agent: nope\n' });
    expect((await good.updates.check()).pending).toEqual(['orchestra', 'pager']);
    const run = await good.updates.updateAll();
    expect(run.results.map(result => [result.plugin, result.ok])).toEqual([['orchestra', true], ['pager', false]]);
    expect(receipt(good.paneDir, 'pager').source.commit).toBe(otherFirst);
  });

  it('Roll back installs the version before and skips the newer one until a newer one appears', async () => {
    const { paneDir, source, first, updates, tick } = await setUp();
    const second = await source.commit('second', pluginFiles('orchestra', '0.1.12', 'BANANA'));
    await updates.check();
    tick(10);
    await updates.update('orchestra');
    tick(10);
    const run = await updates.rollback('orchestra');
    expect(run.results[0]).toMatchObject({ ok: true, to: { version: '0.1.10', commit: first } });
    expect(receipt(paneDir, 'orchestra').source.commit).toBe(first);
    const synced = await readProfileSync(agentFarmConfigRoot(paneDir));
    expect(synced.plugins.orchestra.skipped).toEqual([second]);
    expect(synced.plugins.orchestra.source).toMatchObject({ commit: first });
    let state = await updates.check();
    expect(state.updates[0]).toMatchObject({ to: { commit: second }, skipped: true });
    expect(state.pending).toEqual([]);
    const third = await source.commit('third', pluginFiles('orchestra', '0.1.13', 'CHERRY'));
    state = await updates.check();
    expect(state.updates[0]).toMatchObject({ to: { commit: third }, skipped: false });
    expect(state.pending).toEqual(['orchestra']);
  });

  it('keeps the last 3 versions', async () => {
    const { paneDir, source, updates, tick } = await setUp();
    for (const [index, marker] of ['B', 'C', 'D'].entries()) {
      await source.commit(marker, pluginFiles('orchestra', `0.1.${11 + index}`, marker));
      await updates.check();
      tick(10);
      await updates.update('orchestra');
    }
    const state = await updates.state();
    expect(state.versions.orchestra.map(entry => entry.version)).toEqual(['0.1.13', '0.1.12', '0.1.11']);
    expect(readdirSync(path.join(agentFarmConfigRoot(paneDir), 'versions', 'orchestra'))).toHaveLength(3);
  });

  it('a fork counts its source\'s new commits and is never an update', async () => {
    const { paneDir, source, first, updates } = await setUp();
    await record(paneDir, 'orchestra', { managedBy: 'me', source: { repository: source.dir, commit: first }, base: { version: '0.1.10', commit: first } });
    await source.commit('a', { 'agents/overseer.md': '---\nharness: claude\nmodel: claude-opus-5-5\ndescription: x\n---\n\nA\n' });
    await source.commit('b', { 'agents/overseer.md': '---\nharness: claude\nmodel: claude-opus-5-5\ndescription: x\n---\n\nB\n' });
    const state = await updates.check();
    expect(state.updates).toEqual([]);
    expect(state.pending).toEqual([]);
    expect(state.upstream.orchestra.changes).toBe(2);
    await expect(updates.update('orchestra')).rejects.toMatchObject({ code: 'PLUGIN_MANAGED_BY_YOU' });
  });

  it('offline, a check fails quietly and keeps its old time', async () => {
    const { paneDir, source, updates, tick } = await setUp();
    await source.commit('second', pluginFiles('orchestra', '0.1.12', 'B'));
    await updates.check();
    rmSync(source.dir, { recursive: true, force: true });
    tick(5_000);
    const state = await updates.check();
    expect(state.checkedAt).toBe(1_000);
    expect(state.pending).toEqual(['orchestra']);
    expect(existsSync(path.join(agentFarmConfigRoot(paneDir), 'plugins', 'orchestra'))).toBe(true);
  });

  it('checks at start and every 6 hours, and a check never installs (fake clock)', async () => {
    vi.useFakeTimers();
    const check = vi.fn(async () => undefined);
    const stop = scheduleUpdateChecks(check);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PLUGIN_UPDATE_CHECK_INTERVAL_MS - 1);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(PLUGIN_UPDATE_CHECK_INTERVAL_MS * 2);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('greenfield (Q-2) has an update when this Pane\'s bundle differs from the copy installed, and Update installs the bundled one', async () => {
    const paneDir = tempDir();
    await installBundledAgentFarm({ paneDir, profiles: true, log: () => undefined });
    const root = tempDir();
    cpSync(path.join(bundle!.root, 'plugins'), path.join(root, 'plugins'), { recursive: true });
    const updates = new PluginUpdates({ configRoot: agentFarmConfigRoot(paneDir), host: syncHost(paneDir), bundle: { ...bundle!, root }, log: () => undefined });
    expect((await updates.check()).updates).toEqual([]);
    writeFileSync(path.join(root, 'plugins', 'greenfield', 'plugin.yaml'), readFileSync(path.join(root, 'plugins', 'greenfield', 'plugin.yaml'), 'utf8').replace(/version: .*/, 'version: 0.1.99'));
    const state = await updates.check();
    expect(state.updates).toEqual([expect.objectContaining({ plugin: 'greenfield', bundled: true, to: expect.objectContaining({ version: '0.1.99' }), changes: [] })]);
    expect(state.pending).toEqual(['greenfield']);
    const run = await updates.update('greenfield');
    expect(run.results[0].ok).toBe(true);
    expect((await updates.state()).versions.greenfield.length).toBe(2);
    const manifest = () => decodeBoundary(JSON.parse(readFileSync(path.join(agentFarmConfigRoot(paneDir), 'pane-manifest.json'), 'utf8')), boundary.object({ held: boundary.optional(boundary.array(boundary.string)) }));
    expect(manifest().held ?? []).not.toContain('greenfield');
    // This Pane's bundle moves on to 0.2.0; Roll back installs the first copy again (review).
    writeFileSync(path.join(root, 'plugins', 'greenfield', 'plugin.yaml'), readFileSync(path.join(root, 'plugins', 'greenfield', 'plugin.yaml'), 'utf8').replace(/version: .*/, 'version: 0.2.0'));
    expect((await updates.rollback('greenfield')).results[0].ok).toBe(true);
    // Held, so a start with Profiles off installs the bundled one as before.
    expect(manifest().held).toContain('greenfield');
    // The update offered is the bundle's 0.2.0, not the skipped 0.1.99, and Update installs exactly that.
    const after = await updates.state();
    expect(after.updates).toEqual([expect.objectContaining({ plugin: 'greenfield', skipped: false, to: expect.objectContaining({ version: '0.2.0' }) })]);
    expect((await updates.update('greenfield')).results[0]).toMatchObject({ ok: true, to: { version: '0.2.0' } });
    expect(JSON.parse(readFileSync(path.join(agentFarmConfigRoot(paneDir), '.plugins', 'greenfield.json'), 'utf8')).version).toBe('0.2.0');
    expect((await updates.state()).updates).toEqual([]);
    expect(manifest().held ?? []).not.toContain('greenfield');
  }, 120_000);

  it('a check that overlaps an update keeps the failure and the run the update recorded (review)', async () => {
    let release: () => void = () => undefined;
    let gate: Promise<void> = Promise.resolve();
    const real = defaultSourceReader();
    const { source, updates } = await setUp('orchestra', { reader: async (checked, cacheDir) => { const head = await real(checked, cacheDir); await gate; return head; } });
    const broken = await source.commit('broken', { 'profiles/overseer.yaml': 'agent: missing-agent\n' });
    await updates.check();
    gate = new Promise(resolve => { release = resolve; });
    const checking = updates.check();
    const run = await updates.update('orchestra');
    expect(run.results[0].ok).toBe(false);
    release();
    const state = await checking;
    expect(state.updates[0].failed).toMatchObject({ commit: broken });
    expect(state.lastRun?.results[0].ok).toBe(false);
  });

  it('Update all installs exactly what the sheet confirmed, and one that throws doesn\'t stop the rest (review)', async () => {
    const { paneDir, source, first, updates } = await setUp();
    const second = await source.commit('second', pluginFiles('orchestra', '0.1.12', 'BANANA'));
    await updates.check();
    // Confirmed an older candidate: the update is now a different commit, so nothing installs.
    const stale = await updates.updateAll([{ plugin: 'orchestra', commit: first }]);
    expect(stale.results).toEqual([expect.objectContaining({ plugin: 'orchestra', ok: false, reason: expect.stringContaining('not the version you confirmed') })]);
    expect(receipt(paneDir, 'orchestra').source.commit).toBe(first);
    // A plugin that throws (it isn't installed) is one failed line; the confirmed one still installs.
    const run = await updates.updateAll([{ plugin: 'ghost', commit: second }, { plugin: 'orchestra', commit: second }]);
    expect(run.results.map(result => [result.plugin, result.ok])).toEqual([['ghost', false], ['orchestra', true]]);
    expect(run.results[0].reason).toMatch(/No plugin named ghost/);
    expect((await updates.state()).lastRun?.results).toHaveLength(2);
    expect(receipt(paneDir, 'orchestra').source.commit).toBe(second);
  });

  it('an Update and a Roll back stay on this computer: the linked computer keeps its version, now and on later syncs (P-3, D-517)', async () => {
    const { paneDir, source, first, host, updates } = await setUp();
    const other = tempDir();
    const otherHost = syncHost(other, 'b-id', 'build');
    const desktop = new ProfileSyncCoordinator({ local: host, peers: () => [peer('build', otherHost, other)], machine: () => 'a-id' });
    const otherDesktop = new ProfileSyncCoordinator({ local: otherHost, peers: () => [peer('studio', host, paneDir)], machine: () => 'b-id' });
    // Installing the plugin reaches the other computer, as before.
    await desktop.syncNow();
    const marker = () => readFileSync(path.join(agentFarmConfigRoot(other), 'plugins', 'orchestra', 'agents', 'overseer.md'), 'utf8');
    expect(marker()).toContain('APPLE');
    const installed = await syncRecord(paneDir, 'orchestra');
    const second = await source.commit('second', pluginFiles('orchestra', '0.1.12', 'BANANA'));
    await updates.check();
    expect((await updates.update('orchestra')).results[0].ok).toBe(true);
    // The record has the new files' hash and source commit but is the same save, so nothing travels.
    const updated = await syncRecord(paneDir, 'orchestra');
    expect(updated?.hash).not.toBe(installed?.hash);
    expect(updated?.source).toEqual({ repository: source.dir, commit: second });
    expect(sameSave(updated, installed)).toBe(true);
    await desktop.syncNow();
    await otherDesktop.syncNow();
    expect(marker()).toContain('APPLE');
    // An older Pane's Sync now sends its same save again; this computer's version stays (without the
    // rule the apply would go ahead, and fail here as it carries no files).
    const older = await runProfileSyncCommandKeepingVersions(host, agentFarmConfigRoot(paneDir), PROFILE_SYNC_CHANNELS.apply, JSON.parse(JSON.stringify({ plugin: 'orchestra', record: await syncRecord(other, 'orchestra'), force: true })));
    expect(older).toMatchObject({ applied: false });
    expect(receipt(paneDir, 'orchestra').source.commit).toBe(second);
    // A later refresh sees no new save either.
    await host.state();
    expect(await syncRecord(paneDir, 'orchestra')).toEqual(updated);
    await desktop.syncNow();
    expect(marker()).toContain('APPLE');
    // Roll back stays here too, with its skipped version.
    expect((await updates.rollback('orchestra')).results[0].ok).toBe(true);
    const rolled = await syncRecord(paneDir, 'orchestra');
    expect(sameSave(rolled, installed)).toBe(true);
    expect(rolled?.skipped).toEqual([second]);
    expect(rolled?.source).toEqual({ repository: source.dir, commit: first });
    await desktop.syncNow();
    expect(marker()).toContain('APPLE');
    expect((await syncRecord(other, 'orchestra'))?.source).toEqual({ repository: source.dir, commit: first });
  });

  it('keeps credentials in a source URL out of the log (review)', async () => {
    const logged: string[] = [];
    const { paneDir } = await setUp();
    await record(paneDir, 'orchestra', { managedBy: 'plugin', source: { repository: 'https://pane-bot:ghp_secret@example.com/o/r.git', commit: 'a'.repeat(40) } });
    const updates = new PluginUpdates({ configRoot: agentFarmConfigRoot(paneDir), host: syncHost(paneDir), bundle, log: line => logged.push(line), reader: async () => { throw new Error('fatal: unable to access \'https://pane-bot:ghp_secret@example.com/o/r.git/\''); } });
    await updates.check();
    expect(logged.join('\n')).toContain('https://***@example.com/o/r.git');
    expect(logged.join('\n')).not.toContain('ghp_secret');
    expect(redactCredentials('ssh://git:pw@host/x and https://host/y')).toBe('ssh://***@host/x and https://host/y');
  });

  it('names the file a failed check points at', () => {
    expect(failedFile('profiles/overseer.yaml: skill "page" is named but skills/page/SKILL.md is missing')).toBe('profiles/overseer.yaml');
    expect(failedFile('Expected a valid plugin name')).toBeUndefined();
  });
});

describe('githubReader (recorded GitHub API answers)', () => {
  const installed = 'cd3d468'.padEnd(40, '0');
  const head = 'e03b9a1'.padEnd(40, '0');
  const middle = '4c2d8f0'.padEnd(40, '0');
  const answers = new Map<string, { status: number; body: string }>(Object.entries({
    'https://api.github.com/repos/dcouple/orchestra': { status: 200, body: JSON.stringify({ default_branch: 'main' }) },
    'https://api.github.com/repos/dcouple/orchestra/commits?sha=main&per_page=20&path=plugins%2Forchestra': {
      status: 200,
      body: JSON.stringify([
        { sha: head, commit: { message: 'overseer: page on two failed runs\n\nbody', committer: { date: '2026-12-05T10:00:00Z' } } },
        { sha: middle, commit: { message: 'triage skill: group by repo', committer: { date: '2026-12-01T10:00:00Z' } } },
        { sha: installed, commit: { message: 'older', committer: { date: '2026-11-29T10:00:00Z' } } },
      ]),
    },
    [`https://api.github.com/repos/dcouple/orchestra/compare/${installed}...main`]: { status: 200, body: JSON.stringify({ status: 'ahead', commits: [{ sha: middle }, { sha: head }], files: [{ filename: 'plugins/orchestra/skills/triage/SKILL.md' }, { filename: 'plugins/orchestra/agents/overseer.md' }, { filename: 'README.md' }] }) },
    [`https://api.github.com/repos/dcouple/orchestra/contents/plugins/orchestra/plugin.yaml?ref=${head}`]: { status: 200, body: 'name: orchestra\nversion: 0.1.12\ncli_major: 0\n' },
  }));
  const calls: Array<{ url: string; auth?: string }> = [];
  const fetch: HttpFetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    const answer = answers.get(url) ?? { status: 404, body: '{}' };
    return { status: answer.status, ok: answer.status < 300, headers: { get: () => null }, text: async () => answer.body };
  };

  it('lists the commits since the installed one and reads the new version, with the gh token', async () => {
    const read = githubReader({ fetch, token: async () => 'gho_token' });
    const result = await read({ repository: 'https://github.com/dcouple/orchestra', commit: installed, path: 'plugins/orchestra' }, '/unused');
    expect(result).toEqual({
      commit: head,
      version: '0.1.12',
      changes: [
        { commit: head, message: 'overseer: page on two failed runs', date: '2026-12-05T10:00:00Z' },
        { commit: middle, message: 'triage skill: group by repo', date: '2026-12-01T10:00:00Z' },
      ],
      files: ['agents/overseer.md', 'skills/triage/SKILL.md'],
    });
    expect(calls.every(call => call.auth === 'Bearer gho_token')).toBe(true);
    expect(calls).toHaveLength(4);
  });

  it('fails the read when the rate limit runs out at plugin.yaml, so the check keeps what it knew (review)', async () => {
    const limitedAtManifest: HttpFetch = async (url, init) => {
      if (url.includes('/contents/')) return { status: 403, ok: false, headers: { get: (name: string) => (name === 'x-ratelimit-remaining' ? '0' : null) }, text: async () => '{}' };
      return fetch(url, init);
    };
    const read = githubReader({ fetch: limitedAtManifest, token: async () => undefined });
    await expect(read({ repository: 'https://github.com/dcouple/orchestra', commit: installed, path: 'plugins/orchestra' }, '/unused')).rejects.toThrow(/rate limit/);
  });

  it('says when the rate limit is used up', async () => {
    const limited: HttpFetch = async () => ({ status: 403, ok: false, headers: { get: (name: string) => (name === 'x-ratelimit-remaining' ? '0' : null) }, text: async () => '{}' });
    const read = githubReader({ fetch: limited, token: async () => undefined });
    await expect(read({ repository: 'git@github.com:dcouple/orchestra.git', commit: installed }, '/unused')).rejects.toThrow(/rate limit/);
  });
});
