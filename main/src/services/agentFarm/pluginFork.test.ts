import { execFile } from 'child_process';
import fsPromises from 'fs/promises';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { promisify } from 'util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaneError } from '../../../../shared/paneError';
import { sourceLabel } from '../../../../shared/types/pluginManagement';
import { agentFarmConfigRoot, bundledAgentFarm, bundledAgentFarmProcess, installBundledAgentFarm, reinstallBundledPlugin, runAgentFarm, type AgentFarmRunner } from './bundledAgentFarm';
import { INSTALLED_REF, PROFILE_MANAGED_BY_PLUGIN } from './pluginFork';
import { forkGitDir, runGit, type GitRunner } from './pluginManagement';
import { ProfileEditor } from './profileEditor';
import { ProfileSyncHost, runProfileSyncCommand } from './profileSync';
import { ProfileSyncCoordinator, type ProfileSyncPeer } from './profileSyncCoordinator';
import { readProfileSync } from './profileSyncFile';

const execFileAsync = promisify(execFile);
const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  // Real path: Agent Farm records an installed folder's real path (/private/var/… on macOS).
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'pane-plugin-fork-')));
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

function fork(paneDir: string, plugin: string): (args: string[]) => Promise<string> {
  return args => runGit(['--git-dir', forkGitDir(agentFarmConfigRoot(paneDir), plugin), ...args], { isolated: true });
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), content);
  }
}

/** Every file under a folder, with its bytes. */
function snapshot(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const visit = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) visit(full);
      else files.set(path.relative(root, full), readFileSync(full).toString('base64'));
    }
  };
  visit(root);
  return files;
}

/** dcouple's orchestra, in a source repository (a local bare repo standing in for GitHub), packed and installed as from GitHub. */
async function publishOrchestra(): Promise<{ origin: string; checkout: string; commit: string }> {
  const origin = path.join(tempDir(), 'orchestra.git');
  await git(path.dirname(origin), ['init', '-q', '--bare', '--initial-branch=main', origin]);
  const checkout = path.join(tempDir(), 'orchestra');
  writeFiles(checkout, {
    'plugin.yaml': 'name: orchestra\nversion: 0.1.10\ncli_major: 0\n',
    'profiles/overseer.yaml': 'agent: overseer\n',
    'agents/overseer.md': '---\nharness: claude\nmodel: claude-opus-5-5\ndescription: Watches a fleet of agents overnight\nskills: [triage]\n---\n\n# Overseer\n\nMarker: APPLE\n',
    'skills/triage/SKILL.md': '---\nname: triage\ndescription: Group failures by repo\n---\n\nTriage.\n',
  });
  await git(checkout, ['init', '-q', '--initial-branch=main']);
  await git(checkout, ['add', '-A']);
  await git(checkout, ['commit', '-q', '--no-verify', '-m', 'first']);
  await git(checkout, ['remote', 'add', 'origin', origin]);
  await git(checkout, ['push', '-q', 'origin', 'main']);
  return { origin, checkout, commit: (await git(checkout, ['rev-parse', 'HEAD'])).trim() };
}

async function installOrchestra(paneDir: string, checkout: string): Promise<void> {
  const packed = path.join(tempDir(), 'pack');
  await agentFarm(paneDir, ['plugin', 'pack', checkout, packed]);
  await agentFarm(paneDir, ['plugin', 'install', packed]);
}

/** One computer, wired as ipc/profiles.ts wires it: changes under sync's lock, management recorded by the host. */
interface Computer {
  name: string;
  id: string;
  paneDir: string;
  host: ProfileSyncHost;
  editor: ProfileEditor;
}

function computer(name: string, id: string, paneDir = tempDir(), run?: AgentFarmRunner, git?: GitRunner): Computer {
  const host = new ProfileSyncHost({ paneDir, machine: () => id, name: () => name, bundle, run, git });
  const editor = new ProfileEditor({
    paneDir,
    machine: () => name,
    bundle,
    run,
    git,
    exclusive: (plugin, work) => host.exclusive(plugin, work),
    steady: work => host.steady(work),
    classify: () => host.migrate(),
    replacing: work => host.replacing(work),
    setManagement: (plugin, management) => host.setManagement(plugin, management),
  });
  return { name, id, paneDir, host, editor };
}

function peer(target: Computer): ProfileSyncPeer {
  return {
    key: `machine-${target.name}`,
    name: target.name,
    async invoke(channel, args) {
      const answer = await runProfileSyncCommand(target.host, channel, JSON.parse(JSON.stringify(args[0] ?? null)));
      return JSON.parse(JSON.stringify(answer ?? null));
    },
  };
}

/** One sync round run from `here`'s desktop. */
async function syncRound(here: Computer, others: Computer[]): Promise<void> {
  await new ProfileSyncCoordinator({ local: here.host, peers: () => others.map(peer), machine: () => here.id }).syncNow();
}

const OVERSEER = 'agents/overseer.md';

/** Git as Pane runs it, except that a fork's ordinary commits fail while `broken.commit` is set (an unwritable Git folder). */
function breakableGit(broken: { commit: boolean }): GitRunner {
  return (args, options) => broken.commit && args.includes('commit') && !args.includes('--allow-empty')
    ? Promise.reject(new Error('fatal: Unable to create index.lock: Permission denied'))
    : runGit(args, options);
}

describe('Fork to edit, saves as commits, and going back (T-164 Phase 2)', { timeout: 120_000 }, () => {
  it('a plugin installed from its source after the management pass is read-only before any refresh classifies it (review MF-1)', async () => {
    const { checkout } = await publishOrchestra();
    const a = computer('studio', 'a-id');
    await a.host.migrate();
    // Installed outside Pane after the pass, with no refresh since: sync.json has no record of it yet.
    await installOrchestra(a.paneDir, checkout);
    const configRoot = agentFarmConfigRoot(a.paneDir);
    expect((await readProfileSync(configRoot)).plugins.orchestra?.managedBy).toBeUndefined();
    const valid = readFileSync(path.join(configRoot, 'plugins', 'orchestra', OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: MINE');
    await expect(a.editor.save('orchestra', [{ path: OVERSEER, content: valid }])).rejects.toMatchObject({ code: PROFILE_MANAGED_BY_PLUGIN });
    await expect(a.editor.newFile('orchestra', 'overseer', 'skill', 'pager')).rejects.toMatchObject({ code: PROFILE_MANAGED_BY_PLUGIN });
    expect(readFileSync(path.join(configRoot, 'plugins', 'orchestra', OVERSEER), 'utf8')).toContain('Marker: APPLE');
    // The save classified it, with the same classifier the pass uses, and recorded it.
    expect((await readProfileSync(configRoot)).plugins.orchestra?.managedBy).toBe('plugin');
  });

  it('refuses a save to a plugin someone else manages, and Edit details still works without forking', async () => {
    const { checkout } = await publishOrchestra();
    const a = computer('studio', 'a-id');
    await installOrchestra(a.paneDir, checkout);
    await a.host.migrate();
    const configRoot = agentFarmConfigRoot(a.paneDir);
    expect((await readProfileSync(configRoot)).plugins.orchestra.managedBy).toBe('plugin');

    const refused = a.editor.save('orchestra', [{ path: OVERSEER, content: 'changed\n' }]);
    await expect(refused).rejects.toBeInstanceOf(PaneError);
    await expect(refused).rejects.toMatchObject({ code: PROFILE_MANAGED_BY_PLUGIN });
    expect(readFileSync(path.join(configRoot, 'plugins', 'orchestra', OVERSEER), 'utf8')).toContain('Marker: APPLE');
    // New subagent / skill / reference saves too, so it is refused the same way.
    await expect(a.editor.newFile('orchestra', 'overseer', 'skill', 'pager')).rejects.toMatchObject({ code: PROFILE_MANAGED_BY_PLUGIN });

    const details = await a.editor.setDetails('orchestra', 'overseer', { title: 'Night watch', description: '' });
    expect(details.plugin.profiles[0].title).toBe('Night watch');
    expect((await readProfileSync(configRoot)).plugins.orchestra.managedBy).toBe('plugin');
    expect(existsSync(forkGitDir(configRoot, 'orchestra'))).toBe(false);
  });

  it('forks the whole plugin, commits each save as its own commit, and goes back to the source byte for byte', async () => {
    const { checkout, commit, origin } = await publishOrchestra();
    const a = computer('studio', 'a-id');
    await installOrchestra(a.paneDir, checkout);
    await a.host.migrate();
    const configRoot = agentFarmConfigRoot(a.paneDir);
    const root = path.join(configRoot, 'plugins', 'orchestra');
    const installed = snapshot(root);
    const before = (await readProfileSync(configRoot)).plugins.orchestra;

    const forked = await a.editor.fork('orchestra');
    expect(forked.plugin.management).toMatchObject({ managedBy: 'me', source: { repository: origin, commit }, base: { version: '0.1.10', commit } });
    const record = (await readProfileSync(configRoot)).plugins.orchestra;
    // A new save, so the other computers take it at the next sync even though no file's sync hash changed.
    expect(record.savedAt).toBeGreaterThan(before.savedAt);
    expect(record.hash).toBe(before.hash);
    const history = fork(a.paneDir, 'orchestra');
    expect((await history(['log', '--format=%s'])).trim().split('\n')).toEqual([
      'Fork orchestra: plugin.yaml without the pack\'s checksums, so your edits validate',
      `orchestra 0.1.10 as installed from ${sourceLabel({ repository: origin, commit })} (${commit.slice(0, 7)})`,
    ]);
    expect(readFileSync(path.join(root, 'plugin.yaml'), 'utf8')).not.toContain('checksums');
    expect(await history(['show', `${INSTALLED_REF}:plugin.yaml`])).toContain('checksums');
    // Through the fork's checksums filter (Phase 1 F1), a fresh fork shows no change of yours.
    expect((await history(['status', '--porcelain'])).trim()).toBe('');

    const text = readFileSync(path.join(root, OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: MINE');
    await a.editor.save('orchestra', [{ path: OVERSEER, content: text }]);
    expect((await history(['show', '--name-only', '--format=%s', 'HEAD'])).trim().split('\n')).toEqual([`Edit ${OVERSEER}`, '', OVERSEER]);
    await agentFarm(a.paneDir, ['plugin', 'validate', root]);
    // A new skill is one save, so one commit with both files.
    await a.editor.newFile('orchestra', 'overseer', 'skill', 'pager');
    expect((await history(['show', '--name-only', '--format=', 'HEAD'])).trim().split('\n').sort()).toEqual([OVERSEER, 'skills/pager/SKILL.md']);

    const returned = await a.editor.returnToSource('orchestra');
    expect(returned.plugin.management).toEqual({ managedBy: 'plugin', source: { repository: origin, commit }, profiles: ['overseer'] });
    expect(snapshot(root)).toEqual(installed);
    expect(await history(['log', '--format=%s', '-1'])).toContain('Back to managed by');
    expect(await history(['log', '--format=%s'])).toContain(`Edit ${OVERSEER}`);
    expect(await history(['show', `HEAD~2:${OVERSEER}`])).toContain('Marker: MINE');
    // Read-only again.
    await expect(a.editor.save('orchestra', [{ path: OVERSEER, content: text }])).rejects.toMatchObject({ code: PROFILE_MANAGED_BY_PLUGIN });
  });

  it('forking again after going back keeps the earlier history', async () => {
    const { checkout } = await publishOrchestra();
    const a = computer('studio', 'a-id');
    await installOrchestra(a.paneDir, checkout);
    await a.host.migrate();
    await a.editor.fork('orchestra');
    await a.editor.returnToSource('orchestra');
    const commits = Number((await fork(a.paneDir, 'orchestra')(['rev-list', '--count', 'HEAD'])).trim());
    await a.editor.fork('orchestra');
    expect(Number((await fork(a.paneDir, 'orchestra')(['rev-list', '--count', 'HEAD'])).trim())).toBeGreaterThan(commits);
    expect((await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra.managedBy).toBe('me');
  });

  it('a fork Pane made from your edits on its first run goes back through its source, fetched and packed again', async () => {
    const { checkout } = await publishOrchestra();
    const a = computer('studio', 'a-id');
    await installOrchestra(a.paneDir, checkout);
    const root = path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra');
    const installed = snapshot(root);
    writeFileSync(path.join(root, OVERSEER), readFileSync(path.join(root, OVERSEER), 'utf8').replace('APPLE', 'EDITED'));
    await a.host.migrate();
    expect((await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra.managedBy).toBe('me');
    expect(await fork(a.paneDir, 'orchestra')(['rev-parse', '--verify', '-q', INSTALLED_REF]).catch(() => 'none')).toBe('none');
    // The first save in that fork is a commit of the file saved only: plugin.yaml loses its
    // checksums the way the fork's filter reads it, so it isn't a change.
    const edited = readFileSync(path.join(root, OVERSEER), 'utf8').replace('EDITED', 'SAVED');
    await a.editor.save('orchestra', [{ path: OVERSEER, content: edited }]);
    expect((await fork(a.paneDir, 'orchestra')(['show', '--name-only', '--format=', 'HEAD'])).trim()).toBe(OVERSEER);
    expect((await fork(a.paneDir, 'orchestra')(['status', '--porcelain'])).trim()).toBe('');

    await a.editor.returnToSource('orchestra');
    expect(snapshot(root)).toEqual(installed);
    expect((await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra.managedBy).toBe('plugin');
  });

  it('Go back keeps your copy when its receipt can\'t be moved aside, and keeps the copy set aside when even putting it back fails (review MF-3)', async () => {
    const { checkout } = await publishOrchestra();
    const a = computer('studio', 'a-id');
    await installOrchestra(a.paneDir, checkout);
    const configRoot = agentFarmConfigRoot(a.paneDir);
    const root = path.join(configRoot, 'plugins', 'orchestra');
    const receipt = path.join(configRoot, '.plugins', 'orchestra.json');
    // A fork made from your edits on the first run goes back through installFromSource and installSetAside.
    writeFileSync(path.join(root, OVERSEER), readFileSync(path.join(root, OVERSEER), 'utf8').replace('APPLE', 'EDITED'));
    await a.host.migrate();
    const yours = snapshot(root);
    const receiptBytes = readFileSync(receipt, 'utf8');

    const rename = fsPromises.rename.bind(fsPromises);
    const failing = { into: false };
    // The receipt held open (Windows EBUSY): its move aside, the second rename, fails; with `into`,
    // so does moving the plugin back.
    const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
      if (String(from) === receipt || (failing.into && String(to) === root)) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return rename(from, to);
    });
    try {
      await expect(a.editor.returnToSource('orchestra')).rejects.toMatchObject({ code: 'PROFILE_RETURN_FAILED' });
      expect(snapshot(root)).toEqual(yours);
      expect(readFileSync(receipt, 'utf8')).toBe(receiptBytes);
      expect((await readProfileSync(configRoot)).plugins.orchestra.managedBy).toBe('me');

      failing.into = true;
      const refused = await a.editor.returnToSource('orchestra').catch((error: PaneError) => error);
      expect(refused).toMatchObject({ code: 'PROFILE_RETURN_ROLLBACK' });
      const kept = /kept in (\S+)\./.exec(refused instanceof PaneError ? refused.message : '')?.[1] ?? '';
      expect(snapshot(path.join(kept, 'plugin'))).toEqual(yours);
    } finally {
      spy.mockRestore();
    }
  });

  it('a plugin with no source has nowhere to go back to', async () => {
    const a = computer('studio', 'a-id');
    const made = path.join(tempDir(), 'standup');
    writeFiles(made, { 'plugin.yaml': 'name: standup\nversion: 0.1.0\ncli_major: 0\n', 'profiles/standup.yaml': 'agent: standup\n', 'agents/standup.md': '---\nharness: claude\nmodel: claude-opus-5-5\ndescription: Morning summary\n---\n\n# Standup\n' });
    await agentFarm(a.paneDir, ['plugin', 'install', made]);
    rmSync(made, { recursive: true, force: true });
    await a.host.migrate();
    await expect(a.editor.returnToSource('standup')).rejects.toMatchObject({ code: 'PROFILE_NO_SOURCE' });
  });

  it('greenfield forks too, and goes back to the copy Pane ships', async () => {
    const a = computer('studio', 'a-id');
    expect((await installBundledAgentFarm({ paneDir: a.paneDir, bundle, log: () => undefined })).state).toBe('ready');
    await a.host.migrate();
    const configRoot = agentFarmConfigRoot(a.paneDir);
    const root = path.join(configRoot, 'plugins', 'greenfield');
    const installed = snapshot(root);
    const profile = (await a.editor.list()).plugins.find(plugin => plugin.name === 'greenfield')?.profiles[0];
    if (!profile) throw new Error('Expected a greenfield profile');
    await expect(a.editor.save('greenfield', [{ path: profile.entry, content: 'x' }])).rejects.toMatchObject({ code: PROFILE_MANAGED_BY_PLUGIN });

    await a.editor.fork('greenfield');
    expect((await readProfileSync(configRoot)).plugins.greenfield).toMatchObject({ state: 'saved', managedBy: 'me' });
    const identity = readFileSync(path.join(root, profile.entry), 'utf8');
    await a.editor.save('greenfield', [{ path: profile.entry, content: `${identity}\nYours now.\n` }]);
    expect((await fork(a.paneDir, 'greenfield')(['log', '-1', '--format=%s'])).trim()).toBe(`Edit ${profile.entry}`);

    await a.editor.returnToSource('greenfield');
    expect(snapshot(root)).toEqual(installed);
    expect((await readProfileSync(configRoot)).plugins.greenfield).toMatchObject({ state: 'pane', managedBy: 'plugin' });
    expect(await fork(a.paneDir, 'greenfield')(['log', '--format=%s'])).toContain(`Edit ${profile.entry}`);
  });

  it('a list read while a synced save is being installed waits for it, so the plugin never drops out (QA F-1)', async () => {
    const { checkout } = await publishOrchestra();
    // A list starts the moment A's sync installs the arriving save, while orchestra is set aside. It
    // is chained outside the sync, as the screen's poll is, not inside the lock's work (which the
    // lock lets through at once), and it gets a moment to read before the install goes on.
    let installing = false;
    let opened: () => void = () => undefined;
    const runner: AgentFarmRunner = async process => {
      if (installing && process.args[1] === 'plugin' && process.args[2] === 'install') {
        installing = false;
        opened();
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      return runAgentFarm(process);
    };
    const a = computer('studio', 'a-id', tempDir(), runner);
    const b = computer('laptop', 'b-id');
    await installOrchestra(a.paneDir, checkout);
    await installOrchestra(b.paneDir, checkout);
    await a.host.migrate();
    await b.host.migrate();
    await a.editor.fork('orchestra');
    await syncRound(a, [b]);
    const bRoot = path.join(agentFarmConfigRoot(b.paneDir), 'plugins', 'orchestra');
    await b.editor.save('orchestra', [{ path: OVERSEER, content: readFileSync(path.join(bRoot, OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: FROM-B') }]);
    const listing = new Promise<void>(resolve => { opened = resolve; }).then(() => a.editor.list());
    installing = true;
    await syncRound(a, [b]);
    const overview = await listing;
    expect(overview.error).toBeUndefined();
    expect(overview.plugins.find(plugin => plugin.name === 'orchestra')?.management?.managedBy).toBe('me');
    expect(readFileSync(path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra', OVERSEER), 'utf8')).toContain('Marker: FROM-B');
  });

  it('a save whose commit fails is not kept, leaves nothing staged, and the next save commits only itself (review MF-2)', async () => {
    const { checkout } = await publishOrchestra();
    const broken = { commit: false };
    const a = computer('studio', 'a-id', tempDir(), undefined, breakableGit(broken));
    await installOrchestra(a.paneDir, checkout);
    await a.host.migrate();
    await a.editor.fork('orchestra');
    const root = path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra');
    const history = fork(a.paneDir, 'orchestra');
    const before = readFileSync(path.join(root, OVERSEER), 'utf8');

    broken.commit = true;
    await expect(a.editor.save('orchestra', [{ path: OVERSEER, content: before.replace('Marker: APPLE', 'Marker: LOST') }]))
      .rejects.toMatchObject({ code: 'PROFILE_HISTORY_FAILED' });
    expect(readFileSync(path.join(root, OVERSEER), 'utf8')).toBe(before);
    expect((await history(['diff', '--cached', '--name-only'])).trim()).toBe('');

    broken.commit = false;
    const skill = 'skills/triage/SKILL.md';
    await a.editor.save('orchestra', [{ path: skill, content: readFileSync(path.join(root, skill), 'utf8').replace('Triage.', 'Triage, kept.') }]);
    expect((await history(['show', '--name-only', '--format=%s', 'HEAD'])).trim().split('\n')).toEqual([`Edit ${skill}`, '', skill]);
  });

  it('Go back stops, files as they were, when your latest changes can\'t be kept in the history first (review MF-2)', async () => {
    const { checkout } = await publishOrchestra();
    const broken = { commit: false };
    const a = computer('studio', 'a-id', tempDir(), undefined, breakableGit(broken));
    await installOrchestra(a.paneDir, checkout);
    await a.host.migrate();
    await a.editor.fork('orchestra');
    const root = path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra');
    // An edit outside Pane, not yet in the history.
    const outside = readFileSync(path.join(root, OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: OUTSIDE');
    writeFileSync(path.join(root, OVERSEER), outside);

    broken.commit = true;
    await expect(a.editor.returnToSource('orchestra')).rejects.toMatchObject({ code: 'PROFILE_HISTORY_FAILED' });
    expect(readFileSync(path.join(root, OVERSEER), 'utf8')).toBe(outside);
    expect((await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra.managedBy).toBe('me');

    broken.commit = false;
    await a.editor.returnToSource('orchestra');
    expect(await fork(a.paneDir, 'orchestra')(['log', '--format=%s'])).toContain('Your changes to orchestra before going back to the original');
  });

  it('a synced save whose history commit fails isn\'t recorded as here, and the next round applies it, commit and all (review MF-2)', async () => {
    const { checkout } = await publishOrchestra();
    const broken = { commit: false };
    const a = computer('studio', 'a-id', tempDir(), undefined, breakableGit(broken));
    const b = computer('laptop', 'b-id');
    await installOrchestra(a.paneDir, checkout);
    await installOrchestra(b.paneDir, checkout);
    await a.host.migrate();
    await b.host.migrate();
    await a.editor.fork('orchestra');
    await syncRound(a, [b]);
    const bRoot = path.join(agentFarmConfigRoot(b.paneDir), 'plugins', 'orchestra');
    await b.editor.save('orchestra', [{ path: OVERSEER, content: readFileSync(path.join(bRoot, OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: FROM-B') }]);
    const saved = (await readProfileSync(agentFarmConfigRoot(b.paneDir))).plugins.orchestra;
    const aRoot = path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra');
    const history = fork(a.paneDir, 'orchestra');
    const head = (await history(['rev-parse', 'HEAD'])).trim();

    broken.commit = true;
    await syncRound(a, [b]).catch(() => undefined);
    expect(readFileSync(path.join(aRoot, OVERSEER), 'utf8')).toContain('Marker: APPLE');
    expect((await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra.hash).not.toBe(saved.hash);
    expect((await history(['rev-parse', 'HEAD'])).trim()).toBe(head);

    broken.commit = false;
    await syncRound(a, [b]);
    expect(readFileSync(path.join(aRoot, OVERSEER), 'utf8')).toContain('Marker: FROM-B');
    expect((await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra.hash).toBe(saved.hash);
    expect((await history(['log', '-1', '--format=%s'])).trim()).toBe('Synced from laptop');
  });

  it('a list read isn\'t held up by Go back\'s slow source fetch, only by the moment the plugin is replaced (review SF-5)', async () => {
    const { checkout } = await publishOrchestra();
    let reached: () => void = () => undefined;
    const fetching = new Promise<void>(resolve => { reached = resolve; });
    let release: () => void = () => undefined;
    const released = new Promise<void>(resolve => { release = resolve; });
    // A slow remote, once Go back starts: the source fetch waits until the test lets it go.
    const slow = { on: false };
    const slowFetch: GitRunner = async (args, options) => {
      if (slow.on && args.includes('fetch')) { reached(); await released; }
      return runGit(args, options);
    };
    const a = computer('studio', 'a-id', tempDir(), undefined, slowFetch);
    await installOrchestra(a.paneDir, checkout);
    const root = path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra');
    // A fork made from your edits on the first run has no installed commit: Go back fetches the source.
    writeFileSync(path.join(root, OVERSEER), readFileSync(path.join(root, OVERSEER), 'utf8').replace('APPLE', 'EDITED'));
    await a.host.migrate();

    slow.on = true;
    const back = a.editor.returnToSource('orchestra');
    await fetching;
    // Without the fix the list waits for the fetch, which waits for the test: it never comes back.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const listed = await Promise.race([a.editor.list(), new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 20_000); })]);
    clearTimeout(timer);
    expect(listed).toBeDefined();
    expect(listed?.plugins.find(plugin => plugin.name === 'orchestra')?.management?.managedBy).toBe('me');
    release();
    await back;
    expect((await a.editor.list()).plugins.find(plugin => plugin.name === 'orchestra')?.management?.managedBy).toBe('plugin');
  });

  it('a save refused after Git staged it and couldn\'t clear the index never reaches the next save\'s commit (review round 2 MF-1)', async () => {
    const { checkout } = await publishOrchestra();
    const broken = { on: false };
    // Git that, while broken, fails both the commit and any attempt to clear what it staged.
    const git: GitRunner = (args, options) => broken.on && ((args.includes('commit') && !args.includes('--allow-empty')) || args.includes('reset'))
      ? Promise.reject(new Error('fatal: Unable to create index.lock: File exists'))
      : runGit(args, options);
    const a = computer('studio', 'a-id', tempDir(), undefined, git);
    await installOrchestra(a.paneDir, checkout);
    await a.host.migrate();
    await a.editor.fork('orchestra');
    const root = path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra');
    const history = fork(a.paneDir, 'orchestra');
    const original = readFileSync(path.join(root, OVERSEER), 'utf8');

    broken.on = true;
    await expect(a.editor.save('orchestra', [{ path: OVERSEER, content: original.replace('Marker: APPLE', 'Marker: REFUSED') }]))
      .rejects.toMatchObject({ code: 'PROFILE_HISTORY_FAILED' });
    broken.on = false;
    const skill = 'skills/triage/SKILL.md';
    await a.editor.save('orchestra', [{ path: skill, content: readFileSync(path.join(root, skill), 'utf8').replace('Triage.', 'Triage, kept.') }]);
    expect((await history(['show', '--name-only', '--format=', 'HEAD'])).trim()).toBe(skill);
    expect(await history(['show', `HEAD:${OVERSEER}`])).toBe(original);
    expect((await history(['status', '--porcelain'])).trim()).toBe('');
  });

  it('Go back that fails writing the receipt, or a ref after its last commit, puts back your files, commit, refs and receipt (review round 2 SF-3)', async () => {
    const { checkout } = await publishOrchestra();
    const broken = { ref: false };
    // Git that, once, can't move refs/pane/installed (after Go back's own commit landed).
    const git: GitRunner = (args, options) => {
      if (broken.ref && args.includes('update-ref') && args.includes(INSTALLED_REF) && !args.includes('-d')) {
        broken.ref = false;
        return Promise.reject(new Error('fatal: cannot lock ref'));
      }
      return runGit(args, options);
    };
    const a = computer('studio', 'a-id', tempDir(), undefined, git);
    await installOrchestra(a.paneDir, checkout);
    await a.host.migrate();
    await a.editor.fork('orchestra');
    const configRoot = agentFarmConfigRoot(a.paneDir);
    const root = path.join(configRoot, 'plugins', 'orchestra');
    const receipt = path.join(configRoot, '.plugins', 'orchestra.json');
    await a.editor.save('orchestra', [{ path: OVERSEER, content: readFileSync(path.join(root, OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: MINE') }]);
    const history = fork(a.paneDir, 'orchestra');
    const yours = snapshot(root);
    const receiptBytes = readFileSync(receipt, 'utf8');
    const head = (await history(['rev-parse', 'HEAD'])).trim();
    const installed = (await history(['rev-parse', INSTALLED_REF])).trim();
    const unchanged = async () => {
      expect(snapshot(root)).toEqual(yours);
      expect(readFileSync(receipt, 'utf8')).toBe(receiptBytes);
      expect((await history(['rev-parse', 'HEAD'])).trim()).toBe(head);
      expect((await history(['rev-parse', INSTALLED_REF])).trim()).toBe(installed);
      expect((await readProfileSync(configRoot)).plugins.orchestra.managedBy).toBe('me');
    };

    // The receipt can't be written once the installed files are back.
    const writeFile = fsPromises.writeFile.bind(fsPromises);
    let failOnce = true;
    const spy = vi.spyOn(fsPromises, 'writeFile').mockImplementation(async (file, data, options) => {
      if (failOnce && String(file) === receipt) { failOnce = false; throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); }
      return writeFile(file, data, options);
    });
    try {
      await expect(a.editor.returnToSource('orchestra')).rejects.toMatchObject({ code: 'PROFILE_RETURN_FAILED' });
    } finally {
      spy.mockRestore();
    }
    await unchanged();

    broken.ref = true;
    await expect(a.editor.returnToSource('orchestra')).rejects.toMatchObject({ code: 'PROFILE_HISTORY_FAILED' });
    await unchanged();

    await a.editor.returnToSource('orchestra');
    expect((await readProfileSync(configRoot)).plugins.orchestra.managedBy).toBe('plugin');
  });

  it('greenfield\'s Go back keeps your copy when its receipt can\'t be moved aside, keeps the copy set aside when putting it back fails, and holds list reads off while it reinstalls (review round 2 SF-4, SF-5)', async () => {
    const a = computer('studio', 'a-id');
    expect((await installBundledAgentFarm({ paneDir: a.paneDir, bundle, log: () => undefined })).state).toBe('ready');
    await a.host.migrate();
    const configRoot = agentFarmConfigRoot(a.paneDir);
    const root = path.join(configRoot, 'plugins', 'greenfield');
    const receipt = path.join(configRoot, '.plugins', 'greenfield.json');
    await a.editor.fork('greenfield');
    const profile = (await a.editor.list()).plugins.find(plugin => plugin.name === 'greenfield')?.profiles[0];
    if (!profile) throw new Error('Expected a greenfield profile');
    await a.editor.save('greenfield', [{ path: profile.entry, content: `${readFileSync(path.join(root, profile.entry), 'utf8')}\nYours now.\n` }]);
    const yours = snapshot(root);
    const receiptBytes = readFileSync(receipt, 'utf8');
    const replacing = vi.spyOn(a.host, 'replacing');

    const rename = fsPromises.rename.bind(fsPromises);
    const failing = { into: false };
    const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
      if (String(from) === receipt || (failing.into && String(to) === root)) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return rename(from, to);
    });
    try {
      await expect(a.editor.returnToSource('greenfield')).rejects.toMatchObject({ code: 'PROFILE_RETURN_FAILED' });
      expect(snapshot(root)).toEqual(yours);
      expect(readFileSync(receipt, 'utf8')).toBe(receiptBytes);
      expect((await readProfileSync(configRoot)).plugins.greenfield.managedBy).toBe('me');
      expect(replacing).toHaveBeenCalled();

      failing.into = true;
      // Go back's own transaction sets greenfield aside (round 3), so its rollback names the copy.
      const refused = await a.editor.returnToSource('greenfield').catch((error: PaneError) => error);
      expect(refused).toMatchObject({ code: 'PROFILE_RETURN_ROLLBACK' });
      const kept = /kept in (\S+)\./.exec(refused instanceof PaneError ? refused.message : '')?.[1] ?? '';
      expect(snapshot(path.join(kept, 'plugin'))).toEqual(yours);
    } finally {
      spy.mockRestore();
      replacing.mockRestore();
    }
  });

  it('a list read and a replacement started together never both run (review round 2 SF-5)', async () => {
    const a = computer('studio', 'a-id');
    const order: string[] = [];
    let finishRead: () => void = () => undefined;
    const reading = new Promise<void>(resolve => { finishRead = resolve; });
    const read = a.host.steady(async () => { order.push('read'); await reading; order.push('read done'); });
    const replace = a.host.replacing(async () => { order.push('replace'); });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(order).toEqual(['read']);
    finishRead();
    await Promise.all([read, replace]);
    expect(order).toEqual(['read', 'read done', 'replace']);
  });

  it('Go back pressed on the computer that received the fork, with no edit, puts back the source\'s bytes on the one that forked (review round 2 SF-2)', async () => {
    const { checkout } = await publishOrchestra();
    const a = computer('studio', 'a-id');
    const b = computer('laptop', 'b-id');
    await installOrchestra(a.paneDir, checkout);
    await installOrchestra(b.paneDir, checkout);
    const aRoot = path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra');
    const bRoot = path.join(agentFarmConfigRoot(b.paneDir), 'plugins', 'orchestra');
    const pack = snapshot(aRoot);
    const packOnB = snapshot(bRoot);
    const receipt = (computer: Computer) => readFileSync(path.join(agentFarmConfigRoot(computer.paneDir), '.plugins', 'orchestra.json'), 'utf8');
    const receipts = { a: receipt(a), b: receipt(b) };
    await a.host.migrate();
    await b.host.migrate();
    await syncRound(a, [b]);

    await a.editor.fork('orchestra');
    expect(readFileSync(path.join(aRoot, 'plugin.yaml'), 'utf8')).not.toContain('checksums');
    await syncRound(a, [b]);
    expect((await readProfileSync(agentFarmConfigRoot(b.paneDir))).plugins.orchestra.managedBy).toBe('me');

    await b.editor.returnToSource('orchestra');
    expect(snapshot(bRoot)).toEqual(packOnB);
    await syncRound(a, [b]);
    expect((await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra.managedBy).toBe('plugin');
    expect(snapshot(aRoot)).toEqual(pack);
    expect(receipt(a)).toBe(receipts.a);
    expect(receipt(b)).toBe(receipts.b);
  });

  it('Go back stops, nothing changed, when it can\'t read a ref it would put back (review round 3 MF-1)', async () => {
    const { checkout } = await publishOrchestra();
    const broken = { on: false };
    // While broken, Git can read neither the kept receipt's ref nor finish Go back's last commit.
    const git: GitRunner = (args, options) => broken.on && (args.includes('for-each-ref') || (args.includes('rev-parse') && args.includes('refs/pane/installed-receipt')) || (args.includes('commit') && args.includes('--allow-empty')))
      ? Promise.reject(new Error('fatal: unable to read refs'))
      : runGit(args, options);
    const a = computer('studio', 'a-id', tempDir(), undefined, git);
    await installOrchestra(a.paneDir, checkout);
    await a.host.migrate();
    await a.editor.fork('orchestra');
    const configRoot = agentFarmConfigRoot(a.paneDir);
    const root = path.join(configRoot, 'plugins', 'orchestra');
    await a.editor.save('orchestra', [{ path: OVERSEER, content: readFileSync(path.join(root, OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: MINE') }]);
    const history = fork(a.paneDir, 'orchestra');
    const kept = (await history(['rev-parse', 'refs/pane/installed-receipt'])).trim();
    const yours = snapshot(root);

    broken.on = true;
    await expect(a.editor.returnToSource('orchestra')).rejects.toMatchObject({ code: expect.stringMatching(/^PROFILE_(RETURN|HISTORY)_FAILED$/) });
    broken.on = false;
    expect((await history(['rev-parse', 'refs/pane/installed-receipt'])).trim()).toBe(kept);
    expect(snapshot(root)).toEqual(yours);
    expect((await readProfileSync(configRoot)).plugins.orchestra.managedBy).toBe('me');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('Go back with a receipt it can\'t read stops after the fetch, before it moves anything, and the receipt stays (review round 3 MF-1, round 4 SF-2)', async () => {
    const { checkout } = await publishOrchestra();
    const a = computer('studio', 'a-id');
    await installOrchestra(a.paneDir, checkout);
    const configRoot = agentFarmConfigRoot(a.paneDir);
    const root = path.join(configRoot, 'plugins', 'orchestra');
    const receipt = path.join(configRoot, '.plugins', 'orchestra.json');
    // A fork made from your edits on the first run goes back through its source, fetched.
    writeFileSync(path.join(root, OVERSEER), readFileSync(path.join(root, OVERSEER), 'utf8').replace('APPLE', 'EDITED'));
    await a.host.migrate();
    const receiptBytes = readFileSync(receipt, 'utf8');
    const yours = snapshot(root);

    chmodSync(receipt, 0o000);
    try {
      await expect(a.editor.returnToSource('orchestra')).rejects.toMatchObject({ code: 'PROFILE_RETURN_FAILED', message: expect.stringContaining('Nothing was changed') });
    } finally {
      if (existsSync(receipt)) chmodSync(receipt, 0o644);
    }
    expect(readFileSync(receipt, 'utf8')).toBe(receiptBytes);
    expect(snapshot(root)).toEqual(yours);
    expect((await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra.managedBy).toBe('me');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('Go back stops, nothing changed, on a ref file Git can\'t read, where Git itself would print nothing and succeed (review round 4 SF-2)', async () => {
    const { checkout } = await publishOrchestra();
    const a = computer('studio', 'a-id');
    await installOrchestra(a.paneDir, checkout);
    await a.host.migrate();
    await a.editor.fork('orchestra');
    const configRoot = agentFarmConfigRoot(a.paneDir);
    const root = path.join(configRoot, 'plugins', 'orchestra');
    await a.editor.save('orchestra', [{ path: OVERSEER, content: readFileSync(path.join(root, OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: MINE') }]);
    const refFile = path.join(forkGitDir(configRoot, 'orchestra'), 'refs', 'pane', 'installed-receipt');
    expect(existsSync(refFile)).toBe(true);
    const refBytes = readFileSync(refFile, 'utf8');
    const yours = snapshot(root);

    chmodSync(refFile, 0o000);
    try {
      await expect(a.editor.returnToSource('orchestra')).rejects.toMatchObject({ code: 'PROFILE_RETURN_FAILED', message: expect.stringContaining('Nothing was changed') });
    } finally {
      chmodSync(refFile, 0o644);
    }
    expect(readFileSync(refFile, 'utf8')).toBe(refBytes);
    expect(snapshot(root)).toEqual(yours);
    expect((await readProfileSync(configRoot)).plugins.orchestra.managedBy).toBe('me');
  });

  it('greenfield\'s Go back keeps your folder aside when the install marker can\'t be removed, so the next start never removes it (review round 4 MF-1)', async () => {
    const failing = { install: false };
    const run: AgentFarmRunner = process => failing.install && process.args.includes('install') ? Promise.reject(new Error('install failed')) : runAgentFarm(process);
    const a = computer('studio', 'a-id', tempDir(), run);
    expect((await installBundledAgentFarm({ paneDir: a.paneDir, bundle, log: () => undefined })).state).toBe('ready');
    await a.host.migrate();
    const configRoot = agentFarmConfigRoot(a.paneDir);
    const root = path.join(configRoot, 'plugins', 'greenfield');
    const marker = path.join(configRoot, 'pane-installing.json');
    await a.editor.fork('greenfield');
    const profile = (await a.editor.list()).plugins.find(plugin => plugin.name === 'greenfield')?.profiles[0];
    if (!profile) throw new Error('Expected a greenfield profile');
    await a.editor.save('greenfield', [{ path: profile.entry, content: `${readFileSync(path.join(root, profile.entry), 'utf8')}\nYours now.\n` }]);
    const yours = snapshot(root);

    // The reinstall fails, and the marker it wrote can't be removed.
    failing.install = true;
    const rm = fsPromises.rm.bind(fsPromises);
    const spy = vi.spyOn(fsPromises, 'rm').mockImplementation(async (target, options) => {
      if (String(target) === marker) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      return rm(target, options);
    });
    let refused: unknown;
    try {
      refused = await a.editor.returnToSource('greenfield').catch((error: PaneError) => error);
    } finally {
      spy.mockRestore();
      failing.install = false;
    }
    expect(refused).toMatchObject({ code: 'PROFILE_RETURN_ROLLBACK' });
    expect(existsSync(marker)).toBe(true);
    const kept = /kept in (\S+)\./.exec(refused instanceof PaneError ? refused.message : '')?.[1] ?? '';
    // The next step keeps the backup and clears the marker before anything goes back (review round 5).
    const next = refused instanceof PaneError ? refused.next ?? '' : '';
    expect(next).toContain(`Keep ${kept} as it is`);
    expect(next.indexOf(`delete ${marker}`)).toBeGreaterThan(-1);
    expect(next.indexOf(`delete ${marker}`)).toBeLessThan(next.indexOf(`copy ${path.join(kept, 'plugin')}`));
    expect(next).not.toMatch(/restart Pane/);
    expect(snapshot(path.join(kept, 'plugin'))).toEqual(yours);

    // The next start removes the live half-install the marker names; your folder stays aside.
    await installBundledAgentFarm({ paneDir: a.paneDir, bundle, log: () => undefined });
    expect(snapshot(path.join(kept, 'plugin'))).toEqual(yours);
  });

  it('Restore that can\'t put greenfield\'s receipt back keeps your edited folder aside, and the next start never removes it (review round 3 MF-2)', async () => {
    const paneDir = tempDir();
    expect((await installBundledAgentFarm({ paneDir, bundle, log: () => undefined })).state).toBe('ready');
    const configRoot = agentFarmConfigRoot(paneDir);
    const root = path.join(configRoot, 'plugins', 'greenfield');
    const receipt = path.join(configRoot, '.plugins', 'greenfield.json');
    const profile = readdirSync(path.join(root, 'profiles')).find(file => file.endsWith('.yaml'));
    if (!profile) throw new Error('Expected a greenfield profile');
    writeFileSync(path.join(root, 'profiles', profile), `${readFileSync(path.join(root, 'profiles', profile), 'utf8')}\n# yours\n`);
    const yours = snapshot(root);

    // The install fails, and so does moving the receipt back.
    const failingInstall: AgentFarmRunner = process => process.args.includes('install') ? Promise.reject(new Error('install failed')) : runAgentFarm(process);
    const rename = fsPromises.rename.bind(fsPromises);
    const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === receipt) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return rename(from, to);
    });
    let refused: unknown;
    try {
      refused = await reinstallBundledPlugin(paneDir, 'greenfield', bundle, failingInstall).catch((error: PaneError) => error);
    } finally {
      spy.mockRestore();
    }
    expect(refused).toMatchObject({ code: 'AGENT_FARM_RESTORE_ROLLBACK' });
    const kept = /kept in (\S+)\./.exec(refused instanceof PaneError ? refused.message : '')?.[1] ?? '';
    expect(snapshot(path.join(kept, 'plugin'))).toEqual(yours);

    // The next start finishes the interrupted install; the edited folder stays where the error said.
    await installBundledAgentFarm({ paneDir, bundle, log: () => undefined });
    expect(snapshot(path.join(kept, 'plugin'))).toEqual(yours);
  });

  it('a failed Go back keeps your folder aside until its history is written, so no file the source added is left behind (review round 3 SF-3)', async () => {
    const { checkout } = await publishOrchestra();
    const notes = 'skills/triage/NOTES.md';
    writeFiles(checkout, { [notes]: 'Notes the source ships.\n' });
    await git(checkout, ['add', '-A']);
    await git(checkout, ['commit', '-q', '--no-verify', '-m', 'notes']);
    await git(checkout, ['push', '-q', 'origin', 'main']);
    const broken = { add: false };
    // Once: Go back's final staging (byte for byte, past the checksums filter) fails.
    const runner: GitRunner = (args, options) => {
      if (broken.add && args.includes('add') && args.includes('filter.pane-checksums.clean=cat')) {
        broken.add = false;
        return Promise.reject(new Error('fatal: Unable to create index.lock'));
      }
      return runGit(args, options);
    };
    const a = computer('studio', 'a-id', tempDir(), undefined, runner);
    await installOrchestra(a.paneDir, checkout);
    const root = path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra');
    expect(existsSync(path.join(root, notes))).toBe(true);
    // Your fork, made from your edits on the first run, doesn't have the source's notes.
    rmSync(path.join(root, notes));
    await a.host.migrate();
    expect((await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra.managedBy).toBe('me');
    const yours = snapshot(root);

    broken.add = true;
    await expect(a.editor.returnToSource('orchestra')).rejects.toMatchObject({ code: 'PROFILE_HISTORY_FAILED' });
    expect(snapshot(root)).toEqual(yours);
    expect((await fork(a.paneDir, 'orchestra')(['status', '--porcelain'])).trim()).toBe('');
  });

  it('a list read waits while Go back checks out the installed commit, not before (review round 3 SF-4)', async () => {
    const { checkout } = await publishOrchestra();
    let paused: () => void = () => undefined;
    const reached = new Promise<void>(resolve => { paused = resolve; });
    let release: () => void = () => undefined;
    const released = new Promise<void>(resolve => { release = resolve; });
    const pause = { on: false };
    const runner: GitRunner = async (args, options) => {
      if (pause.on && args.includes('checkout-index')) { pause.on = false; paused(); await released; }
      return runGit(args, options);
    };
    const a = computer('studio', 'a-id', tempDir(), undefined, runner);
    await installOrchestra(a.paneDir, checkout);
    await a.host.migrate();
    await a.editor.fork('orchestra');
    const root = path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra');
    await a.editor.save('orchestra', [{ path: OVERSEER, content: readFileSync(path.join(root, OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: MINE') }]);

    pause.on = true;
    const back = a.editor.returnToSource('orchestra');
    await reached;
    let listed = false;
    const list = a.editor.list().then(result => { listed = true; return result; });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(listed).toBe(false);
    release();
    await back;
    expect((await list).plugins.find(plugin => plugin.name === 'orchestra')).toBeDefined();
  });

  it('forks keep their refs as files even where Git defaults to reftable, and Go back refuses a fork kept any other way (review round 5)', async () => {
    vi.stubEnv('GIT_DEFAULT_REF_FORMAT', 'reftable');
    try {
      const { checkout } = await publishOrchestra();
      const a = computer('studio', 'a-id');
      await installOrchestra(a.paneDir, checkout);
      await a.host.migrate();
      await a.editor.fork('orchestra');
      const configRoot = agentFarmConfigRoot(a.paneDir);
      const gitDir = forkGitDir(configRoot, 'orchestra');
      const root = path.join(configRoot, 'plugins', 'orchestra');
      expect(existsSync(path.join(gitDir, 'reftable'))).toBe(false);
      expect(existsSync(path.join(gitDir, 'refs', 'pane', 'installed'))).toBe(true);
      await a.editor.save('orchestra', [{ path: OVERSEER, content: readFileSync(path.join(root, OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: MINE') }]);
      const yours = snapshot(root);

      // A fork whose ref storage isn't files: refused, nothing changed.
      await runGit(['config', '--file', path.join(gitDir, 'config'), 'extensions.refStorage', 'reftable'], { isolated: true });
      await expect(a.editor.returnToSource('orchestra')).rejects.toMatchObject({ code: 'PROFILE_RETURN_FAILED', message: expect.stringContaining('keeps its refs as reftable') });
      expect(snapshot(root)).toEqual(yours);
      expect((await readProfileSync(configRoot)).plugins.orchestra.managedBy).toBe('me');
      await runGit(['config', '--file', path.join(gitDir, 'config'), '--unset', 'extensions.refStorage'], { isolated: true });

      await a.editor.returnToSource('orchestra');
      expect((await readProfileSync(configRoot)).plugins.orchestra.managedBy).toBe('plugin');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('two linked computers: a fork on A is managed by you on B after one round, and B\'s edit lands in A\'s history as Synced from B', async () => {
    const { checkout } = await publishOrchestra();
    const a = computer('studio', 'a-id');
    const b = computer('laptop', 'b-id');
    await installOrchestra(a.paneDir, checkout);
    await installOrchestra(b.paneDir, checkout);
    // The source's pack, byte for byte, as each installed it, and each one's receipt: what Go back
    // must put back on both computers (QA F-2, review SF-4).
    const pack = snapshot(path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra'));
    const packOnB = snapshot(path.join(agentFarmConfigRoot(b.paneDir), 'plugins', 'orchestra'));
    const receipt = (computer: Computer) => readFileSync(path.join(agentFarmConfigRoot(computer.paneDir), '.plugins', 'orchestra.json'), 'utf8');
    const receipts = { a: receipt(a), b: receipt(b) };
    await a.host.migrate();
    await b.host.migrate();
    await syncRound(a, [b]);
    expect((await readProfileSync(agentFarmConfigRoot(b.paneDir))).plugins.orchestra.managedBy).toBe('plugin');
    // Both had the same files, so the first round changed only records: A's copy is still the pack.
    expect(snapshot(path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra'))).toEqual(pack);

    await a.editor.fork('orchestra');
    await syncRound(a, [b]);
    const onB = (await readProfileSync(agentFarmConfigRoot(b.paneDir))).plugins.orchestra;
    expect(onB).toMatchObject({ managedBy: 'me', machine: 'a-id' });
    expect((await b.editor.list()).plugins.find(plugin => plugin.name === 'orchestra')?.management?.managedBy).toBe('me');
    // B started its own history from its installed copy, so it can go back to the original too.
    expect(await fork(b.paneDir, 'orchestra')(['rev-parse', '--verify', '-q', INSTALLED_REF])).toBeTruthy();

    const bRoot = path.join(agentFarmConfigRoot(b.paneDir), 'plugins', 'orchestra');
    const edited = readFileSync(path.join(bRoot, OVERSEER), 'utf8').replace('Marker: APPLE', 'Marker: FROM-B');
    await b.editor.save('orchestra', [{ path: OVERSEER, content: edited }]);
    await syncRound(a, [b]);
    expect(readFileSync(path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra', OVERSEER), 'utf8')).toContain('Marker: FROM-B');
    expect((await fork(a.paneDir, 'orchestra')(['log', '-1', '--format=%s'])).trim()).toBe('Synced from laptop');
    expect(await fork(a.paneDir, 'orchestra')(['show', `HEAD:${OVERSEER}`])).toContain('Marker: FROM-B');

    // Going back on A puts back the source's pack byte for byte, B's synced save notwithstanding,
    // and reaches B too.
    await a.editor.returnToSource('orchestra');
    expect(snapshot(path.join(agentFarmConfigRoot(a.paneDir), 'plugins', 'orchestra'))).toEqual(pack);
    expect(receipt(a)).toBe(receipts.a);
    await syncRound(a, [b]);
    expect((await readProfileSync(agentFarmConfigRoot(b.paneDir))).plugins.orchestra.managedBy).toBe('plugin');
    // B, where B's own edit was the last change, is its own installed pack again, receipt and all.
    expect(snapshot(bRoot)).toEqual(packOnB);
    expect(receipt(b)).toBe(receipts.b);
    expect((await b.editor.list()).plugins.find(plugin => plugin.name === 'orchestra')?.management?.managedBy).toBe('plugin');
    expect(await fork(b.paneDir, 'orchestra')(['log', '--format=%s'])).toContain(`Edit ${OVERSEER}`);
    expect((await fork(b.paneDir, 'orchestra')(['log', '-1', '--format=%s'])).trim()).toBe('Synced from studio');
  });
});
