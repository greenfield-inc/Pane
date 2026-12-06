import { execFile } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { promisify } from 'util';
import { afterEach, describe, expect, it } from 'vitest';
import { managedByOf, profileSyncRecordSchema } from '../../../../shared/types/profileSync';
import { pluginOwner, repositoryName, sourceLabel } from '../../../../shared/types/pluginManagement';
import { pluginManagementOf } from '../../../../shared/types/profileEditor';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { agentFarmConfigRoot, bundledAgentFarm, bundledAgentFarmProcess, installBundledAgentFarm } from './bundledAgentFarm';
import { ensureFork, forkGitDir, repairFork, runGit, type GitRunner } from './pluginManagement';
import { ProfileEditor } from './profileEditor';
import { ProfileSyncHost } from './profileSync';
import { forgetSyncedEdit, readProfileSync } from './profileSyncFile';

const execFileAsync = promisify(execFile);
const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  // Real path: Agent Farm records an installed folder's real path (/private/var/… on macOS).
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'pane-plugin-management-')));
  temporary.push(dir);
  return dir;
}

const bundle = bundledAgentFarm();
if (!bundle) throw new Error('Expected the pinned @greenfieldco/agent-farm package');

async function agentFarm(paneDir: string, args: string[]): Promise<string> {
  const run = bundledAgentFarmProcess(bundle!, args, agentFarmConfigRoot(paneDir));
  return (await execFileAsync(run.executable, run.args, { env: run.env })).stdout;
}

/** Git with no personal config, for the fixtures. */
async function git(cwd: string, args: string[]): Promise<string> {
  return runGit(args, { cwd, isolated: true });
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), content);
  }
}

function pluginFiles(name: string, marker: string) {
  return {
    'plugin.yaml': `name: ${name}\nversion: 0.1.10\ncli_major: 0\n`,
    'profiles/overseer.yaml': 'agent: overseer\n',
    'agents/overseer.md': `---\nharness: claude\nmodel: claude-opus-5-5\ndescription: Watches a fleet\n---\n\n# Overseer\n\nMarker: ${marker}\n`,
    'skills/refunds/SKILL.md': '---\nname: refunds\ndescription: Refund tickets\n---\n\nRefunds.\n',
  };
}

/**
 * A plugin in a Git repository whose origin is `origin`, packed (source: {repository, commit}) and
 * installed with the real Agent Farm, as a plugin from GitHub would be. Returns the packed commit.
 */
async function installPacked(paneDir: string, name: string, origin: string): Promise<{ commit: string; checkout: string }> {
  const checkout = path.join(tempDir(), name);
  writeFiles(checkout, pluginFiles(name, 'APPLE'));
  await git(checkout, ['init', '-q', '--initial-branch=main']);
  await git(checkout, ['add', '-A']);
  await git(checkout, ['commit', '-q', '--no-verify', '-m', 'first']);
  await git(checkout, ['remote', 'add', 'origin', origin]);
  const commit = (await git(checkout, ['rev-parse', 'HEAD'])).trim();
  const packed = path.join(tempDir(), 'pack');
  await agentFarm(paneDir, ['plugin', 'pack', checkout, packed]);
  await agentFarm(paneDir, ['plugin', 'install', packed]);
  return { commit, checkout };
}

/** Every file under a folder, with its bytes, to compare before and after. */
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

function host(paneDir: string, extra: { enabled?: () => boolean; git?: GitRunner } = {}): ProfileSyncHost {
  return new ProfileSyncHost({ paneDir, machine: () => 'a-id', name: () => 'studio', bundle, ...extra });
}

/**
 * The fixture from Phase 1's validation list: unedited greenfield, one packed plugin from dcouple,
 * one packed plugin you edited (its source a local bare repository), and one made in Pane.
 */
async function fixture(): Promise<{ paneDir: string; configRoot: string; editedCommit: string; before: Map<string, string> }> {
  const paneDir = tempDir();
  const configRoot = agentFarmConfigRoot(paneDir);
  const status = await installBundledAgentFarm({ paneDir, bundle, log: () => undefined });
  expect(status.state).toBe('ready');
  await installPacked(paneDir, 'orchestra', 'https://github.com/dcouple/orchestra.git');
  // The edited plugin's source holds the packed commit, as GitHub would, so its base can be fetched.
  const source = await bareRepository('support');
  const { commit: editedCommit, checkout } = await installPacked(paneDir, 'support', source);
  await git(checkout, ['push', '-q', 'origin', 'main']);
  const writer = path.join(configRoot, 'plugins', 'support', 'agents', 'overseer.md');
  writeFileSync(writer, readFileSync(writer, 'utf8').replace('Marker: APPLE', 'Marker: MINE'));
  // Made in Pane: installed from a folder that isn't a Git checkout.
  const made = path.join(tempDir(), 'standup');
  writeFiles(made, { 'plugin.yaml': 'name: standup\nversion: 0.1.0\ncli_major: 0\n', 'profiles/standup.yaml': 'agent: standup\n', 'agents/standup.md': '---\nharness: claude\nmodel: claude-opus-5-5\ndescription: Morning summary\n---\n\n# Standup\n' });
  await agentFarm(paneDir, ['plugin', 'install', made]);
  rmSync(made, { recursive: true, force: true });
  return { paneDir, configRoot, editedCommit, before: snapshot(path.join(configRoot, 'plugins')) };
}

/** An empty bare repository standing in for a source on GitHub. */
async function bareRepository(name: string): Promise<string> {
  const origin = path.join(tempDir(), `${name}.git`);
  await git(path.dirname(origin), ['init', '-q', '--bare', '--initial-branch=main', origin]);
  return origin;
}

async function commitCount(gitDir: string): Promise<number> {
  return Number((await runGit(['--git-dir', gitDir, 'rev-list', '--count', 'HEAD'], { isolated: true })).trim());
}

describe('plugin management (T-164 P-15): the migration pass', () => {
  it('classifies each plugin, forks the edited one with two commits, leaves every installed file as it was, and notices once', async () => {
    const { paneDir, configRoot, editedCommit, before } = await fixture();
    await host(paneDir).migrate();

    const records = (await readProfileSync(configRoot)).plugins;
    // Unedited greenfield keeps no record (Pane's own plugin syncs only once you change it): managed by its plugin.
    expect(records.greenfield).toBeUndefined();
    expect(records.orchestra).toMatchObject({ state: 'saved', managedBy: 'plugin', source: { repository: 'https://github.com/dcouple/orchestra.git' }, profiles: ['overseer'] });
    expect(records.orchestra?.base).toBeUndefined();
    expect(records.support).toMatchObject({ state: 'saved', managedBy: 'me', source: { commit: editedCommit }, base: { version: '0.1.10', commit: editedCommit } });
    expect(records.standup).toMatchObject({ state: 'saved', managedBy: 'me' });
    expect(records.standup?.source).toBeUndefined();

    // The edited plugin's fork: the pristine base, then your files; the diff between them is only your edit.
    const fork = forkGitDir(configRoot, 'support');
    expect(await commitCount(fork)).toBe(2);
    expect((await runGit(['--git-dir', fork, 'diff', '--name-only', 'HEAD~1', 'HEAD'], { isolated: true })).trim()).toBe('agents/overseer.md');
    expect(await runGit(['--git-dir', fork, 'show', 'HEAD~1:agents/overseer.md'], { isolated: true })).toContain('Marker: APPLE');
    // Its plugin.yaml has no pack checksums from the first commit on.
    expect(await runGit(['--git-dir', fork, 'show', 'HEAD~1:plugin.yaml'], { isolated: true })).not.toContain('checksums');
    expect((await runGit(['--git-dir', fork, 'config', 'core.worktree'], { isolated: true })).trim()).toBe(path.join(configRoot, 'plugins', 'support'));
    // Made in Pane: a history of one commit, your files.
    expect(await commitCount(forkGitDir(configRoot, 'standup'))).toBe(1);
    // Plugins managed by their source have no fork.
    expect(existsSync(forkGitDir(configRoot, 'orchestra'))).toBe(false);
    expect(existsSync(forkGitDir(configRoot, 'greenfield'))).toBe(false);

    // No installed file changed: no update was installed, and the forks live beside the plugins.
    expect(snapshot(path.join(configRoot, 'plugins'))).toEqual(before);
    // The installed plugin.yaml keeps its checksums, yet the fork's status is clean (QA F1): its clean
    // filter reads plugin.yaml without them. The same holds with your own Git config.
    expect(readFileSync(path.join(configRoot, 'plugins', 'support', 'plugin.yaml'), 'utf8')).toContain('checksums');
    for (const plugin of ['support', 'standup']) {
      expect(await runGit(['--git-dir', forkGitDir(configRoot, plugin), 'status', '--porcelain'], { isolated: true })).toBe('');
      expect(await runGit(['--git-dir', forkGitDir(configRoot, plugin), 'status', '--porcelain'], { isolated: false })).toBe('');
    }

    // The list shows it, with the notice naming both plugins that moved to Mine.
    const editor = new ProfileEditor({ paneDir, machine: () => 'studio', bundle });
    const overview = await editor.list();
    const managed = Object.fromEntries(overview.plugins.map(plugin => [plugin.name, pluginManagementOf(plugin).managedBy]));
    expect(managed).toEqual({ greenfield: 'plugin', orchestra: 'plugin', standup: 'me', support: 'me' });
    expect(overview.migration).toEqual({ moved: [{ plugin: 'standup', reason: 'no-source' }, { plugin: 'support', reason: 'edited', from: expect.stringMatching(/^a folder on this computer \(pane-plugin-management-\w+\/support\.git\)$/) }] });
  }, 60_000);

  it('a fork shows only what changes after it was made: plugin.yaml edits count, checksums never do (QA F1)', async () => {
    const { paneDir, configRoot } = await fixture();
    await host(paneDir).migrate();
    const fork = forkGitDir(configRoot, 'support');
    const manifest = path.join(configRoot, 'plugins', 'support', 'plugin.yaml');
    const installed = readFileSync(manifest, 'utf8');
    // A checksum changing (Agent Farm rewrote the block) is not your change.
    writeFileSync(manifest, installed.replace(/(checksums:\n\s+\S+: )\S+/, '$1deadbeef'));
    expect(readFileSync(manifest, 'utf8')).not.toBe(installed);
    expect(await runGit(['--git-dir', fork, 'status', '--porcelain'], { isolated: true })).toBe('');
    // Your edit to plugin.yaml is, and its diff is that line alone.
    writeFileSync(manifest, installed.replace('version: 0.1.10', 'version: 0.2.0'));
    expect((await runGit(['--git-dir', fork, 'status', '--porcelain'], { isolated: true })).trim()).toBe('M plugin.yaml');
    const diff = await runGit(['--git-dir', fork, 'diff', '-U0', '--no-color'], { isolated: true });
    expect(diff.split('\n').filter(line => /^[-+][^-+]/.test(line))).toEqual(['-version: 0.1.10', '+version: 0.2.0']);
  }, 60_000);

  it('a fork of any valid plugin.yaml starts clean: empty lines in or after the checksums, no final newline (review)', async () => {
    const samples = [
      'name: x\nversion: 0.1.0\nchecksums:\n  a.md: 1\n  b/c.md: 2\nsource:\n  repository: r\n',
      'name: x\nchecksums:\n  a.md: 1\n\n  b.md: 2\nother: y\n',
      'name: x\nchecksums:\n  a.md: 1\n\nother: y\n',
      'name: x\nchecksums:\n  a.md: 1\n\n',
      'name: x\nchecksums:\n  a.md: 1',
      'checksums: {a: 1}\nname: x',
    ];
    for (const [at, sample] of samples.entries()) {
      const configRoot = tempDir();
      const plugin = `x${at}`;
      writeFiles(path.join(configRoot, 'plugins', plugin), { 'plugin.yaml': sample, 'profiles/x.yaml': 'agent: x\n' });
      expect(await ensureFork({ configRoot, log: () => undefined }, plugin, { managedBy: 'me' })).toBe(true);
      const fork = forkGitDir(configRoot, plugin);
      expect(await runGit(['--git-dir', fork, 'status', '--porcelain'], { isolated: true })).toBe('');
      expect(await runGit(['--git-dir', fork, 'show', 'HEAD:plugin.yaml'], { isolated: true })).not.toContain('a.md');
      expect(readFileSync(path.join(configRoot, 'plugins', plugin, 'plugin.yaml'), 'utf8')).toBe(sample);
    }
  }, 60_000);

  it('a fork\'s checkout base is the bytes that matched the receipt, even when the checkout\'s filter changes its output later (review 3)', async () => {
    const paneDir = tempDir();
    const configRoot = agentFarmConfigRoot(paneDir);
    const checkout = path.join(tempDir(), 'stateful');
    writeFiles(checkout, { ...pluginFiles('stateful', 'APPLE'), '.gitattributes': 'profiles/*.yaml filter=state\n' });
    // A smudge filter whose output changes after its second run: the install's checkout, then Pane's check.
    const tools = tempDir();
    const counter = path.join(tools, 'count').split(path.sep).join('/');
    writeFileSync(counter, '0\n');
    const smudge = path.join(tools, 'smudge.sh').split(path.sep).join('/');
    writeFileSync(smudge, 'cat\nn=$(cat "$1")\necho $((n+1)) > "$1"\nif [ "$n" -lt 2 ]; then echo "# smudged"; else echo "# smudged again"; fi\n');
    await git(checkout, ['init', '-q', '--initial-branch=main']);
    await git(checkout, ['config', 'filter.state.smudge', `sh ${smudge} ${counter}`]);
    // Line endings as this test writes them, whatever the machine's own Git config (Windows CI sets autocrlf).
    await git(checkout, ['config', 'core.autocrlf', 'false']);
    await git(checkout, ['remote', 'add', 'origin', 'https://github.com/someone/stateful.git']);
    await git(checkout, ['add', '-A']);
    await git(checkout, ['commit', '-q', '--no-verify', '-m', 'A']);
    rmSync(path.join(checkout, 'profiles', 'overseer.yaml'));
    await git(checkout, ['checkout', '--', 'profiles/overseer.yaml']);
    expect(readFileSync(path.join(checkout, 'profiles', 'overseer.yaml'), 'utf8')).toBe('agent: overseer\n# smudged\n');
    await agentFarm(paneDir, ['plugin', 'install', checkout]);
    const writer = path.join(configRoot, 'plugins', 'stateful', 'agents', 'overseer.md');
    writeFileSync(writer, readFileSync(writer, 'utf8').replace('Marker: APPLE', 'Marker: MINE'));
    await host(paneDir).migrate();
    const fork = forkGitDir(configRoot, 'stateful');
    expect(await commitCount(fork)).toBe(2);
    expect((await runGit(['--git-dir', fork, 'diff', '--name-only', 'HEAD~1', 'HEAD'], { isolated: true })).trim()).toBe('agents/overseer.md');
    expect(await runGit(['--git-dir', fork, 'show', 'HEAD~1:profiles/overseer.yaml'], { isolated: true })).toBe('agent: overseer\n# smudged\n');
  }, 90_000);

  it('a fork from a checkout that converts line endings keeps the bytes that matched the receipt (review)', async () => {
    const paneDir = tempDir();
    const configRoot = agentFarmConfigRoot(paneDir);
    const checkout = path.join(tempDir(), 'crlf');
    writeFiles(checkout, pluginFiles('crlf', 'APPLE'));
    await git(checkout, ['init', '-q', '--initial-branch=main']);
    await git(checkout, ['config', 'core.autocrlf', 'true']);
    await git(checkout, ['remote', 'add', 'origin', 'https://github.com/someone/crlf.git']);
    await git(checkout, ['add', '-A']);
    await git(checkout, ['commit', '-q', '--no-verify', '-m', 'A']);
    // Checked out again, so the checkout's files have CRLF while the commit has LF.
    for (const file of Object.keys(pluginFiles('crlf', 'APPLE'))) rmSync(path.join(checkout, file));
    await git(checkout, ['checkout', '--', '.']);
    expect(readFileSync(path.join(checkout, 'profiles', 'overseer.yaml'), 'utf8')).toContain('\r\n');
    await agentFarm(paneDir, ['plugin', 'install', checkout]);
    const writer = path.join(configRoot, 'plugins', 'crlf', 'agents', 'overseer.md');
    writeFileSync(writer, readFileSync(writer, 'utf8').replace('Marker: APPLE', 'Marker: MINE'));
    await host(paneDir).migrate();
    const fork = forkGitDir(configRoot, 'crlf');
    expect(await commitCount(fork)).toBe(2);
    // The untouched files, CRLF and all, aren't your edit.
    expect((await runGit(['--git-dir', fork, 'diff', '--name-only', 'HEAD~1', 'HEAD'], { isolated: true })).trim()).toBe('agents/overseer.md');
    expect(await runGit(['--git-dir', fork, 'status', '--porcelain'], { isolated: true })).toBe('');
  }, 90_000);

  it('changes nothing on a second pass, and shows no second notice once the first is dismissed', async () => {
    const { paneDir, configRoot } = await fixture();
    await host(paneDir).migrate();
    const syncFile = readFileSync(path.join(configRoot, 'sync.json'), 'utf8');
    const heads = await Promise.all(['support', 'standup'].map(plugin => runGit(['--git-dir', forkGitDir(configRoot, plugin), 'rev-parse', 'HEAD'], { isolated: true })));
    const editor = new ProfileEditor({ paneDir, machine: () => 'studio', bundle });
    await editor.dismissMigration();

    await host(paneDir).migrate();
    expect(readFileSync(path.join(configRoot, 'sync.json'), 'utf8')).toBe(syncFile);
    expect(await Promise.all(['support', 'standup'].map(plugin => runGit(['--git-dir', forkGitDir(configRoot, plugin), 'rev-parse', 'HEAD'], { isolated: true })))).toEqual(heads);
    expect((await editor.list()).migration).toBeUndefined();
  }, 60_000);

  it('does nothing while the Profiles switch is off: no new folders, sync.json untouched', async () => {
    const { paneDir, configRoot } = await fixture();
    const entries = readdirSync(configRoot).sort();
    await host(paneDir, { enabled: () => false }).migrate();
    expect(readdirSync(configRoot).sort()).toEqual(entries);
    expect(existsSync(path.join(configRoot, 'sync.json'))).toBe(false);
    expect(existsSync(path.join(configRoot, 'forks'))).toBe(false);
  }, 60_000);

  it('keeps the edits when the source can\'t be reached: the fork starts from your files alone', async () => {
    const paneDir = tempDir();
    const configRoot = agentFarmConfigRoot(paneDir);
    // Never pushed, so the packed commit isn't in the source.
    const { commit } = await installPacked(paneDir, 'support', await bareRepository('support'));
    const writer = path.join(configRoot, 'plugins', 'support', 'agents', 'overseer.md');
    writeFileSync(writer, readFileSync(writer, 'utf8').replace('Marker: APPLE', 'Marker: MINE'));
    const logs: string[] = [];
    await new ProfileSyncHost({ paneDir, machine: () => 'a-id', name: () => 'studio', bundle, log: message => logs.push(message) }).migrate();
    expect((await readProfileSync(configRoot)).plugins.support).toMatchObject({ managedBy: 'me', base: { commit } });
    expect(await commitCount(forkGitDir(configRoot, 'support'))).toBe(1);
    expect(logs.join('\n')).toContain('starts from your files alone');
  }, 60_000);

  it('leaves no half-made fork when git fails, and makes it on the next pass', async () => {
    const paneDir = tempDir();
    const configRoot = agentFarmConfigRoot(paneDir);
    const made = path.join(tempDir(), 'standup');
    writeFiles(made, { 'plugin.yaml': 'name: standup\nversion: 0.1.0\ncli_major: 0\n', 'profiles/standup.yaml': 'agent: standup\n', 'agents/standup.md': '---\nharness: claude\nmodel: claude-opus-5-5\n---\n\n# Standup\n' });
    await agentFarm(paneDir, ['plugin', 'install', made]);
    const failing: GitRunner = async (args, options) => {
      if (args.includes('commit')) throw new Error('disk full');
      return runGit(args, options);
    };
    await host(paneDir, { git: failing }).migrate();
    expect((await readProfileSync(configRoot)).plugins.standup).toMatchObject({ managedBy: 'me' });
    expect(existsSync(forkGitDir(configRoot, 'standup'))).toBe(false);
    expect(readdirSync(path.join(configRoot, 'forks'))).toEqual([]);
    await host(paneDir).migrate();
    expect(await commitCount(forkGitDir(configRoot, 'standup'))).toBe(1);
  }, 60_000);

  it('a folder in a Git checkout is its repository\'s plugin only when committed there; New profile\'s drafts are always yours', async () => {
    // PANE_DIR inside a checkout with an origin, as with a home folder kept in Git.
    const repo = tempDir();
    await git(repo, ['init', '-q', '--initial-branch=main']);
    await git(repo, ['remote', 'add', 'origin', 'https://github.com/someone/dotfiles.git']);
    const paneDir = path.join(repo, 'pane');
    const configRoot = agentFarmConfigRoot(paneDir);
    const manifest = (name: string) => ({ 'plugin.yaml': `name: ${name}\nversion: 0.1.0\ncli_major: 0\n`, [`profiles/${name}.yaml`]: `agent: ${name}\n`, [`agents/${name}.md`]: '---\nharness: claude\nmodel: claude-opus-5-5\ndescription: Drafted\n---\n\n# Drafted\n' });
    const drafted = path.join(configRoot, 'drafts', '.new-drafted-1', 'drafted');
    writeFiles(drafted, manifest('drafted'));
    writeFiles(path.join(repo, 'plugins', 'tracked'), manifest('tracked'));
    // Committed too, to show Pane's own folder wins over the checkout.
    await git(repo, ['add', '-A']);
    await git(repo, ['commit', '-q', '--no-verify', '-m', 'dotfiles']);
    writeFiles(path.join(repo, 'loose'), manifest('loose'));
    for (const folder of [drafted, path.join(repo, 'plugins', 'tracked'), path.join(repo, 'loose')]) await agentFarm(paneDir, ['plugin', 'install', folder]);
    await host(paneDir).migrate();
    const records = (await readProfileSync(configRoot)).plugins;
    expect(records.tracked).toMatchObject({ managedBy: 'plugin', source: { repository: 'https://github.com/someone/dotfiles.git', path: 'plugins/tracked' } });
    expect(records.drafted).toMatchObject({ managedBy: 'me' });
    expect(records.drafted?.source).toBeUndefined();
    expect(records.loose).toMatchObject({ managedBy: 'me' });
    expect(records.loose?.source).toBeUndefined();
  });

  it('an edited greenfield becomes yours, its base the version Pane ships', async () => {
    const paneDir = tempDir();
    const configRoot = agentFarmConfigRoot(paneDir);
    expect((await installBundledAgentFarm({ paneDir, bundle, log: () => undefined })).state).toBe('ready');
    const plugin = path.join(configRoot, 'plugins', 'greenfield');
    const profile = readdirSync(path.join(plugin, 'profiles')).sort()[0];
    const edited = path.join(plugin, 'profiles', profile);
    writeFileSync(edited, `${readFileSync(edited, 'utf8')}# mine\n`);
    const before = snapshot(plugin);
    await host(paneDir).migrate();
    const record = (await readProfileSync(configRoot)).plugins.greenfield;
    expect(record).toMatchObject({ state: 'saved', managedBy: 'me', base: { version: expect.any(String) } });
    const fork = forkGitDir(configRoot, 'greenfield');
    expect(await commitCount(fork)).toBe(2);
    expect((await runGit(['--git-dir', fork, 'diff', '--name-only', 'HEAD~1', 'HEAD'], { isolated: true })).trim()).toBe(`profiles/${profile}`);
    expect(snapshot(plugin)).toEqual(before);
    expect((await new ProfileEditor({ paneDir, machine: () => 'studio', bundle }).list()).migration).toEqual({ moved: [{ plugin: 'greenfield', reason: 'edited', from: 'Pane' }] });
  }, 60_000);

  it('a fork a failed pass didn\'t make is made later from the same base: two commits (review)', async () => {
    const { paneDir, configRoot, editedCommit } = await fixture();
    const failing: GitRunner = async (args, options) => {
      if (args.includes('commit')) throw new Error('disk full');
      return runGit(args, options);
    };
    await host(paneDir, { git: failing }).migrate();
    expect((await readProfileSync(configRoot)).plugins.support).toMatchObject({ managedBy: 'me', base: { commit: editedCommit } });
    expect(existsSync(forkGitDir(configRoot, 'support'))).toBe(false);
    await host(paneDir).migrate();
    const fork = forkGitDir(configRoot, 'support');
    expect(await commitCount(fork)).toBe(2);
    expect((await runGit(['--git-dir', fork, 'diff', '--name-only', 'HEAD~1', 'HEAD'], { isolated: true })).trim()).toBe('agents/overseer.md');
    expect(await runGit(['--git-dir', fork, 'log', '-1', '--format=%s', 'HEAD~1'], { isolated: true })).toContain(editedCommit.slice(0, 7));
  }, 90_000);

  it('publishes a fork only with its index, and gives a published fork without one its index back (review)', async () => {
    const { paneDir, configRoot } = await fixture();
    const noIndex: GitRunner = async (args, options) => {
      if (args.includes('read-tree')) throw new Error('index write failed');
      return runGit(args, options);
    };
    await host(paneDir, { git: noIndex }).migrate();
    expect(existsSync(forkGitDir(configRoot, 'support'))).toBe(false);
    await host(paneDir).migrate();
    const fork = forkGitDir(configRoot, 'support');
    expect(existsSync(path.join(fork, 'index'))).toBe(true);
    // A fork published by a Pane that stopped before writing its index.
    rmSync(path.join(fork, 'index'));
    await host(paneDir).migrate();
    expect(await runGit(['--git-dir', fork, 'status', '--porcelain'], { isolated: true })).toBe('');
  }, 90_000);

  it('a fork an older pass published without its index or its record is repaired on the first refresh, and not while Profiles is off (review)', async () => {
    const { paneDir, configRoot } = await fixture();
    await host(paneDir).migrate();
    const fork = forkGitDir(configRoot, 'support');
    // The older order: fork renamed into place, then the pass stopped before the index and sync.json.
    rmSync(path.join(fork, 'index'));
    const file = path.join(configRoot, 'sync.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.plugins.support = { state: data.plugins.support.state, hash: data.plugins.support.hash, savedAt: data.plugins.support.savedAt, machine: data.plugins.support.machine };
    writeFileSync(file, JSON.stringify(data));
    // Profiles went off just before the repair: the fork isn't written to.
    await repairFork({ configRoot, stillOn: () => false }, 'support');
    expect(existsSync(path.join(fork, 'index'))).toBe(false);
    await host(paneDir).migrate();
    expect(existsSync(path.join(fork, 'index'))).toBe(true);
    expect(await runGit(['--git-dir', fork, 'status', '--porcelain'], { isolated: true })).toBe('');
    expect((await readProfileSync(configRoot)).plugins.support).toMatchObject({ managedBy: 'me' });
  }, 90_000);

  it('a fork from a checkout that moved on takes the installed commit as its base, or none when no commit matches (review)', async () => {
    const paneDir = tempDir();
    const configRoot = agentFarmConfigRoot(paneDir);
    const makeCheckout = async (name: string) => {
      const checkout = path.join(tempDir(), name);
      writeFiles(checkout, pluginFiles(name, 'APPLE'));
      await git(checkout, ['init', '-q', '--initial-branch=main']);
      await git(checkout, ['remote', 'add', 'origin', `https://github.com/someone/${name}.git`]);
      await git(checkout, ['add', '-A']);
      await git(checkout, ['commit', '-q', '--no-verify', '-m', 'A']);
      return checkout;
    };
    // Installed at A, edited, then the checkout moved on to B.
    const moved = await makeCheckout('moved');
    const installedAt = (await git(moved, ['rev-parse', 'HEAD'])).trim();
    await agentFarm(paneDir, ['plugin', 'install', moved]);
    writeFileSync(path.join(moved, 'skills', 'refunds', 'SKILL.md'), '---\nname: refunds\ndescription: Refund tickets\n---\n\nRefunds, upstream B.\n');
    await git(moved, ['commit', '-q', '--no-verify', '-am', 'B']);
    // Installed with an uncommitted change, so no commit holds what was installed.
    const loose = await makeCheckout('loose');
    writeFileSync(path.join(loose, 'skills', 'refunds', 'SKILL.md'), '---\nname: refunds\ndescription: Refund tickets\n---\n\nRefunds, uncommitted.\n');
    await agentFarm(paneDir, ['plugin', 'install', loose]);
    for (const name of ['moved', 'loose']) {
      const writer = path.join(configRoot, 'plugins', name, 'agents', 'overseer.md');
      writeFileSync(writer, readFileSync(writer, 'utf8').replace('Marker: APPLE', 'Marker: MINE'));
    }
    await host(paneDir).migrate();
    const records = (await readProfileSync(configRoot)).plugins;
    expect(records.moved).toMatchObject({ managedBy: 'me', source: { repository: 'https://github.com/someone/moved.git', commit: installedAt }, base: { version: '0.1.10', commit: installedAt } });
    const fork = forkGitDir(configRoot, 'moved');
    expect(await commitCount(fork)).toBe(2);
    // Only your edit: upstream's B isn't read as you undoing it.
    expect((await runGit(['--git-dir', fork, 'diff', '--name-only', 'HEAD~1', 'HEAD'], { isolated: true })).trim()).toBe('agents/overseer.md');
    expect(records.loose).toMatchObject({ managedBy: 'me', source: { repository: 'https://github.com/someone/loose.git' }, base: { version: '0.1.10' } });
    expect(records.loose?.base?.commit).toBeUndefined();
    expect(await commitCount(forkGitDir(configRoot, 'loose'))).toBe(1);
  }, 90_000);

  it('stops when the Profiles switch goes off mid-pass: no more forks, no notice, sync.json untouched (review)', async () => {
    const { paneDir, configRoot } = await fixture();
    let on = true;
    // The switch goes off while the edited plugin's base is being fetched.
    const gated: GitRunner = async (args, options) => {
      if (args.includes('fetch')) on = false;
      return runGit(args, options);
    };
    await host(paneDir, { enabled: () => on, git: gated }).migrate();
    expect(existsSync(forkGitDir(configRoot, 'support'))).toBe(false);
    expect(existsSync(path.join(configRoot, 'sync.json'))).toBe(false);
    expect(existsSync(path.join(configRoot, 'plugin-management.json'))).toBe(false);
    on = true;
    await host(paneDir, { enabled: () => on }).migrate();
    expect(await commitCount(forkGitDir(configRoot, 'support'))).toBe(2);
    expect((await new ProfileEditor({ paneDir, machine: () => 'studio', bundle }).list()).migration?.moved.map(move => move.plugin).sort()).toEqual(['standup', 'support']);
  }, 90_000);

  it('makes no fork when its checksums filter can\'t run, and a fork whose filter fails says so (review)', async () => {
    const { paneDir, configRoot } = await fixture();
    const logs: string[] = [];
    const broken: GitRunner = async (args, options) => {
      const at = args.indexOf('filter.pane-checksums.clean');
      return runGit(at < 0 ? args : [...args.slice(0, at + 1), 'false'], options);
    };
    await new ProfileSyncHost({ paneDir, machine: () => 'a-id', name: () => 'studio', bundle, git: broken, log: message => logs.push(message) }).migrate();
    expect(existsSync(forkGitDir(configRoot, 'support'))).toBe(false);
    expect(logs.join('\n')).toContain('couldn\'t make support\'s fork history');
    await host(paneDir).migrate();
    const fork = forkGitDir(configRoot, 'support');
    expect(await runGit(['--git-dir', fork, 'status', '--porcelain'], { isolated: true })).toBe('');
    // Later, a Git that can't run the filter fails loudly instead of showing the checksums as an edit.
    await runGit(['--git-dir', fork, 'config', 'filter.pane-checksums.clean', 'false'], { isolated: true });
    // Touched, not changed: Git must read it through the filter again.
    const manifest = path.join(configRoot, 'plugins', 'support', 'plugin.yaml');
    utimesSync(manifest, new Date(), new Date(Date.now() + 5_000));
    await expect(runGit(['--git-dir', fork, 'status', '--porcelain'], { isolated: true })).rejects.toThrow(/pane-checksums/);
    await expect(runGit(['--git-dir', fork, 'diff'], { isolated: true })).rejects.toThrow(/pane-checksums/);
  }, 90_000);

  it('Restore makes Pane\'s plugin managed by it again', async () => {
    const configRoot = tempDir();
    writeFileSync(path.join(configRoot, 'sync.json'), JSON.stringify({ version: 1, plugins: { greenfield: { state: 'saved', hash: 'h', savedAt: 5, machine: 'a', managedBy: 'me', base: { version: '0.1.1' } } }, computers: {} }));
    await forgetSyncedEdit(configRoot, 'greenfield');
    const record = (await readProfileSync(configRoot)).plugins.greenfield;
    expect(record).toMatchObject({ state: 'pane', managedBy: 'plugin' });
    expect(record?.base).toBeUndefined();
  });
});

describe('plugin management records and older Panes (P-3)', () => {
  it('an older Pane reads a new record by its state: managed by you is a save of files', () => {
    // The record schema before T-164: the four fields, nothing else.
    const olderSchema = boundary.object({ state: boundary.enumeration('saved', 'pane', 'deleted'), hash: boundary.string, savedAt: boundary.number, machine: boundary.string });
    const mine = { state: 'saved', hash: 'h', savedAt: 1, machine: 'a', managedBy: 'me', source: { repository: 'https://github.com/dcouple/orchestra.git', commit: 'c' }, base: { version: '0.1.10', commit: 'c' } };
    expect(decodeBoundary(JSON.parse(JSON.stringify(mine)), olderSchema)).toEqual({ state: 'saved', hash: 'h', savedAt: 1, machine: 'a' });
    expect(decodeBoundary(mine, profileSyncRecordSchema)).toMatchObject({ managedBy: 'me', base: { commit: 'c' } });
  });

  it('a record from an older Pane maps pane to managed by its plugin and saved to you', () => {
    expect(managedByOf({ state: 'pane' })).toBe('plugin');
    expect(managedByOf({ state: 'saved' })).toBe('me');
    expect(managedByOf({ state: 'saved', managedBy: 'plugin' })).toBe('plugin');
  });

  it('names owners and sources as the Profiles screen groups them', () => {
    expect(repositoryName('https://github.com/dcouple/orchestra.git')).toEqual({ owner: 'dcouple', repo: 'orchestra' });
    expect(repositoryName('git@github.com:greenfield-inc/skills.git')).toEqual({ owner: 'greenfield-inc', repo: 'skills' });
    expect(repositoryName('/Users/me/plugins/x.git')).toBeUndefined();
    expect(pluginOwner({}, true)).toBe('Greenfield');
    expect(pluginOwner({ source: { repository: 'https://github.com/greenfield-inc/skills', commit: 'c' } }, false)).toBe('Greenfield');
    expect(pluginOwner({ source: { repository: 'https://github.com/dcouple/orchestra', commit: 'c' } }, false)).toBe('dcouple');
    expect(pluginOwner({}, false)).toBeUndefined();
    expect(sourceLabel({ repository: 'https://github.com/dcouple/orchestra.git', commit: 'c' })).toBe('dcouple/orchestra');
    // A local repository or folder says it is on this computer, with its path's tail (QA F2).
    expect(sourceLabel({ repository: '/Users/me/plugins/support.git', commit: 'c' })).toBe('a folder on this computer (plugins/support.git)');
    expect(pluginOwner({ source: { repository: '/Users/me/plugins/support.git/', commit: 'c' } }, false)).toBe('This computer');
    expect(sourceLabel({ path: 'C:\\plugins\\standup' })).toBe('a folder on this computer (plugins/standup)');
    expect(pluginOwner({ source: { path: '/Users/me/standup' } }, false)).toBe('This computer');
  });
});
