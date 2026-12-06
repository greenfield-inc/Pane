import { execFile } from 'child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { promisify } from 'util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentFarmConfigRoot, bundledAgentFarm, bundledAgentFarmProcess, installBundledAgentFarm, type BundledAgentFarm } from './bundledAgentFarm';
import { INSTALLED_REF } from './pluginFork';
import { forkGitDir, runGit } from './pluginManagement';
import type { GhRunner } from './pluginPropose';
import { ProfileEditor, type ProfileProposeOptions } from './profileEditor';
import { ProfileSyncHost } from './profileSync';
import { readProfileSync } from './profileSyncFile';

const execFileAsync = promisify(execFile);
const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  // Real path: Agent Farm records an installed folder's real path (/private/var/… on macOS).
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'pane-plugin-pull-')));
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

function writeFiles(root: string, files: Record<string, string | null>): void {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, relative);
    if (content === null) { rmSync(file, { force: true }); continue; }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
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

const OVERSEER = 'agents/overseer.md';
const TRIAGE = 'skills/triage/SKILL.md';
const overseer = (marker: string, skills = '[triage]') => `---\nharness: claude\nmodel: claude-opus-5-5\ndescription: Watches a fleet of agents overnight\nskills: ${skills}\n---\n\n# Overseer\n\nMarker: ${marker}\n\nPages you when runs fail.\n`;

interface Source { origin: string; checkout: string; commit: string }

/**
 * dcouple's orchestra in a source repository: a local bare repository standing in for GitHub. With
 * `github`, the checkout's origin is that github.com URL, which the sandbox's Git config rewrites to
 * the bare repository, so Pane reads "GitHub" without the network.
 */
async function publishOrchestra(github?: string): Promise<Source> {
  const origin = path.join(tempDir(), 'orchestra.git');
  await git(path.dirname(origin), ['init', '-q', '--bare', '--initial-branch=main', origin]);
  const checkout = path.join(tempDir(), 'orchestra');
  writeFiles(checkout, {
    'plugin.yaml': 'name: orchestra\nversion: 0.1.10\ncli_major: 0\n',
    'profiles/overseer.yaml': 'agent: overseer\n',
    [OVERSEER]: overseer('APPLE'),
    [TRIAGE]: '---\nname: triage\ndescription: Group failures by repo\n---\n\nTriage.\n',
  });
  await git(checkout, ['init', '-q', '--initial-branch=main']);
  await git(checkout, ['add', '-A']);
  await git(checkout, ['commit', '-q', '--no-verify', '-m', 'first']);
  await git(checkout, ['remote', 'add', 'origin', github ? `https://github.com/${github}.git` : origin]);
  await git(checkout, ['push', '-q', origin, 'main']);
  return { origin, checkout, commit: (await git(checkout, ['rev-parse', 'HEAD'])).trim() };
}

/** One commit on the source's default branch. */
async function commitUpstream(source: Source, files: Record<string, string | null>, message: string): Promise<string> {
  writeFiles(source.checkout, files);
  await git(source.checkout, ['add', '-A']);
  await git(source.checkout, ['commit', '-q', '--no-verify', '-m', message]);
  await git(source.checkout, ['push', '-q', source.origin, 'main']);
  return (await git(source.checkout, ['rev-parse', 'HEAD'])).trim();
}

async function installOrchestra(paneDir: string, checkout: string): Promise<void> {
  const packed = path.join(tempDir(), 'pack');
  await agentFarm(paneDir, ['plugin', 'pack', checkout, packed]);
  await agentFarm(paneDir, ['plugin', 'install', packed]);
}

interface Computer { paneDir: string; host: ProfileSyncHost; editor: ProfileEditor; root: (plugin: string) => string }

function computer(options: { bundle?: BundledAgentFarm; propose?: ProfileProposeOptions } = {}): Computer {
  const paneDir = tempDir();
  const used = options.bundle ?? bundle;
  const host = new ProfileSyncHost({ paneDir, machine: () => 'a-id', name: () => 'studio', bundle: used });
  const editor = new ProfileEditor({
    paneDir,
    machine: () => 'studio',
    bundle: used,
    exclusive: (plugin, work) => host.exclusive(plugin, work),
    setManagement: (plugin, management) => host.setManagement(plugin, management),
    propose: options.propose,
  });
  return { paneDir, host, editor, root: plugin => path.join(agentFarmConfigRoot(paneDir), 'plugins', plugin) };
}

/** Installed orchestra, forked, with your edit to the overseer's marker line. */
async function forkedOrchestra(source: Source, marker = 'BANANA', options: Parameters<typeof computer>[0] = {}): Promise<Computer> {
  const a = computer(options);
  await installOrchestra(a.paneDir, source.checkout);
  await a.host.migrate();
  await a.editor.fork('orchestra');
  if (marker) await a.editor.save('orchestra', [{ path: OVERSEER, content: overseer(marker) }]);
  return a;
}

/** Three upstream commits: one touching the file you changed (the same line), a skill, and a new reference. */
async function threeChanges(source: Source): Promise<string> {
  await commitUpstream(source, { [TRIAGE]: '---\nname: triage\ndescription: Group failures by repo and owner\n---\n\nTriage, by owner.\n' }, 'triage: group by owner');
  await commitUpstream(source, { 'references/style.md': '# Style\n\nShort sentences.\n' }, 'add a style reference');
  return commitUpstream(source, { [OVERSEER]: overseer('PEAR') }, 'overseer: new marker');
}

describe('Pull from source (T-164 Phase 5, R9)', { timeout: 180_000 }, () => {
  it('shows 3 new changes with one conflict, and nothing merges until Pull is pressed', async () => {
    const source = await publishOrchestra();
    const a = await forkedOrchestra(source);
    const history = fork(a.paneDir, 'orchestra');
    const head = (await history(['rev-parse', 'HEAD'])).trim();
    const files = snapshot(a.root('orchestra'));
    const newest = await threeChanges(source);

    const upstream = await a.editor.upstream('orchestra');
    expect(upstream).toMatchObject({ kind: 'repository', changes: 3, matches: false, head: newest, from: source.commit.slice(0, 7), to: newest.slice(0, 7) });

    const preview = await a.editor.previewPull('orchestra');
    expect(preview.target).toBe(newest);
    expect(preview.yours).toBe(1);
    expect(preview.files.map(file => [file.path, file.status])).toEqual([
      [OVERSEER, 'conflict'],
      ['references/style.md', 'added'],
      [TRIAGE, 'clean'],
    ]);
    const conflict = preview.files[0].conflict;
    expect(conflict?.mine).toContain('Marker: BANANA');
    expect(conflict?.source).toContain('Marker: PEAR');
    expect(conflict?.merged).toMatch(/<<<<<<<[\s\S]*BANANA[\s\S]*=======[\s\S]*PEAR[\s\S]*>>>>>>>/);
    expect(conflict?.both).toContain('BANANA');
    expect(conflict?.both).toContain('PEAR');
    expect(preview.files[2].diff).toContain('+Triage, by owner.');

    // Reading and reviewing changed nothing.
    expect((await history(['rev-parse', 'HEAD'])).trim()).toBe(head);
    expect(snapshot(a.root('orchestra'))).toEqual(files);
    expect((await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra.base?.commit).toBe(source.commit);
  });

  it('keeps Pull refused while a conflict has no choice, then makes one merge commit; Undo pull restores the exact tree', async () => {
    const source = await publishOrchestra();
    const a = await forkedOrchestra(source);
    const history = fork(a.paneDir, 'orchestra');
    const before = (await history(['rev-parse', 'HEAD'])).trim();
    const beforeTree = (await history(['rev-parse', 'HEAD^{tree}'])).trim();
    const files = snapshot(a.root('orchestra'));
    const managementBefore = (await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra;
    const newest = await threeChanges(source);
    const { target } = await a.editor.previewPull('orchestra');

    await expect(a.editor.pull('orchestra', target, [])).rejects.toMatchObject({ code: 'PROFILE_PULL_CONFLICTS' });
    await expect(a.editor.pull('orchestra', target, [{ path: OVERSEER, choice: 'edit', content: '<<<<<<< mine\nx\n=======\ny\n>>>>>>> source\n' }])).rejects.toMatchObject({ code: 'PROFILE_PULL_CONFLICTS' });
    expect((await history(['rev-parse', 'HEAD'])).trim()).toBe(before);
    expect(snapshot(a.root('orchestra'))).toEqual(files);

    const pulled = await a.editor.pull('orchestra', target, [{ path: OVERSEER, choice: 'mine' }]);
    expect((await history(['rev-list', '--parents', '-1', 'HEAD'])).trim().split(' ')).toHaveLength(3);
    expect((await history(['rev-parse', 'HEAD^1'])).trim()).toBe(before);
    expect((await history(['log', '-1', '--format=%s'])).trim()).toMatch(/^Pull from .*: 3 changes/);
    const root = a.root('orchestra');
    expect(readFileSync(path.join(root, OVERSEER), 'utf8')).toContain('Marker: BANANA');
    expect(readFileSync(path.join(root, TRIAGE), 'utf8')).toContain('Triage, by owner.');
    expect(readFileSync(path.join(root, 'references/style.md'), 'utf8')).toContain('Short sentences.');
    expect((await history(['status', '--porcelain', '--untracked-files=all'])).trim()).toBe('');
    await agentFarm(a.paneDir, ['plugin', 'validate', root]);
    expect(pulled.plugin.management).toMatchObject({ managedBy: 'me', source: { commit: newest }, base: { commit: newest } });
    expect(pulled.upstream).toMatchObject({ changes: 0, matches: false, lastPull: { changes: 3 } });
    // Going back would now reach the source's new version, not the old installed one.
    expect(await history(['rev-parse', '--verify', '-q', INSTALLED_REF]).catch(() => 'none')).toBe('none');

    await a.editor.undoPull('orchestra');
    expect((await history(['rev-parse', 'HEAD'])).trim()).toBe(before);
    expect((await history(['rev-parse', 'HEAD^{tree}'])).trim()).toBe(beforeTree);
    expect(snapshot(root)).toEqual(files);
    expect(await history(['rev-parse', '--verify', '-q', INSTALLED_REF])).toBeTruthy();
    const managementAfter = (await readProfileSync(agentFarmConfigRoot(a.paneDir))).plugins.orchestra;
    expect({ source: managementAfter.source, base: managementAfter.base }).toEqual({ source: managementBefore.source, base: managementBefore.base });
    await expect(a.editor.undoPull('orchestra')).rejects.toMatchObject({ code: 'PROFILE_UNDO_PULL_GONE' });
    expect((await a.editor.upstream('orchestra')).changes).toBe(3);
  });

  it('a clean pull is one merge commit equal to Git\'s three-way result', async () => {
    const source = await publishOrchestra();
    const a = await forkedOrchestra(source);
    await commitUpstream(source, { [TRIAGE]: '---\nname: triage\ndescription: Group failures by repo\n---\n\nTriage, newest first.\n' }, 'triage: newest first');
    const preview = await a.editor.previewPull('orchestra');
    expect(preview.files.map(file => file.status)).toEqual(['clean']);
    await a.editor.pull('orchestra', preview.target, []);
    const history = fork(a.paneDir, 'orchestra');
    // Git's own three-way merge of the same sides: the source commit's parent is the base.
    const expected = (await history(['merge-tree', '--write-tree', '--merge-base=HEAD^2^', 'HEAD^1', 'HEAD^2'])).trim();
    expect((await history(['rev-parse', 'HEAD^{tree}'])).trim()).toBe(expected);
    expect(readFileSync(path.join(a.root('orchestra'), TRIAGE), 'utf8')).toContain('newest first');
    expect(readFileSync(path.join(a.root('orchestra'), OVERSEER), 'utf8')).toContain('BANANA');
  });

  it('a merge that fails Agent Farm\'s checks isn\'t committed', async () => {
    const source = await publishOrchestra();
    const a = await forkedOrchestra(source);
    const history = fork(a.paneDir, 'orchestra');
    const before = (await history(['rev-parse', 'HEAD'])).trim();
    const files = snapshot(a.root('orchestra'));
    // The source names a skill it doesn't ship: its own pack would refuse it, so it can't be pulled.
    await commitUpstream(source, { [OVERSEER]: overseer('APPLE', '[triage, page]') }, 'overseer: page');
    await expect(a.editor.previewPull('orchestra')).rejects.toMatchObject({ code: 'PROFILE_SOURCE_INVALID' });
    expect((await history(['rev-parse', 'HEAD'])).trim()).toBe(before);

    // A source that passes, merged with your choice that doesn't: Edit result naming a missing skill.
    await commitUpstream(source, { [OVERSEER]: overseer('PEAR') }, 'overseer: fix');
    const preview = await a.editor.previewPull('orchestra');
    await expect(a.editor.pull('orchestra', preview.target, [{ path: OVERSEER, choice: 'edit', content: overseer('MIXED', '[triage, page]') }])).rejects.toMatchObject({ code: 'PROFILE_PULL_INVALID' });
    expect((await history(['rev-parse', 'HEAD'])).trim()).toBe(before);
    expect(snapshot(a.root('orchestra'))).toEqual(files);
  });

  it('refuses a pull when the source moved since Review changes', async () => {
    const source = await publishOrchestra();
    const a = await forkedOrchestra(source);
    await commitUpstream(source, { 'references/style.md': '# Style\n' }, 'style');
    const { target } = await a.editor.previewPull('orchestra');
    await commitUpstream(source, { 'references/style.md': '# Style, again\n' }, 'style again');
    await expect(a.editor.pull('orchestra', target, [])).rejects.toMatchObject({ code: 'PROFILE_PULL_STALE' });
  });

  it('once a pull makes the fork equal to the source, it matches, and Go back to the original reaches the new version', async () => {
    const source = await publishOrchestra();
    const a = await forkedOrchestra(source, '');
    // Right after forking, nothing of yours: it matches.
    expect((await a.editor.upstream('orchestra')).matches).toBe(true);
    await a.editor.save('orchestra', [{ path: OVERSEER, content: overseer('MERGED') }]);
    expect((await a.editor.upstream('orchestra')).matches).toBe(false);
    // Your change lands upstream (a merged pull request), then you pull it.
    const newest = await commitUpstream(source, { [OVERSEER]: overseer('MERGED') }, 'Merge your pull request');
    const preview = await a.editor.previewPull('orchestra');
    expect(preview.files.map(file => file.status)).toEqual(['merged']);
    const pulled = await a.editor.pull('orchestra', preview.target, []);
    expect(pulled.upstream).toMatchObject({ changes: 0, matches: true });

    const returned = await a.editor.returnToSource('orchestra');
    expect(returned.plugin.management).toMatchObject({ managedBy: 'plugin', source: { commit: newest } });
    expect(readFileSync(path.join(a.root('orchestra'), OVERSEER), 'utf8')).toContain('Marker: MERGED');
  });

  it('greenfield pulls from the newer greenfield in Pane\'s bundle (Q-2)', async () => {
    // A Pane whose bundle ships greenfield one version on, with one changed file.
    const newer = tempDir();
    cpSync(path.join(bundle.root, 'plugins', 'greenfield'), path.join(newer, 'plugins', 'greenfield'), { recursive: true });
    const manifest = path.join(newer, 'plugins', 'greenfield', 'plugin.yaml');
    const version = /version: (\S+)/.exec(readFileSync(manifest, 'utf8'))?.[1] ?? '';
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace(`version: ${version}`, 'version: 9.9.9'));
    // A bundle's README isn't installed, so a change there isn't one of the plugin's.
    const readme = path.join(newer, 'plugins', 'greenfield', 'README.md');
    writeFileSync(readme, `${readFileSync(readme, 'utf8')}\nNot installed.\n`);
    const agent = readdirSync(path.join(newer, 'plugins', 'greenfield', 'agents')).filter(name => name.endsWith('.md')).sort()[0];
    const changed = path.join(newer, 'plugins', 'greenfield', 'agents', agent);
    writeFileSync(changed, `${readFileSync(changed, 'utf8')}\nNew in 9.9.9.\n`);

    const paneDir = tempDir();
    expect((await installBundledAgentFarm({ paneDir, bundle, log: () => undefined })).state).toBe('ready');
    const host = new ProfileSyncHost({ paneDir, machine: () => 'a-id', name: () => 'studio', bundle });
    await host.migrate();
    const today = new ProfileEditor({ paneDir, machine: () => 'studio', bundle, exclusive: (plugin, work) => host.exclusive(plugin, work), setManagement: (plugin, management) => host.setManagement(plugin, management) });
    await today.fork('greenfield');
    expect(await today.upstream('greenfield')).toMatchObject({ kind: 'bundle', source: 'Pane', changes: 0, matches: true });

    const later = new ProfileEditor({ paneDir, machine: () => 'studio', bundle: { ...bundle, root: newer }, exclusive: (plugin, work) => host.exclusive(plugin, work), setManagement: (plugin, management) => host.setManagement(plugin, management) });
    const upstream = await later.upstream('greenfield');
    expect(upstream).toMatchObject({ kind: 'bundle', from: version, to: '9.9.9', changes: 2, matches: false });
    const preview = await later.previewPull('greenfield');
    expect(preview.files.map(file => [file.path, file.status])).toEqual([[`agents/${agent}`, 'clean'], ['plugin.yaml', 'clean']]);
    const pulled = await later.pull('greenfield', preview.target, []);
    expect(pulled.plugin.management?.base).toEqual({ version: '9.9.9' });
    expect(readFileSync(path.join(agentFarmConfigRoot(paneDir), 'plugins', 'greenfield', 'agents', agent), 'utf8')).toContain('New in 9.9.9.');
    expect(pulled.upstream).toMatchObject({ changes: 0, matches: true });
  });
});

/** A fake GitHub for gh: the sign-in, the repositories it knows, and the pull requests opened. */
function fakeGitHub(options: { signedIn: boolean; repositories: Map<string, string>; account?: string }) {
  const calls: string[][] = [];
  const opened: string[][] = [];
  const gh: GhRunner = async args => {
    calls.push(args);
    if (args[0] === 'auth') { if (!options.signedIn) throw Object.assign(new Error('not logged in'), { stderr: 'You are not logged into any GitHub hosts.' }); return ''; }
    if (args[0] === 'api' && args[1] === 'user') return `${options.account ?? 'tester'}\n`;
    if (args[0] === 'api' && args[1] === '-X' && args[3]?.endsWith('/forks')) {
      const upstream = args[3].replace(/^repos\//, '').replace(/\/forks$/, '');
      const name = `${options.account ?? 'tester'}/${upstream.split('/')[1]}`;
      if (!options.repositories.has(name)) {
        const copy = path.join(tempDir(), `${name.replace('/', '-')}.git`);
        await git(path.dirname(copy), ['clone', '-q', '--bare', options.repositories.get(upstream) ?? '', copy]);
        options.repositories.set(name, copy);
      }
      return `${name}\n`;
    }
    if (args[0] === 'api' && args[1]?.startsWith('repos/')) return 'main\n';
    if (args[0] === 'pr' && args[1] === 'create') { opened.push(args); return `https://github.com/${args[args.indexOf('--repo') + 1]}/pull/7\n`; }
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  return { gh, calls, opened };
}

/** The sandbox's Git config: github.com URLs of the source go to its bare repository. */
function sandboxGitConfig(map: Record<string, string>): void {
  const file = path.join(tempDir(), 'gitconfig');
  writeFileSync(file, Object.entries(map).map(([url, local]) => `[url "${local}"]\n\tinsteadOf = ${url}\n`).join(''));
  vi.stubEnv('GIT_CONFIG_GLOBAL', file);
}

describe('Propose changes (T-164 Phase 5, R10)', { timeout: 180_000 }, () => {
  it('opens a pull request whose diff is exactly the chosen changes, and leaves your copy\'s HEAD alone', async () => {
    const source = await publishOrchestra('dcouple/orchestra');
    const repositories = new Map([['dcouple/orchestra', source.origin]]);
    const github = fakeGitHub({ signedIn: true, repositories });
    const opened: string[] = [];
    const a = await forkedOrchestra(source, 'BANANA', { propose: { patchDir: () => tempDir(), openUrl: async url => { opened.push(url); }, gh: github.gh, githubRemote: full => repositories.get(full) ?? `https://github.com/${full}.git`, delay: async () => undefined } });
    // After the install: Agent Farm's pack reads origin's URL as written, with no rewrite.
    sandboxGitConfig({ 'https://github.com/dcouple/orchestra.git': source.origin });
    await a.editor.save('orchestra', [{ path: TRIAGE, content: '---\nname: triage\ndescription: Group failures by repo\n---\n\nTriage, mine.\n' }]);
    // The source moves on elsewhere: the branch starts from its newest commit.
    const newest = await commitUpstream(source, { 'references/style.md': '# Style\n' }, 'style');
    const history = fork(a.paneDir, 'orchestra');
    const head = (await history(['rev-parse', 'HEAD'])).trim();

    const prefill = await a.editor.proposal('orchestra');
    expect(prefill).toMatchObject({ repository: 'dcouple/orchestra', path: '', signedIn: true, account: 'tester' });
    expect(prefill.files.map(file => [file.path, file.status, file.added, file.removed])).toEqual([[OVERSEER, 'modified', 1, 1], [TRIAGE, 'modified', 1, 1]]);

    const result = await a.editor.propose('orchestra', { title: 'Overseer: banana marker', body: 'Why: bananas.', files: [OVERSEER] });
    expect(result).toMatchObject({ kind: 'pull-request', url: 'https://github.com/dcouple/orchestra/pull/7' });
    if (result.kind !== 'pull-request') throw new Error('Expected a pull request');
    const copy = repositories.get('tester/orchestra') ?? '';
    // The branch is one commit on the source's newest, and its diff is your overseer change alone.
    expect((await git(copy, ['rev-parse', `${result.branch}^`])).trim()).toBe(newest);
    expect((await git(copy, ['diff', '--name-only', newest, result.branch])).trim()).toBe(OVERSEER);
    expect(await git(copy, ['show', `${result.branch}:${OVERSEER}`])).toBe(overseer('BANANA'));
    expect(github.opened[0]).toEqual(expect.arrayContaining(['--repo', 'dcouple/orchestra', '--head', `tester:${result.branch}`, '--base', 'main', '--title', 'Overseer: banana marker']));
    expect((await history(['rev-parse', 'HEAD'])).trim()).toBe(head);
    expect(opened).toEqual([]);
  });

  it('signed out: saves a patch and opens the compare page, without touching your copy', async () => {
    const source = await publishOrchestra('dcouple/orchestra');
    const patches = tempDir();
    const github = fakeGitHub({ signedIn: false, repositories: new Map() });
    const opened: string[] = [];
    const a = await forkedOrchestra(source, 'BANANA', { propose: { patchDir: () => patches, openUrl: async url => { opened.push(url); }, gh: github.gh } });
    sandboxGitConfig({ 'https://github.com/dcouple/orchestra.git': source.origin });
    const head = (await fork(a.paneDir, 'orchestra')(['rev-parse', 'HEAD'])).trim();
    expect((await a.editor.proposal('orchestra')).signedIn).toBe(false);

    const result = await a.editor.propose('orchestra', { title: 'Overseer: banana', body: '', files: [OVERSEER] });
    if (result.kind !== 'patch') throw new Error('Expected a patch');
    expect(result.compareUrl).toBe('https://github.com/dcouple/orchestra/compare');
    expect(opened).toEqual([result.compareUrl]);
    const patch = readFileSync(result.file, 'utf8');
    expect(patch).toContain(`+++ b/${OVERSEER}`);
    expect(patch).toContain('+Marker: BANANA');
    // The patch applies to the source as it is.
    const check = path.join(tempDir(), 'check');
    await git(path.dirname(check), ['clone', '-q', source.origin, check]);
    await git(check, ['apply', '--check', result.file]);
    expect(github.calls.some(call => call[0] === 'pr')).toBe(false);
    expect((await fork(a.paneDir, 'orchestra')(['rev-parse', 'HEAD'])).trim()).toBe(head);
  });

  it('greenfield proposes to greenfield-inc/agent-farm and touches only plugins/greenfield/**', async () => {
    const paneDir = tempDir();
    expect((await installBundledAgentFarm({ paneDir, bundle, log: () => undefined })).state).toBe('ready');
    const host = new ProfileSyncHost({ paneDir, machine: () => 'a-id', name: () => 'studio', bundle });
    await host.migrate();
    const patches = tempDir();
    const editor = new ProfileEditor({
      paneDir,
      machine: () => 'studio',
      bundle,
      exclusive: (plugin, work) => host.exclusive(plugin, work),
      setManagement: (plugin, management) => host.setManagement(plugin, management),
      propose: { patchDir: () => patches, openUrl: async () => undefined, gh: fakeGitHub({ signedIn: false, repositories: new Map() }).gh },
    });
    await editor.fork('greenfield');
    const profile = (await editor.list()).plugins.find(plugin => plugin.name === 'greenfield')?.profiles[0];
    if (!profile) throw new Error('Expected a greenfield profile');
    const root = path.join(agentFarmConfigRoot(paneDir), 'plugins', 'greenfield');
    await editor.save('greenfield', [{ path: profile.entry, content: `${readFileSync(path.join(root, profile.entry), 'utf8')}\nYours now.\n` }]);

    const prefill = await editor.proposal('greenfield');
    expect(prefill).toMatchObject({ repository: 'greenfield-inc/agent-farm', path: 'plugins/greenfield' });
    expect(prefill.files.map(file => file.path)).toEqual([profile.entry]);
    const result = await editor.propose('greenfield', { title: 'greenfield: tweak', body: '', files: [profile.entry] });
    if (result.kind !== 'patch') throw new Error('Expected a patch');
    const paths = [...readFileSync(result.file, 'utf8').matchAll(/^(?:---|\+\+\+) [ab]\/(\S+)$/gm)].map(match => match[1]);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every(file => file.startsWith('plugins/greenfield/'))).toBe(true);
    expect(existsSync(result.file)).toBe(true);
  });
});
