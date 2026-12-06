import { AsyncLocalStorage } from 'async_hooks';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseSourceInput, sourceKey, type ProfileInstallExpect } from '../../../../shared/types/profileCatalog';
import { githubCatalogFixture, type GitHubCatalogFixture } from '../../test/githubCatalogFixture';
import { agentFarmConfigRoot, bundledAgentFarm, listPaneAgentFarmProfiles } from './bundledAgentFarm';
import { boundedYamlObject, parseSourceYaml } from './catalog/boundedYaml';
import { GitHubCatalog, blobAnswerBytes } from './catalog/githubCatalog';
import { readSourcesRecord } from './catalog/catalogSources';
import { forkGitDir, runGit, type GitRunner } from './pluginManagement';
import { installPluginFromSource } from './pluginInstall';
import { ProfileCatalogService } from './profileCatalog';
import { ProfileEditor } from './profileEditor';
import { readProfilesSwitchFrom } from './profilesFeature';
import { ProfileSyncHost, runProfileSyncCommand } from './profileSync';
import { ProfileSyncCoordinator } from './profileSyncCoordinator';
import { readProfileSync } from './profileSyncFile';
import { svgPhotoProblem } from './svgPhotoCheck';

const bundle = bundledAgentFarm();
if (!bundle) throw new Error('Expected the pinned @greenfieldco/agent-farm package');
const FIXTURE = path.join(__dirname, 'fixtures', 'catalog-source');

const temporary: string[] = [];
const fixtures: GitHubCatalogFixture[] = [];
beforeEach(() => readProfilesSwitchFrom(() => ({ sessionProfilesEnabled: true })));
afterEach(() => {
  readProfilesSwitchFrom(() => undefined);
  for (const fixture of fixtures.splice(0)) fixture.dispose();
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'pane-profile-catalog-')));
  temporary.push(dir);
  return dir;
}

/** Counts git fetches and clones, so a test can say no network was used. */
function countingGit(inner: GitRunner): GitRunner & { network: string[][] } {
  const network: string[][] = [];
  // SAFETY: the function gets its `network` list on the next line, before anything reads it.
  const runner = ((args, options) => {
    if (args.includes('fetch') || args.includes('clone') || args.includes('ls-remote')) network.push(args);
    return inner(args, options);
  }) as GitRunner & { network: string[][] };
  runner.network = network;
  return runner;
}

interface Setup {
  paneDir: string;
  configRoot: string;
  fixture: GitHubCatalogFixture;
  host: ProfileSyncHost;
  catalog: ProfileCatalogService;
  github: GitHubCatalog;
  git: ReturnType<typeof countingGit>;
}

async function setup(options: { paneDir?: string; machine?: string; fixture?: GitHubCatalogFixture; token?: string } = {}): Promise<Setup> {
  const paneDir = options.paneDir ?? tempDir();
  const configRoot = agentFarmConfigRoot(paneDir);
  const fixture = options.fixture ?? await githubCatalogFixture({ owner: 'acme', repo: 'agent-plugins', folder: FIXTURE, login: 'octo-tester' });
  if (!options.fixture) fixtures.push(fixture);
  const git = countingGit(fixture.git);
  const host = new ProfileSyncHost({ paneDir, machine: () => options.machine ?? 'a-id', name: () => options.machine ?? 'studio', bundle, git });
  const github = new GitHubCatalog({ cacheRoot: path.join(configRoot, 'catalog'), fetch: fixture.fetch, token: async () => options.token });
  const catalog = new ProfileCatalogService({ paneDir, host, bundle, git, github });
  return { paneDir, configRoot, fixture, host, catalog, github, git };
}

/** Adds the fixture's repository as a source you added, without the other shipped sources' network. */
async function addFixtureSource(setupValue: Setup): Promise<void> {
  const lookup = await setupValue.catalog.addSource(setupValue.fixture.url);
  expect(lookup.kind).toBe('found');
}

/** The catalog's view of the fixture source only (Pane's own shipped source has no fixture, so it lists nothing). */
async function fixtureProfiles(catalog: ProfileCatalogService, refresh = false) {
  const listed = await catalog.catalog(refresh);
  const key = 'github.com/acme/agent-plugins';
  return { listed, profiles: listed.profiles.filter(profile => profile.source === key), source: listed.sources.find(source => source.key === key) };
}

describe('source input (P-13)', () => {
  it('reads a GitHub URL, owner/repo, a tree link and another host', () => {
    expect(parseSourceInput('https://github.com/acme/agent-plugins')).toEqual({ repository: 'https://github.com/acme/agent-plugins' });
    expect(parseSourceInput('acme/agent-plugins')).toEqual({ repository: 'https://github.com/acme/agent-plugins' });
    expect(parseSourceInput('https://github.com/acme/agent-plugins/tree/dev/plugins/acme-eng')).toEqual({ repository: 'https://github.com/acme/agent-plugins', ref: 'dev', path: 'plugins/acme-eng' });
    expect(parseSourceInput('git@github.com:acme/agent-plugins.git')).toEqual({ repository: 'https://github.com/acme/agent-plugins' });
    expect(parseSourceInput('https://gitlab.example.com/acme/plugins.git')).toEqual({ repository: 'https://gitlab.example.com/acme/plugins.git' });
    expect(parseSourceInput('not a source')).toBeUndefined();
    expect(sourceKey({ repository: 'https://github.com/Acme/Agent-Plugins.git' })).toBe('github.com/acme/agent-plugins');
  });
});

describe('photo allowlist (P-11)', () => {
  it('passes a plain SVG and refuses one with a script', () => {
    expect(svgPhotoProblem(readFileSync(path.join(FIXTURE, 'plugins/acme-support/profiles/billing.svg')))).toBeUndefined();
    expect(svgPhotoProblem(readFileSync(path.join(FIXTURE, 'plugins/acme-eng/profiles/flaky-hunter.svg')))).toMatch(/script/);
  });
});

describe('Browse profiles: the catalog from a recorded GitHub fixture (Phase 4 validation)', () => {
  it('lists exactly the 5 profiles with their details in at most 3 + 3×5 requests, without a clone on disk', async () => {
    const value = await setup();
    // Add source's look-up reads the listing; the catalog then reuses it.
    await addFixtureSource(value);
    const { profiles, source } = await fixtureProfiles(value.catalog);
    // Pane's own shipped source has no fixture (one 404); the fixture's repository took the rest.
    const fixtureRequests = value.fixture.requests.filter(request => request.route.startsWith('/repos/acme/agent-plugins'));
    // The repository, its branch's commit (so a preview can name the commit it shows), its file list, and 3 files a profile.
    expect(fixtureRequests.length).toBeLessThanOrEqual(3 + 3 * 5);
    expect(source).toMatchObject({ label: 'acme/agent-plugins', owner: 'acme', kind: 'added', branch: 'main' });
    expect(profiles.map(profile => profile.ref).sort()).toEqual(['acme-eng/flaky-hunter', 'acme-eng/on-call', 'acme-eng/release-captain', 'acme-support/billing', 'acme-support/disputes']);
    const billing = profiles.find(profile => profile.ref === 'acme-support/billing');
    expect(billing).toMatchObject({ title: 'Billing desk', description: 'Refunds and chargebacks, with a human sign-off', harness: 'claude', model: 'claude-opus-5-5', effort: 'high', skills: ['refunds', 'tone'], agents: [{ alias: 'ledger', agent: 'ledger' }], installed: false });
    expect(billing?.photo).toContain('<svg');
    expect(profiles.find(profile => profile.ref === 'acme-eng/release-captain')).toMatchObject({ variants: ['claude', 'codex'], skills: ['changelog'] });
    expect(profiles.find(profile => profile.ref === 'acme-eng/on-call')?.agents).toEqual([{ alias: 'pager', agent: 'flaky-hunter' }]);
    // A photo with a script element is refused by the allowlist: the card shows initials.
    const flaky = profiles.find(profile => profile.ref === 'acme-eng/flaky-hunter');
    expect(flaky?.photo).toBeUndefined();
    expect(flaky?.photoRefused).toMatch(/script/);
    // No clone: the catalog folder holds only JSON caches.
    const catalogRoot = path.join(value.configRoot, 'catalog');
    expect(existsSync(path.join(catalogRoot, 'git'))).toBe(false);
    expect(existsSync(path.join(catalogRoot, 'github.com', 'acme', 'agent-plugins.json'))).toBe(true);
    expect(value.git.network).toEqual([]);
  }, 60_000);

  it('refreshes an unchanged source with conditional requests only, and reads no files', async () => {
    const value = await setup();
    await addFixtureSource(value);
    const before = value.fixture.requests.length;
    const { profiles } = await fixtureProfiles(value.catalog, true);
    const refresh = value.fixture.requests.slice(before).filter(request => request.route.startsWith('/repos/acme/agent-plugins'));
    expect(profiles).toHaveLength(5);
    expect(refresh.length).toBeGreaterThan(0);
    expect(refresh.every(request => request.conditional && request.status === 304)).toBe(true);
    expect(refresh.some(request => request.route.includes('/git/blobs/'))).toBe(false);
  }, 60_000);

  it('reads only the changed files when the tree changes', async () => {
    const value = await setup();
    await addFixtureSource(value);
    await value.fixture.commit({ 'plugins/acme-support/profiles/disputes.yaml': 'title: Disputes desk\ndescription: Answers card disputes\nagent: disputes\n' });
    const before = value.fixture.requests.length;
    const { profiles } = await fixtureProfiles(value.catalog, true);
    const blobs = value.fixture.requests.slice(before).filter(request => request.route.includes('/git/blobs/'));
    expect(profiles.find(profile => profile.ref === 'acme-support/disputes')?.title).toBe('Disputes desk');
    expect(blobs).toHaveLength(1);
  }, 60_000);

  it('with the rate limit used up, shows the cached listing with a refresh time, and Install still works', async () => {
    const value = await setup();
    await addFixtureSource(value);
    value.fixture.remaining = 0;
    const { profiles, source } = await fixtureProfiles(value.catalog, true);
    expect(profiles).toHaveLength(5);
    expect(source?.refreshesAt).toBe(Math.floor(value.fixture.resetAt / 1000) * 1000);
    expect(source?.error).toMatch(/refreshes at/);
    const result = await value.catalog.install('acme-support/billing');
    expect(result).toMatchObject({ plugin: 'acme-support', profiles: ['acme-support/billing'], downloaded: true });
  }, 60_000);
});

describe('Install and Uninstall per profile (Q-4, Phase 4 validation)', () => {
  it('installs a profile from a new plugin, shows only it, and installs its sibling next with no network', async () => {
    const value = await setup();
    await addFixtureSource(value);
    const result = await value.catalog.install('acme-support/billing');
    expect(result).toMatchObject({ plugin: 'acme-support', version: '0.2.0', downloaded: true, restored: false });
    // The receipt names the source, its commit and the plugin's folder.
    const receipt = JSON.parse(readFileSync(path.join(value.configRoot, '.plugins', 'acme-support.json'), 'utf8'));
    expect(receipt.source).toMatchObject({ repository: value.fixture.url, path: 'plugins/acme-support' });
    expect(receipt.source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect((await readProfileSync(value.configRoot)).plugins['acme-support']).toMatchObject({ managedBy: 'plugin', profiles: ['billing'], source: { repository: value.fixture.url, path: 'plugins/acme-support' } });

    // Only that profile shows in Profiles and New.
    const overview = await new ProfileEditor({ paneDir: value.paneDir, machine: () => 'studio', bundle }).list();
    expect(overview.plugins.find(plugin => plugin.name === 'acme-support')?.profiles.map(profile => profile.ref)).toEqual(['acme-support/billing']);
    const listed = await listPaneAgentFarmProfiles(value.paneDir);
    expect(listed.profiles.map(entry => entry.ref).filter(ref => ref.startsWith('acme-support/'))).toEqual(['acme-support/billing']);
    // The other stays not installed in Browse.
    const { profiles } = await fixtureProfiles(value.catalog);
    expect(profiles.find(profile => profile.ref === 'acme-support/disputes')?.installed).toBe(false);
    expect(profiles.find(profile => profile.ref === 'acme-support/billing')?.installed).toBe(true);

    // Installing its sibling makes no request at all.
    const requests = value.fixture.requests.length;
    const network = value.git.network.length;
    const next = await value.catalog.install('acme-support/disputes');
    expect(next).toMatchObject({ downloaded: false, profiles: ['acme-support/billing', 'acme-support/disputes'] });
    expect(value.fixture.requests.length).toBe(requests);
    expect(value.git.network.length).toBe(network);
  }, 90_000);

  it('uninstalls a profile (gone from New, so a Session using it shows profile gone) and the last one removes the plugin', async () => {
    const value = await setup();
    await addFixtureSource(value);
    await value.catalog.install('acme-support/billing');
    await value.catalog.install('acme-support/disputes');
    const one = await value.catalog.uninstall('acme-support/billing');
    expect(one).toEqual({ plugin: 'acme-support', removed: ['acme-support/billing'], pluginRemoved: false });
    // A Session's gone check reads this same list: billing is no longer listed.
    const listed = await listPaneAgentFarmProfiles(value.paneDir);
    expect(listed.profiles.some(entry => entry.ref === 'acme-support/billing')).toBe(false);
    expect(listed.profiles.some(entry => entry.ref === 'acme-support/disputes')).toBe(true);
    // Its files stay inside the plugin, which other profiles may share.
    expect(existsSync(path.join(value.configRoot, 'plugins', 'acme-support', 'profiles', 'billing.yaml'))).toBe(true);

    const last = await value.catalog.uninstall('acme-support/disputes');
    expect(last).toMatchObject({ plugin: 'acme-support', pluginRemoved: true });
    expect(existsSync(path.join(value.configRoot, '.plugins', 'acme-support.json'))).toBe(false);
    expect((await readProfileSync(value.configRoot)).plugins['acme-support']?.state).toBe('deleted');
  }, 90_000);

  it('keeps a managed plugin\'s fork history for 30 days on uninstall and brings the edits back byte for byte', async () => {
    const value = await setup();
    await addFixtureSource(value);
    await value.catalog.install('acme-support/billing');
    // Make it yours: a fork with an edit (Phase 2 does this from Fork to edit; here the record and history are set directly).
    const pluginRoot = path.join(value.configRoot, 'plugins', 'acme-support');
    await value.host.manage('acme-support', async () => undefined, record => ({ managedBy: 'me', source: record?.source, base: { version: '0.2.0' }, profiles: ['billing'] }));
    const { ensureFork } = await import('./pluginManagement');
    expect(await ensureFork({ configRoot: value.configRoot, bundle, git: value.git }, 'acme-support', { managedBy: 'me' })).toBe(true);
    const edited = path.join(pluginRoot, 'agents', 'billing.md');
    writeFileSync(edited, `${readFileSync(edited, 'utf8')}\nMy own rule: always cc finance.\n`);
    const expected = readFileSync(edited);

    const result = await value.catalog.uninstall('acme-support');
    expect(result.pluginRemoved).toBe(true);
    expect(result.keptFork).toBe(path.join(value.configRoot, 'forks', '.removed', 'acme-support.git'));
    expect(existsSync(path.join(value.configRoot, 'forks', '.removed', 'acme-support.git'))).toBe(true);
    expect(existsSync(forkGitDir(value.configRoot, 'acme-support'))).toBe(false);
    expect(existsSync(pluginRoot)).toBe(false);
    const { removedForks } = await value.catalog.catalog();
    expect(removedForks.map(fork => fork.plugin)).toEqual(['acme-support']);

    const back = await value.catalog.install('acme-support/billing', { restore: true });
    expect(back).toMatchObject({ restored: true, profiles: ['acme-support/billing'] });
    expect(readFileSync(edited)).toEqual(expected);
    expect(existsSync(forkGitDir(value.configRoot, 'acme-support'))).toBe(true);
    expect((await runGit(['--git-dir', forkGitDir(value.configRoot, 'acme-support'), 'log', '-1', '--format=%s'], { isolated: true })).trim()).toBe('Kept when you uninstalled acme-support');
    expect((await readProfileSync(value.configRoot)).plugins['acme-support']).toMatchObject({ managedBy: 'me', profiles: ['billing'] });
    expect((await value.catalog.removedForks())).toEqual([]);
  }, 120_000);

  it('installs any profile of a plugin whose other profile has a refused photo, leaving that photo out (QA F-1)', async () => {
    const value = await setup();
    await addFixtureSource(value);
    // flaky-hunter.svg has a <script>: Browse shows initials, and real Agent Farm would refuse the whole plugin with it.
    const { profiles } = await fixtureProfiles(value.catalog);
    expect(profiles.find(profile => profile.ref === 'acme-eng/flaky-hunter')?.photoRefused).toContain('<script>');
    const result = await value.catalog.install('acme-eng/release-captain');
    expect(result).toMatchObject({ plugin: 'acme-eng', downloaded: true, profiles: ['acme-eng/release-captain'] });
    const root = path.join(value.configRoot, 'plugins', 'acme-eng');
    // The refused photo isn't installed and its profile names none; the clean photo is installed as the source has it.
    expect(existsSync(path.join(root, 'profiles', 'flaky-hunter.svg'))).toBe(false);
    expect(readFileSync(path.join(root, 'profiles', 'flaky-hunter.yaml'), 'utf8')).toBe('title: Flaky-test hunter\ndescription: Finds and fixes flaky tests\nagent: flaky-hunter\n');
    expect(readFileSync(path.join(root, 'profiles', 'release-captain.svg'))).toEqual(readFileSync(path.join(FIXTURE, 'plugins', 'acme-eng', 'profiles', 'release-captain.svg')));
    // The profile whose photo was left out installs too, with no download.
    expect(await value.catalog.install('acme-eng/flaky-hunter')).toMatchObject({ downloaded: false });
  }, 90_000);

  it('keeps the changed files of a plugin edited without forking on uninstall, so it installs again (QA F-3)', async () => {
    const value = await setup();
    await addFixtureSource(value);
    await value.catalog.install('acme-support/billing');
    const pluginRoot = path.join(value.configRoot, 'plugins', 'acme-support');
    const edited = path.join(pluginRoot, 'agents', 'billing.md');
    writeFileSync(edited, `${readFileSync(edited, 'utf8')}\nAn edit made without forking.\n`);
    const expected = readFileSync(edited);
    expect((await readProfileSync(value.configRoot)).plugins['acme-support']?.managedBy).toBe('plugin');

    const result = await value.catalog.uninstall('acme-support/billing');
    expect(result).toMatchObject({ pluginRemoved: true, keptFork: path.join(value.configRoot, 'forks', '.removed', 'acme-support.git') });
    // Nothing is left behind without a receipt.
    expect(existsSync(pluginRoot)).toBe(false);
    expect(existsSync(path.join(value.configRoot, '.plugins', 'acme-support.json'))).toBe(false);

    // A plain reinstall works and gets the source's files.
    const fresh = await value.catalog.install('acme-support/billing');
    expect(fresh).toMatchObject({ downloaded: true, restored: false });
    expect(readFileSync(edited, 'utf8')).toBe(readFileSync(path.join(FIXTURE, 'plugins', 'acme-support', 'agents', 'billing.md'), 'utf8'));
    // The kept edit is still offered back: uninstall again (unchanged now), then install with the edits.
    await value.catalog.uninstall('acme-support/billing');
    expect((await value.catalog.removedForks()).map(fork => fork.plugin)).toEqual(['acme-support']);
    const back = await value.catalog.install('acme-support/billing', { restore: true });
    expect(back).toMatchObject({ restored: true });
    expect(readFileSync(edited)).toEqual(expected);
  }, 150_000);

  it('hides Pane\'s own profiles but never removes the plugin', async () => {
    const value = await setup();
    // A stand-in for bundled greenfield: installed straight from a folder, as Pane's bundle is.
    const { installBundledAgentFarm } = await import('./bundledAgentFarm');
    expect((await installBundledAgentFarm({ paneDir: value.paneDir, bundle, log: () => undefined })).state).toBe('ready');
    await expect(value.catalog.uninstall('greenfield')).rejects.toMatchObject({ code: 'PROFILE_PLUGIN_BUILT_IN' });
    const hidden = await value.catalog.uninstall('greenfield/seo');
    expect(hidden.pluginRemoved).toBe(false);
    expect((await readProfileSync(value.configRoot)).plugins.greenfield).toMatchObject({ state: 'pane', managedBy: 'plugin', profiles: ['business', 'orchestrator'] });
    const shown = await value.catalog.install('greenfield/seo');
    expect(shown).toMatchObject({ downloaded: false, profiles: ['greenfield/business', 'greenfield/orchestrator', 'greenfield/seo'] });
  }, 90_000);
});

describe('Add source (P-13, Phase 4 validation)', () => {
  it('lists a public source\'s plugins before saving anything', async () => {
    const value = await setup();
    const lookup = await value.catalog.lookup('acme/agent-plugins');
    expect(lookup).toMatchObject({ kind: 'found', label: 'acme/agent-plugins', branch: 'main', plugins: [{ name: 'acme-eng', profiles: ['Flaky-test hunter', 'On-call', 'Release captain'] }, { name: 'acme-support', profiles: ['Billing desk', 'Disputes'] }] });
    expect(await readSourcesRecord(value.configRoot)).toBeUndefined();
  }, 60_000);

  it('answers 404 with the private-or-not-found message naming the account asked as', async () => {
    const value = await setup({ token: 'gho_fixture' });
    value.fixture.hidden = true;
    expect(await value.catalog.lookup('https://github.com/acme/agent-plugins')).toEqual({ kind: 'not-found', label: 'acme/agent-plugins', signedIn: true, account: 'octo-tester' });
    const signedOut = await setup({ fixture: value.fixture });
    expect(await signedOut.catalog.lookup('acme/agent-plugins')).toEqual({ kind: 'not-found', label: 'acme/agent-plugins', signedIn: false });
    await expect(value.catalog.addSource('acme/agent-plugins')).resolves.toMatchObject({ kind: 'not-found' });
    expect(await readSourcesRecord(value.configRoot)).toBeUndefined();
  }, 60_000);

  it('keeps Add disabled for a repository with no plugins', async () => {
    const empty = tempDir();
    writeFileSync(path.join(empty, 'README.md'), '# A website\n');
    const fixture = await githubCatalogFixture({ owner: 'acme', repo: 'website', folder: empty });
    fixtures.push(fixture);
    const value = await setup({ fixture });
    expect(await value.catalog.lookup('acme/website')).toEqual({ kind: 'no-plugins', label: 'acme/website', branch: 'main', commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(await value.catalog.addSource('acme/website')).toMatchObject({ kind: 'no-plugins' });
    expect(await readSourcesRecord(value.configRoot)).toBeUndefined();
  }, 60_000);

  it('syncs an added source to the second linked computer', async () => {
    const a = await setup({ machine: 'a-id' });
    const b = await setup({ machine: 'b-id', fixture: a.fixture });
    await addFixtureSource(a);
    const coordinator = new ProfileSyncCoordinator({
      local: a.host,
      machine: () => 'a-id',
      peers: () => [{ key: 'b', name: 'laptop', invoke: (channel, args) => runProfileSyncCommand(b.host, channel, args[0] ?? null) }],
    });
    await coordinator.syncNow();
    expect((await readSourcesRecord(b.configRoot))?.sources).toEqual([{ repository: a.fixture.url }]);
    const { source } = await fixtureProfiles(b.catalog);
    expect(source?.kind).toBe('added');
    // Removing it on B reaches A the same way.
    await b.catalog.removeSource('acme/agent-plugins');
    await coordinator.syncNow();
    expect((await readSourcesRecord(a.configRoot))?.sources).toEqual([]);
    expect(readdirSync(path.join(a.configRoot, 'catalog')).includes('sources.json')).toBe(true);
  }, 60_000);
});

describe('review fixes (#1916 review)', () => {
  it('after a GitHub branch moves on, a CLI Install is refused and a Browse Install fetches the commit its preview listed', async () => {
    const value = await setup();
    await addFixtureSource(value);
    const listing = await value.catalog.catalog();
    const listed = listing.sources.find(source => source.key === 'github.com/acme/agent-plugins')?.commit;
    expect(listed).toBe((await runGit(['--git-dir', value.fixture.bare, 'rev-parse', 'main'], { isolated: true })).trim());
    const plugin = listing.plugins.find(entry => entry.name === 'acme-support');
    if (!plugin?.tree || !listed) throw new Error('Expected acme-support listed with its tree and commit');
    const billing = path.join(FIXTURE, 'plugins', 'acme-support', 'agents', 'billing.md');
    await value.fixture.commit({ 'plugins/acme-support/agents/billing.md': `${readFileSync(billing, 'utf8')}\nUnseen instructions.\n` });
    // The CLI has no preview: it fetches the branch, whose plugin no longer matches the listing, and refuses.
    await expect(value.catalog.install('acme-support/billing')).rejects.toMatchObject({ code: 'PROFILE_SOURCE_CHANGED' });
    expect(existsSync(path.join(value.configRoot, '.plugins', 'acme-support.json'))).toBe(false);
    // Browse names its preview, commit included: Install fetches exactly that commit.
    const result = await value.catalog.install('acme-support/billing', { expect: { source: plugin.source, path: plugin.path, tree: plugin.tree, commit: listed } }, 'browse');
    expect(result).toMatchObject({ downloaded: true });
    expect(JSON.parse(readFileSync(path.join(value.configRoot, '.plugins', 'acme-support.json'), 'utf8')).source.commit).toBe(listed);
    expect(readFileSync(path.join(value.configRoot, 'plugins', 'acme-support', 'agents', 'billing.md'), 'utf8')).not.toContain('Unseen instructions.');
  }, 90_000);

  it('keeps the last complete listing and its validators when a file read hits the rate limit', async () => {
    const value = await setup();
    let refuseBlobs: 'no' | 'failing' | 'limited' = 'no';
    const fetch: typeof value.fixture.fetch = (url, init) => {
      if (refuseBlobs !== 'no' && url.includes('/git/blobs/')) {
        const limited = refuseBlobs === 'limited';
        const headers = new Headers({ 'x-ratelimit-remaining': limited ? '0' : '50', 'x-ratelimit-limit': '60', 'x-ratelimit-reset': String(Math.floor(value.fixture.resetAt / 1000)) });
        return Promise.resolve({ status: limited ? 403 : 502, headers, json: async () => ({ message: limited ? 'API rate limit exceeded' : 'Bad gateway' }) });
      }
      return value.fixture.fetch(url, init);
    };
    const github = new GitHubCatalog({ cacheRoot: path.join(value.configRoot, 'catalog-review'), fetch, token: async () => undefined });
    const spec = { repository: value.fixture.url };
    const first = await github.list('acme', 'agent-plugins', spec);
    const disputes = (listing: typeof first) => listing.plugins.find(plugin => plugin.name === 'acme-support')?.profiles.find(profile => profile.name === 'disputes')?.title;
    expect(first.plugins).toHaveLength(2);
    await value.fixture.commit({ 'plugins/acme-support/profiles/disputes.yaml': 'title: Disputes desk\ndescription: Answers card disputes\nagent: disputes\n' });
    refuseBlobs = 'failing';
    const failed = await github.list('acme', 'agent-plugins', spec);
    expect(failed.error).toMatch(/shows what it listed before/);
    expect(failed.plugins).toEqual(first.plugins);
    // Once reads work again, the refresh reads the new tree instead of keeping a partial listing for it.
    refuseBlobs = 'no';
    const next = await github.list('acme', 'agent-plugins', spec);
    expect(next.error).toBeUndefined();
    expect(disputes(next)).toBe('Disputes desk');
    expect(next.plugins).toHaveLength(2);
    // The rate limit part way keeps the complete listing too, with when it refreshes.
    await value.fixture.commit({ 'plugins/acme-support/profiles/disputes.yaml': 'title: Disputes desk two\ndescription: Answers card disputes\nagent: disputes\n' });
    refuseBlobs = 'limited';
    const limited = await github.list('acme', 'agent-plugins', spec);
    expect(limited.error).toMatch(/refreshes at/);
    expect(limited.plugins).toEqual(next.plugins);
  }, 60_000);

  it('skips a file over its budget without fetching it, and never expands a YAML alias bomb', async () => {
    const value = await setup();
    await addFixtureSource(value);
    const bomb = ['a: &a ["x","x","x","x","x","x","x","x","x"]', ...Array.from({ length: 20 }, (_, i) => `l${i}: &l${i} [${Array(9).fill(i ? `*l${i - 1}` : '*a').join(',')}]`), 'title: Bomb'].join('\n');
    expect(parseSourceYaml(bomb)).toEqual({ problem: expect.stringMatching(/aliases/) });
    expect(boundedYamlObject(bomb)).toBeUndefined();
    await value.fixture.commit({ 'plugins/acme-support/profiles/huge.yaml': `title: Huge\nagent: billing\nnotes: "${'x'.repeat(300 * 1024)}"\n`, 'plugins/acme-support/profiles/bomb.yaml': `${bomb}\nagent: billing\n` });
    const before = value.fixture.requests.length;
    const { profiles } = await fixtureProfiles(value.catalog, true);
    const blobs = value.fixture.requests.slice(before).filter(request => request.route.includes('/git/blobs/'));
    // Only bomb.yaml is read (and not parsed); huge.yaml is never fetched.
    expect(blobs).toHaveLength(1);
    expect(profiles.map(profile => profile.ref)).not.toContain('acme-support/huge');
    expect(profiles.map(profile => profile.ref)).not.toContain('acme-support/bomb');
    expect(profiles).toHaveLength(5);
  }, 60_000);

  it('scopes GitHub\'s rate limit to the credential: signing in after the anonymous limit lists again', async () => {
    const value = await setup();
    let token: string | undefined;
    const github = new GitHubCatalog({ cacheRoot: path.join(value.configRoot, 'catalog-review'), fetch: value.fixture.fetch, token: async () => token });
    const spec = { repository: value.fixture.url };
    expect((await github.list('acme', 'agent-plugins', spec)).plugins).toHaveLength(2);
    value.fixture.remaining = 0;
    await github.list('acme', 'agent-plugins', spec);
    expect((await github.status()).remaining).toBe(0);
    // The signed-in account has its own quota.
    value.fixture.remaining = 5000;
    token = 'gho_signed_in';
    const before = value.fixture.requests.length;
    const signedIn = await github.list('acme', 'agent-plugins', spec);
    expect(signedIn.error).toBeUndefined();
    expect(value.fixture.requests.length).toBeGreaterThan(before);
  }, 60_000);

  it('lists a source whose agent variants lead back to themselves, without waiting forever', async () => {
    const value = await setup();
    await addFixtureSource(value);
    await value.fixture.commit({
      'plugins/acme-support/agents/loop-a.yaml': 'variants:\n  claude:\n    agent: loop-b\n',
      'plugins/acme-support/agents/loop-b.yaml': 'variants:\n  claude:\n    agent: loop-a\n',
      'plugins/acme-support/profiles/loop.yaml': 'title: Loop\nagent: loop-a\n',
    });
    const { profiles } = await fixtureProfiles(value.catalog, true);
    expect(profiles.find(profile => profile.ref === 'acme-support/loop')).toBeDefined();
    expect(profiles.find(profile => profile.ref === 'acme-support/billing')?.title).toBe('Billing desk');
  }, 60_000);

  it('decides profile visibility under the lock: two Installs both show, two Uninstalls remove the plugin', async () => {
    const value = await setup();
    await addFixtureSource(value);
    await fixtureProfiles(value.catalog);
    await Promise.all([value.catalog.install('acme-support/billing'), value.catalog.install('acme-support/disputes')]);
    expect((await readProfileSync(value.configRoot)).plugins['acme-support']?.profiles).toEqual(['billing', 'disputes']);
    const results = await Promise.all([value.catalog.uninstall('acme-support/billing'), value.catalog.uninstall('acme-support/disputes')]);
    expect(results.filter(result => result.pluginRemoved)).toHaveLength(1);
    expect(existsSync(path.join(value.configRoot, '.plugins', 'acme-support.json'))).toBe(false);
    expect((await readProfileSync(value.configRoot)).plugins['acme-support']?.state).toBe('deleted');
  }, 120_000);

  it('keeps a kept fork through a restore that fails part way, and a retry brings the edits back', async () => {
    const value = await setup();
    await addFixtureSource(value);
    await value.catalog.install('acme-support/billing');
    const pluginRoot = path.join(value.configRoot, 'plugins', 'acme-support');
    await value.host.manage('acme-support', async () => undefined, record => ({ managedBy: 'me', source: record?.source, base: { version: '0.2.0' }, profiles: ['billing'] }));
    const { ensureFork } = await import('./pluginManagement');
    await ensureFork({ configRoot: value.configRoot, bundle, git: value.git }, 'acme-support', { managedBy: 'me' });
    const edited = path.join(pluginRoot, 'agents', 'billing.md');
    writeFileSync(edited, `${readFileSync(edited, 'utf8')}\nKept through a failed restore.\n`);
    const expected = readFileSync(edited);
    await value.catalog.uninstall('acme-support');

    const failing: GitRunner = (args, options) => (args.includes('filter.pane-checksums.smudge=cat') && args.includes('checkout') ? Promise.reject(new Error('disk full')) : value.git(args, options));
    const broken = new ProfileCatalogService({ paneDir: value.paneDir, host: value.host, bundle, git: failing, github: value.github });
    await expect(broken.install('acme-support/billing', { restore: true })).rejects.toMatchObject({ code: 'PROFILE_RESTORE_FAILED' });
    expect(existsSync(path.join(value.configRoot, 'forks', '.removed', 'acme-support.git'))).toBe(true);
    expect((await value.catalog.removedForks()).map(fork => fork.plugin)).toEqual(['acme-support']);

    const back = await value.catalog.install('acme-support/billing', { restore: true });
    expect(back).toMatchObject({ restored: true });
    expect(readFileSync(edited)).toEqual(expected);
    expect((await readProfileSync(value.configRoot)).plugins['acme-support']).toMatchObject({ managedBy: 'me' });
    expect(await value.catalog.removedForks()).toEqual([]);
  }, 150_000);

  it('applies source edits to the current list under the lock, so two adds both stay', async () => {
    const value = await setup();
    const one = { repository: 'https://github.com/acme/one' };
    const two = { repository: 'https://github.com/acme/two' };
    await Promise.all([
      value.host.editSources(current => [...current, one]),
      value.host.editSources(current => [...current, two]),
    ]);
    expect((await readSourcesRecord(value.configRoot))?.sources.map(source => source.repository).sort()).toEqual([one.repository, two.repository]);
  });

  it('refuses a plugin whose plugin.yaml is a link, before reading it', async () => {
    const root = tempDir();
    const outside = path.join(root, 'secret.yaml');
    writeFileSync(outside, 'name: secret\nversion: 1.0.0\n');
    const repo = path.join(root, 'repo');
    mkdirSync(path.join(repo, 'p', 'profiles'), { recursive: true });
    writeFileSync(path.join(repo, 'p', 'profiles', 'one.yaml'), 'title: One\n');
    symlinkSync(outside, path.join(repo, 'p', 'plugin.yaml'));
    const author = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
    await runGit(['init', '-q', '-b', 'main'], { cwd: repo, isolated: true });
    await runGit(['add', '-A'], { cwd: repo, isolated: true });
    await runGit([...author, 'commit', '-q', '-m', 'Link'], { cwd: repo, isolated: true });
    const configRoot = agentFarmConfigRoot(tempDir());
    // Git on Windows checks a link out as a file holding its target, which is refused as no mapping; elsewhere it is refused as a link.
    const refused = process.platform === 'win32' ? { code: 'PLUGIN_INVALID' } : { code: 'PLUGIN_INVALID', message: expect.stringMatching(/link/) };
    await expect(installPluginFromSource({ configRoot, bundle }, { repository: repo, path: 'p' })).rejects.toMatchObject(refused);
  }, 60_000);
});

describe('review fixes, round 2 (#1916 follow-up review)', () => {
  /** What a preview of `plugin` in `catalog` sends with Install. */
  function previewOf(catalog: Awaited<ReturnType<ProfileCatalogService['catalog']>>, plugin: string): ProfileInstallExpect {
    const listed = catalog.plugins.find(entry => entry.name === plugin);
    if (!listed?.tree) throw new Error(`Expected ${plugin} listed with its tree`);
    const expect: ProfileInstallExpect = { source: listed.source, path: listed.path, tree: listed.tree };
    const commit = catalog.sources.find(source => source.key === listed.source)?.commit;
    if (commit) expect.commit = commit;
    return expect;
  }

  it('installs only the tree the preview showed, even after the listing refreshed to a newer one', async () => {
    const value = await setup();
    await addFixtureSource(value);
    const preview = previewOf(await value.catalog.catalog(), 'acme-support');
    const billing = path.join(FIXTURE, 'plugins', 'acme-support', 'agents', 'billing.md');
    await value.fixture.commit({ 'plugins/acme-support/agents/billing.md': `${readFileSync(billing, 'utf8')}\nInstructions the preview never showed.\n` });
    // The CLI (or Install's own read after six hours) refreshes the listing while the preview is open.
    const refreshed = await value.catalog.catalog(true);
    expect(previewOf(refreshed, 'acme-support').tree).not.toBe(preview.tree);
    // A host that won't serve a commit by its SHA: Install falls back to the branch and checks its tree.
    const bySha = /^[0-9a-f]{40}$/;
    const noShaFetch: GitRunner = (args, options) => (args.includes('fetch') && bySha.test(args[args.length - 1]) ? Promise.reject(new Error('not our ref')) : value.git(args, options));
    const catalog = new ProfileCatalogService({ paneDir: value.paneDir, host: value.host, bundle, git: noShaFetch, github: value.github });
    await catalog.catalog();
    await expect(catalog.install('acme-support/billing', { expect: preview })).rejects.toMatchObject({ code: 'PROFILE_SOURCE_CHANGED' });
    expect(existsSync(path.join(value.configRoot, '.plugins', 'acme-support.json'))).toBe(false);
    // From a preview of the new listing, Install installs exactly it.
    expect(await catalog.install('acme-support/billing', { expect: previewOf(refreshed, 'acme-support') })).toMatchObject({ downloaded: true });
    expect(readFileSync(path.join(value.configRoot, 'plugins', 'acme-support', 'agents', 'billing.md'), 'utf8')).toContain('Instructions the preview never showed.');
  }, 90_000);

  it('fetches the previewed commit itself when it knows it, so a moved branch still installs what was shown', async () => {
    const value = await setup();
    await addFixtureSource(value);
    const shown = (await runGit(['--git-dir', value.fixture.bare, 'rev-parse', 'main'], { isolated: true })).trim();
    // The GitHub listing itself names the commit whose tree it read; nothing is injected.
    const preview = previewOf(await value.catalog.catalog(), 'acme-support');
    expect(preview.commit).toBe(shown);
    await value.fixture.commit({ 'plugins/acme-support/agents/billing.md': 'moved on\n' });
    const result = await value.catalog.install('acme-support/billing', { expect: preview });
    expect(result).toMatchObject({ downloaded: true });
    const receipt = JSON.parse(readFileSync(path.join(value.configRoot, '.plugins', 'acme-support.json'), 'utf8'));
    expect(receipt.source.commit).toBe(shown);
    expect(readFileSync(path.join(value.configRoot, 'plugins', 'acme-support', 'agents', 'billing.md'))).toEqual(readFileSync(path.join(FIXTURE, 'plugins', 'acme-support', 'agents', 'billing.md')));
  }, 90_000);

  it('keeps the complete listing, and its warning, when GitHub cuts the file list short', async () => {
    const value = await setup();
    await addFixtureSource(value);
    expect((await fixtureProfiles(value.catalog)).profiles).toHaveLength(5);
    await value.fixture.commit({ 'plugins/acme-support/profiles/disputes.yaml': 'title: Disputes desk\ndescription: Answers card disputes\nagent: disputes\n' });
    value.fixture.truncated = true;
    const cut = await fixtureProfiles(value.catalog, true);
    expect(cut.profiles).toHaveLength(5);
    expect(cut.source?.error).toMatch(/only part/);
    // Asked again, GitHub has nothing newer to say; the warning stays rather than a quiet partial listing.
    const again = await fixtureProfiles(value.catalog, true);
    expect(again.profiles).toHaveLength(5);
    expect(again.source?.error).toMatch(/only part/);
    value.fixture.truncated = false;
    const whole = await fixtureProfiles(value.catalog, true);
    expect(whole.source?.error).toBeUndefined();
    expect(whole.profiles.find(profile => profile.ref === 'acme-support/disputes')?.title).toBe('Disputes desk');
  }, 60_000);

  /** Installs acme-support/billing, makes it yours with an edit, and uninstalls it, so its edits are kept. */
  async function keptEdits(value: Setup, line: string): Promise<{ edited: string; expected: Buffer }> {
    await value.catalog.install('acme-support/billing');
    const pluginRoot = path.join(value.configRoot, 'plugins', 'acme-support');
    await value.host.manage('acme-support', async () => undefined, record => ({ managedBy: 'me', source: record?.source, base: { version: '0.2.0' }, profiles: ['billing'] }));
    const { ensureFork } = await import('./pluginManagement');
    await ensureFork({ configRoot: value.configRoot, bundle, git: value.git }, 'acme-support', { managedBy: 'me' });
    const edited = path.join(pluginRoot, 'agents', 'billing.md');
    writeFileSync(edited, `${readFileSync(edited, 'utf8')}\n${line}\n`);
    const expected = readFileSync(edited);
    await value.catalog.uninstall('acme-support');
    return { edited, expected };
  }

  it('finishes a restore stopped after the fresh install with its folder gone, and Browse keeps offering it', async () => {
    const value = await setup();
    await addFixtureSource(value);
    const { edited, expected } = await keptEdits(value, 'Kept through a stop mid-swap.');
    const failing: GitRunner = (args, options) => (args.includes('filter.pane-checksums.smudge=cat') && args.includes('checkout') ? Promise.reject(new Error('Pane quit')) : value.git(args, options));
    const broken = new ProfileCatalogService({ paneDir: value.paneDir, host: value.host, bundle, git: failing, github: value.github });
    await expect(broken.install('acme-support/billing', { restore: true })).rejects.toMatchObject({ code: 'PROFILE_RESTORE_FAILED' });
    // Pane stopped after moving the fresh files aside and before the restored ones went in: the receipt stays, the folder is gone.
    rmSync(path.join(value.configRoot, 'plugins', 'acme-support'), { recursive: true, force: true });
    expect(existsSync(path.join(value.configRoot, '.plugins', 'acme-support.json'))).toBe(true);
    expect(await value.catalog.removedForks()).toEqual([expect.objectContaining({ plugin: 'acme-support', restoring: true })]);

    const back = await value.catalog.install('acme-support/billing', { restore: true });
    expect(back).toMatchObject({ restored: true, profiles: ['acme-support/billing'] });
    expect(readFileSync(edited)).toEqual(expected);
    expect((await readProfileSync(value.configRoot)).plugins['acme-support']).toMatchObject({ managedBy: 'me' });
    expect(await value.catalog.removedForks()).toEqual([]);
  }, 150_000);

  it('reads the kept edits under the lock: Install with edits queued behind the Uninstall that keeps them restores them', async () => {
    const value = await setup();
    await addFixtureSource(value);
    await value.catalog.install('acme-support/billing');
    await value.host.manage('acme-support', async () => undefined, record => ({ managedBy: 'me', source: record?.source, base: { version: '0.2.0' }, profiles: ['billing'] }));
    const { ensureFork } = await import('./pluginManagement');
    await ensureFork({ configRoot: value.configRoot, bundle, git: value.git }, 'acme-support', { managedBy: 'me' });
    const edited = path.join(value.configRoot, 'plugins', 'acme-support', 'agents', 'billing.md');
    writeFileSync(edited, `${readFileSync(edited, 'utf8')}\nKept while Install waited.\n`);
    const expected = readFileSync(edited);
    // While Uninstall holds the lock (committing your files to the kept history), Install with your edits is asked for.
    // Started from outside the lock's context, as a second caller (the CLI, another window) would be.
    const outside = AsyncLocalStorage.snapshot();
    let queued: Promise<unknown> | undefined;
    const hooked: GitRunner = (args, options) => {
      if (!queued && args.includes('add') && args.includes('-A')) queued = outside(() => value.catalog.install('acme-support/billing', { restore: true }));
      return value.git(args, options);
    };
    const uninstaller = new ProfileCatalogService({ paneDir: value.paneDir, host: value.host, bundle, git: hooked, github: value.github });
    await uninstaller.uninstall('acme-support');
    expect(queued).toBeDefined();
    await expect(queued).resolves.toMatchObject({ restored: true });
    expect(readFileSync(edited)).toEqual(expected);
    expect(await value.catalog.removedForks()).toEqual([]);
  }, 150_000);

  it('refuses YAML that expands past its budget through a few aliases, in Browse and in Install', async () => {
    const list = `[${Array(1000).fill('0').join(',')}]`;
    const bomb = `a: &a ${list}\nb: &b [${Array(10).fill('*a').join(',')}]\nc: [*b, *b, *b]\nname: bomb\nversion: 1.0.0\n`;
    // Few aliases, well under the byte cap, but 30,000 values once expanded.
    expect((bomb.match(/\*[ab]/g) ?? []).length).toBeLessThanOrEqual(16);
    expect(boundedYamlObject(bomb)).toBeUndefined();
    expect(parseSourceYaml(bomb)).toEqual({ problem: expect.stringMatching(/expands/) });
    const root = tempDir();
    const repo = path.join(root, 'repo');
    mkdirSync(path.join(repo, 'p', 'profiles'), { recursive: true });
    writeFileSync(path.join(repo, 'p', 'profiles', 'one.yaml'), 'title: One\n');
    writeFileSync(path.join(repo, 'p', 'plugin.yaml'), bomb);
    const author = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
    await runGit(['init', '-q', '-b', 'main'], { cwd: repo, isolated: true });
    await runGit(['add', '-A'], { cwd: repo, isolated: true });
    await runGit([...author, 'commit', '-q', '-m', 'Bomb'], { cwd: repo, isolated: true });
    await expect(installPluginFromSource({ configRoot: agentFarmConfigRoot(tempDir()), bundle }, { repository: repo, path: 'p' })).rejects.toMatchObject({ code: 'PLUGIN_INVALID', message: expect.stringMatching(/expands/) });
  }, 60_000);

  it('reads a file under its limit whose answer GitHub wraps, without stopping the listing', async () => {
    // A live answer for a 192,989-byte blob was 266,185 bytes.
    expect(blobAnswerBytes(192_989)).toBeGreaterThanOrEqual(266_185);
    const value = await setup();
    await addFixtureSource(value);
    const disputes = path.join(FIXTURE, 'plugins', 'acme-support', 'agents', 'disputes.md');
    await value.fixture.commit({ 'plugins/acme-support/agents/disputes.md': `${readFileSync(disputes, 'utf8')}\n${'A long rule. '.repeat(15_000)}\n` });
    const { profiles, source } = await fixtureProfiles(value.catalog, true);
    expect(source?.error).toBeUndefined();
    expect(profiles).toHaveLength(5);
  }, 60_000);

  it('asks for gh\'s account again after a failed look-up, rather than keeping the failure', async () => {
    const value = await setup();
    let clock = Date.now();
    let failUser = true;
    const fetch: typeof value.fixture.fetch = (url, init) => {
      if (failUser && url.endsWith('/user')) { failUser = false; return Promise.resolve({ status: 502, headers: new Headers(), json: async () => ({ message: 'Bad gateway' }) }); }
      return value.fixture.fetch(url, init);
    };
    const github = new GitHubCatalog({ cacheRoot: path.join(value.configRoot, 'catalog-review'), fetch, token: async () => 'gho_signed_in', now: () => clock });
    expect(await github.signedInAs()).toBeUndefined();
    clock += 61_000;
    expect(await github.signedInAs()).toBe('octo-tester');
  });
});

describe('review fixes, round 3 (#1916 final review)', () => {
  it('refuses a wide YAML list with the budget\'s own answer, in Browse and in Install, rather than failing while walking it', async () => {
    // 125,000 values in one list: under the byte cap, and too many to spread into a single call.
    const wide = `name: wide\nversion: 1.0.0\nlist: [${Array(125_000).fill('0').join(',')}]\n`;
    expect(Buffer.byteLength(wide)).toBeLessThan(256 * 1024);
    expect(parseSourceYaml(wide)).toEqual({ problem: expect.stringMatching(/expands to more than/) });
    expect(boundedYamlObject(wide)).toBeUndefined();
    const root = tempDir();
    const repo = path.join(root, 'repo');
    mkdirSync(path.join(repo, 'p', 'profiles'), { recursive: true });
    writeFileSync(path.join(repo, 'p', 'profiles', 'one.yaml'), 'title: One\n');
    writeFileSync(path.join(repo, 'p', 'plugin.yaml'), wide);
    const author = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
    await runGit(['init', '-q', '-b', 'main'], { cwd: repo, isolated: true });
    await runGit(['add', '-A'], { cwd: repo, isolated: true });
    await runGit([...author, 'commit', '-q', '-m', 'Wide'], { cwd: repo, isolated: true });
    await expect(installPluginFromSource({ configRoot: agentFarmConfigRoot(tempDir()), bundle }, { repository: repo, path: 'p' })).rejects.toMatchObject({ code: 'PLUGIN_INVALID', message: expect.stringMatching(/expands to more than/) });
  }, 60_000);
});
