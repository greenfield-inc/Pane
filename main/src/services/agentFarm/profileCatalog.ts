import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { sourceRepository, type PluginManagement, type PluginSource } from '../../../../shared/types/pluginManagement';
import {
  PROFILE_REF_PATTERN,
  githubRepository,
  parseSourceInput,
  sourceKey,
  sourceSpecLabel,
  sourceSpecOwner,
  type ProfileCatalog,
  type ProfileCatalogPlugin,
  type ProfileCatalogProfile,
  type ProfileCatalogSource,
  type ProfileInstallExpect,
  type ProfileInstallOptions,
  type ProfileInstallResult,
  type ProfileRemovedFork,
  type ProfileSourceKind,
  type ProfileSourceLookup,
  type ProfileSourceSpec,
  type ProfileUninstallResult,
} from '../../../../shared/types/profileCatalog';
import { managementOf, type ProfileSyncRecord } from '../../../../shared/types/profileSync';
import { boundary, decodeOptionalBoundary, type BoundarySchema } from '../../../../shared/validation/boundaryDecoder';
import { BUNDLED_AGENT_FARM_PLUGINS, agentFarmConfigRoot, bundledAgentFarm, bundledAgentFarmProcess, installedState, runAgentFarm, type AgentFarmRunner, type BundledAgentFarm } from './bundledAgentFarm';
import { readSourcesRecord, shippedSources, uniqueSources, type KnownSource } from './catalog/catalogSources';
import { GitCatalog } from './catalog/gitCatalog';
import { GitHubCatalog, type SourceListing } from './catalog/githubCatalog';
import { installPluginFromSource, type PluginFetchSpec } from './pluginInstall';
import { ensureFork, forkGitDir, runGit, type GitRunner } from './pluginManagement';
import { agentFarmReason, pluginFiles, writeAtomic } from './profileEditor';
import type { ProfileSyncHost } from './profileSync';
import { readProfileSync } from './profileSyncFile';
import { shownProfiles } from './profileVisibility';

/**
 * Browse profiles (T-164 rev 2, P-11, P-12, P-13): lists the profiles in your sources, looks up a
 * source before it is added, and installs and uninstalls per profile (Q-4). Install puts the plugin
 * on this computer (fetch → pack → validate → install, pluginInstall.ts) and shows only the profile
 * you chose; installing another of its profiles needs no download. Uninstall hides a profile; the
 * last one, or the whole plugin, removes the plugin, and a plugin you managed keeps its fork history
 * in `forks/.removed/` for 30 days, which installing it again offers back. Running Sessions keep their
 * snapshot (agentProfileGone). Pane's own plugin can have its profiles hidden but can't be removed.
 * Which profiles show is the plugin's record in sync.json, so it reaches your other computers.
 */

const BUNDLED: readonly string[] = BUNDLED_AGENT_FARM_PLUGINS;
/** How long a source's listing is kept before Browse lists it again: the 6-hourly check (P-4). */
const LISTING_MAX_AGE_MS = 6 * 60 * 60_000;
/** How long Pane keeps an uninstalled fork's history. */
const REMOVED_FORK_DAYS = 30;
const REMOVED_FORK_MS = REMOVED_FORK_DAYS * 24 * 60 * 60_000;

/** What `forks/.removed/<plugin>.json` keeps beside an uninstalled fork's history, so it can come back. */
interface RemovedFork {
  plugin: string;
  removedAt: number;
  version?: string;
  source?: { repository?: string; commit?: string; path?: string };
  base?: { version: string; commit?: string };
  profiles?: string[];
  /** A restore began (#1916 review): it is finished by Install with your edits, whatever state the plugin is in. */
  restoring?: boolean;
}

const removedForkSchema: BoundarySchema<RemovedFork> = boundary.object({
  plugin: boundary.string,
  removedAt: boundary.number,
  version: boundary.optional(boundary.string),
  source: boundary.optional(boundary.object({ repository: boundary.optional(boundary.string), commit: boundary.optional(boundary.string), path: boundary.optional(boundary.string) })),
  base: boundary.optional(boundary.object({ version: boundary.string, commit: boundary.optional(boundary.string) })),
  profiles: boundary.optional(boundary.array(boundary.string)),
  restoring: boundary.optional(boundary.boolean),
});

export interface ProfileCatalogOptions {
  paneDir: string;
  host: Pick<ProfileSyncHost, 'manage' | 'migrate' | 'editSources'>;
  bundle?: BundledAgentFarm | null;
  run?: AgentFarmRunner;
  git?: GitRunner;
  github?: GitHubCatalog;
  gitCatalog?: GitCatalog;
  now?: () => number;
}

/** What Install did under the lock: the plugin's version and profiles, and its source when it was downloaded. */
interface InstallOutcome {
  downloaded: boolean;
  version: string;
  all: string[];
  repository?: PluginSource;
  /** The kept fork it restored, read under the lock. */
  removed?: RemovedFork;
}

/** What Uninstall did under the lock: the profiles left showing (one hidden), or the plugin removed. */
interface UninstallOutcome {
  shown: string[];
  remaining?: string[];
  kept?: string;
}

interface SourceEntry extends ProfileSourceSpec {
  kind: ProfileSourceKind;
  recommended?: string[];
}

interface Listed {
  listing: SourceListing;
  at: number;
}

/** Splits `plugin/profile` (or a plugin's name alone), refusing anything else. */
function parseProfileRef(ref: string): { plugin: string; profile?: string } {
  if (!PROFILE_REF_PATTERN.test(ref)) throw new PaneError('PROFILE_REF_INVALID', `"${ref}" isn't a profile or plugin name.`, 'Pass plugin/profile (for one profile) or a plugin\'s name, as `runpane profiles sources list --json` lists them.');
  const [plugin, profile] = ref.split('/');
  return profile ? { plugin, profile } : { plugin };
}

export class ProfileCatalogService {
  private readonly configRoot: string;
  private readonly github: GitHubCatalog;
  private readonly gitCatalog: GitCatalog;
  private readonly listed = new Map<string, Listed>();
  private listing: Promise<ProfileCatalog> | null = null;

  constructor(private readonly options: ProfileCatalogOptions) {
    this.configRoot = agentFarmConfigRoot(options.paneDir);
    const cacheRoot = path.join(this.configRoot, 'catalog');
    this.github = options.github ?? new GitHubCatalog({ cacheRoot, now: options.now });
    this.gitCatalog = options.gitCatalog ?? new GitCatalog({ cacheRoot, git: options.git, now: options.now });
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private bundle(): BundledAgentFarm {
    const bundle = this.options.bundle === undefined ? bundledAgentFarm() : this.options.bundle;
    if (!bundle) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm, so it can\'t install profiles.', 'Reinstall Pane from runpane.com.');
    return bundle;
  }

  private pluginRoot(plugin: string): string {
    return path.join(this.configRoot, 'plugins', plugin);
  }

  /** The version Agent Farm's receipt says is installed, or undefined when the plugin isn't. */
  private async installedVersion(plugin: string): Promise<string | undefined> {
    try {
      const receipt = decodeOptionalBoundary(JSON.parse(await fs.readFile(path.join(this.configRoot, '.plugins', `${plugin}.json`), 'utf8')), boundary.object({ version: boundary.string }));
      return receipt?.version;
    } catch {
      return undefined;
    }
  }

  /** An installed plugin's profiles, by name, from its files. */
  private async pluginProfiles(plugin: string): Promise<string[]> {
    return (await pluginFiles(this.pluginRoot(plugin)).catch(() => []))
      .map(file => /^profiles\/([a-z][a-z0-9_-]*)\.yaml$/.exec(file)?.[1])
      .filter((name): name is string => !!name);
  }

  /** Every source Browse lists, in order: Pane's, the known ones, installed plugins' sources, then yours. */
  async sources(): Promise<SourceEntry[]> {
    const shipped: SourceEntry[] = shippedSources().map((known: KnownSource) => ({ ...known }));
    const records = (await readProfileSync(this.configRoot)).plugins;
    const installed: SourceEntry[] = Object.entries(records)
      .filter(([name, record]) => !BUNDLED.includes(name) && record.state !== 'deleted' && sourceRepository(record.source))
      .map(([, record]) => ({ repository: githubCanonical(sourceRepository(record.source) ?? ''), kind: 'installed' as const }));
    const added: SourceEntry[] = ((await readSourcesRecord(this.configRoot))?.sources ?? []).map(source => ({ ...source, kind: 'added' as const }));
    // A source you added that Pane also ships stays Pane's (it can't be removed); one installed from stays yours.
    return uniqueSources([...shipped, ...added, ...installed]);
  }

  private async read(source: ProfileSourceSpec, reserve?: number): Promise<SourceListing> {
    const github = githubRepository(source.repository);
    if (github) return this.github.list(github.owner, github.repo, source, reserve);
    return this.gitCatalog.list(source);
  }

  /**
   * What Browse shows: every source's listing (from memory, else read with ETags; `refresh` reads every
   * source again), each profile marked installed when it shows in Profiles here.
   */
  catalog(refresh = false): Promise<ProfileCatalog> {
    if (this.listing && !refresh) return this.listing;
    const work = this.build(refresh).finally(() => { if (this.listing === work) this.listing = null; });
    this.listing = work;
    return work;
  }

  private async build(refresh: boolean): Promise<ProfileCatalog> {
    const removedForks = await this.removedForks();
    const entries = await this.sources();
    const records = (await readProfileSync(this.configRoot)).plugins;
    const sources: ProfileCatalogSource[] = [];
    const plugins: ProfileCatalogPlugin[] = [];
    const profiles: ProfileCatalogProfile[] = [];
    await Promise.all(entries.map(async entry => {
      const key = sourceKey(entry);
      const known = this.listed.get(key);
      if (refresh || !known || this.now() - known.at > LISTING_MAX_AGE_MS) {
        this.listed.set(key, { listing: await this.read(entry), at: this.now() });
      }
    }));
    for (const entry of entries) {
      const key = sourceKey(entry);
      const listing = this.listed.get(key)?.listing ?? { plugins: [] };
      const source: ProfileCatalogSource = { repository: entry.repository, key, label: sourceSpecLabel(entry), owner: sourceSpecOwner(entry), kind: entry.kind };
      if (entry.ref) source.ref = entry.ref;
      if (entry.path) source.path = entry.path;
      if (listing.branch) source.branch = listing.branch;
      if (listing.commit) source.commit = listing.commit;
      if (listing.refreshedAt) source.refreshedAt = listing.refreshedAt;
      if (listing.refreshesAt) source.refreshesAt = listing.refreshesAt;
      if (listing.notFound) source.error = `${source.label} is private or doesn't exist, as far as Pane can see.`;
      else if (listing.error) source.error = listing.error;
      const github = githubRepository(entry.repository);
      const web = github ? `https://github.com/${github.owner}/${github.repo}` : undefined;
      if (web) source.webUrl = web;
      sources.push(source);
      for (const plugin of listing.plugins) {
        if (plugins.some(known => known.name === plugin.name)) continue;
        const installedVersion = await this.installedVersion(plugin.name);
        const record = records[plugin.name];
        const shown = installedVersion === undefined ? [] : shownProfiles(record, await this.pluginProfiles(plugin.name));
        const entryPlugin: ProfileCatalogPlugin = { name: plugin.name, version: plugin.version, path: plugin.path, source: key, profiles: plugin.profiles.map(profile => profile.name) };
        if (installedVersion !== undefined) entryPlugin.installedVersion = installedVersion;
        if (plugin.tree) entryPlugin.tree = plugin.tree;
        plugins.push(entryPlugin);
        for (const listed of plugin.profiles) {
          const ref = `${plugin.name}/${listed.name}`;
          const profile: ProfileCatalogProfile = {
            ref,
            plugin: plugin.name,
            name: listed.name,
            source: key,
            agents: listed.agents,
            skills: listed.skills,
            recommended: entry.recommended?.includes(ref) === true,
            installed: shown.includes(listed.name),
          };
          for (const field of ['title', 'description', 'photo', 'photoRefused', 'harness', 'model', 'effort'] as const) {
            const value = listed[field];
            if (value) profile[field] = value;
          }
          if (listed.variants) profile.variants = listed.variants;
          if (web) {
            const folder = [entry.path, plugin.path].filter(Boolean).join('/');
            profile.filesUrl = `${web}/tree/${encodeURIComponent(listing.branch ?? 'HEAD')}${folder ? `/${folder}` : ''}`;
          }
          profiles.push(profile);
        }
      }
    }
    return { sources, plugins, profiles, github: await this.github.status(), removedForks };
  }

  /**
   * Add source's look-up (R17): reads the repository's file list (as you, when gh is signed in) and
   * lists its plugins, before anything is saved.
   */
  async lookup(input: string): Promise<ProfileSourceLookup> {
    const spec = parseSourceInput(input);
    if (!spec) throw new PaneError('PROFILE_SOURCE_INVALID', `"${input.trim()}" isn't a GitHub repository URL, owner/repo, or a Git URL.`, 'Paste the repository\'s address, such as https://github.com/acme/agent-plugins.');
    const key = sourceKey(spec);
    const label = sourceSpecLabel(spec);
    if ((await this.sources()).some(source => sourceKey(source) === key && (source.kind === 'added' || source.kind === 'pane' || source.kind === 'known'))) {
      return { kind: 'already-added', label, key };
    }
    // A look-up the person is waiting on may use the last few requests a refresh keeps back.
    const listing = await this.read(spec, 0);
    if (listing.notFound) {
      if (!githubRepository(spec.repository)) return { kind: 'not-found', label, signedIn: false };
      const status = await this.github.status();
      const account = status.signedIn ? await this.github.signedInAs() : undefined;
      return account ? { kind: 'not-found', label, signedIn: true, account } : { kind: 'not-found', label, signedIn: status.signedIn };
    }
    if (listing.error && !listing.plugins.length && !listing.branch) {
      throw new PaneError('PROFILE_SOURCE_UNREADABLE', listing.error, listing.refreshesAt ? 'Try again after that time, or sign in with gh for a higher limit.' : 'Check the address and your connection, then try again.');
    }
    const branch = listing.branch ?? spec.ref ?? 'HEAD';
    this.listed.set(key, { listing, at: this.now() });
    if (!listing.plugins.length) return listing.commit ? { kind: 'no-plugins', label, branch, commit: listing.commit } : { kind: 'no-plugins', label, branch };
    const found: ProfileSourceLookup = { kind: 'found', source: spec, key, label, branch, plugins: listing.plugins.map(plugin => ({ name: plugin.name, profiles: plugin.profiles.map(profile => profile.title ?? profile.name) })) };
    if (listing.commit) found.commit = listing.commit;
    return found;
  }

  /** Adds a source after looking it up; only one with plugins is added. Returns the look-up. */
  async addSource(input: string): Promise<ProfileSourceLookup> {
    const lookup = await this.lookup(input);
    if (lookup.kind !== 'found') return lookup;
    // Applied to the sources as they are under sync's lock, so two adds (or an arriving sync) both stay (#1916 review).
    await this.options.host.editSources(current => [...current.filter(source => sourceKey(source) !== lookup.key), lookup.source]);
    this.listing = null;
    return lookup;
  }

  /**
   * Removes a source you added (by its key, URL or owner/repo). Plugins installed from it stay, still
   * managed by their owner. Pane's own and known sources can't be removed.
   */
  async removeSource(input: string): Promise<{ removed: string }> {
    const spec = parseSourceInput(input);
    const key = spec ? sourceKey(spec) : input.trim();
    let found = false;
    await this.options.host.editSources(current => {
      const kept = current.filter(source => sourceKey(source) !== key && sourceKey(source) !== input.trim());
      found = kept.length !== current.length;
      return found ? kept : undefined;
    });
    if (!found) {
      const shipped = shippedSources().some(source => sourceKey(source) === key);
      throw new PaneError('PROFILE_SOURCE_UNKNOWN', shipped ? `${input.trim()} ships with Pane, so it can't be removed.` : `${input.trim()} isn't a source you added.`, 'Run `runpane profiles sources list` for the sources you added.');
    }
    this.listed.delete(key);
    this.listing = null;
    return { removed: key };
  }

  /** Fork histories of plugins you uninstalled, newest first; those older than 30 days are deleted here. */
  async removedForks(): Promise<ProfileRemovedFork[]> {
    const folder = path.join(this.configRoot, 'forks', '.removed');
    const kept: ProfileRemovedFork[] = [];
    for (const file of await fs.readdir(folder).catch(() => [])) {
      if (!file.endsWith('.json')) continue;
      const plugin = file.slice(0, -'.json'.length);
      const removed = await this.readRemoved(plugin);
      if (!removed) continue;
      if (this.now() - removed.removedAt > REMOVED_FORK_MS && !removed.restoring) {
        await fs.rm(path.join(folder, `${plugin}.git`), { recursive: true, force: true }).catch(() => undefined);
        await fs.rm(path.join(folder, file), { force: true }).catch(() => undefined);
        continue;
      }
      const entry: ProfileRemovedFork = { plugin, removedAt: removed.removedAt, expiresAt: removed.removedAt + REMOVED_FORK_MS };
      if (removed.restoring) entry.restoring = true;
      kept.push(entry);
    }
    return kept.sort((a, b) => b.removedAt - a.removedAt);
  }

  private async readRemoved(plugin: string): Promise<RemovedFork | undefined> {
    try { return decodeOptionalBoundary(JSON.parse(await fs.readFile(path.join(this.configRoot, 'forks', '.removed', `${plugin}.json`), 'utf8')), removedForkSchema); }
    catch { return undefined; }
  }

  /**
   * Installs one profile (Q-4). Its plugin already here (at any version): the profile shows, with no
   * download, from the version you have. Otherwise its plugin is installed from the source it is
   * listed in, exactly as Browse listed it (its folder's tree), showing only that profile; with
   * `restore`, your edits from its kept fork history come back and it is yours again. Every decision
   * (installed or not, which profiles show) is made under sync's lock, so two Installs at once never
   * undo each other (#1916 review).
   */
  async install(ref: string, options: ProfileInstallOptions = {}, from: 'browse' | 'cli' = 'cli'): Promise<ProfileInstallResult> {
    const { plugin, profile } = parseProfileRef(ref);
    if (!profile) throw new PaneError('PROFILE_REF_INVALID', `Install takes one profile, plugin/profile; "${ref}" is a plugin.`, 'Pass the profile, such as greenfield/orchestrator.');
    // A plugin with no management state yet is classified first; the pass takes sync's lock itself.
    if ((await readProfileSync(this.configRoot)).plugins[plugin]?.managedBy === undefined && await this.installedVersion(plugin) !== undefined) await this.options.host.migrate();
    const context = { configRoot: this.configRoot, bundle: this.bundle(), run: this.options.run, git: this.options.git };
    let shown: string[] = [];
    // Everything below, the kept fork's archive included (read, used, then deleted), happens under sync's
    // lock, the same lock Uninstall keeps an archive under (#1916 review).
    const outcome = await this.options.host.manage(plugin, async (): Promise<InstallOutcome> => {
      const removed = options.restore ? await this.readRemoved(plugin) : undefined;
      if (options.restore && !removed) throw new PaneError('PROFILE_NO_KEPT_EDITS', `Pane keeps no edits of ${plugin} to bring back.`, 'Install it without bringing edits back.');
      // The restore is recorded before anything changes, so one that stops anywhere is finished by the next
      // Install with your edits, whatever the receipt and the plugin's folder say, and Browse keeps offering it.
      if (removed && !removed.restoring) await this.writeRemoved({ ...removed, restoring: true });
      const version = await this.installedVersion(plugin);
      if (version !== undefined) {
        // A restore picked up again: your files come back first, then the profile is looked for in them.
        if (removed) await this.restoreFork(plugin);
        const all = await this.pluginProfiles(plugin);
        if (!all.includes(profile)) {
          throw new PaneError('PROFILE_NOT_IN_VERSION', `${plugin} ${version}, the version you have, has no profile ${profile}; a newer version adds it.`, `Update ${plugin} first (Profiles › Update), then install ${plugin}/${profile}.`);
        }
        return { downloaded: false, version, all, removed };
      }
      // From Browse, a download installs only the preview it names (#1916 review); the CLI takes the listing as it is now.
      if (from === 'browse' && !options.expect) {
        throw new PaneError('PROFILE_PREVIEW_INCOMPLETE', `Browse's listing of ${plugin} doesn't say exactly which files it has, so Pane won't install it unseen. Nothing was installed.`, 'Refresh Browse profiles, look at the profile again, then Install.');
      }
      const listed = await this.listedSource(plugin, profile, options.expect);
      const result = await installPluginFromSource(context, listed.fetch, packed => {
        if (packed.name !== plugin) throw new PaneError('PLUGIN_INVALID', `${listed.label} now names this plugin ${packed.name}, not ${plugin}. Nothing was installed.`, 'Refresh Browse profiles, then try again.');
        if (!packed.profiles.includes(profile)) throw new PaneError('PLUGIN_INVALID', `${plugin} on ${listed.label} no longer has the profile ${profile}. Nothing was installed.`, 'Refresh Browse profiles, then try again.');
      });
      if (removed) await this.restoreFork(plugin);
      const repository: PluginSource = { repository: listed.fetch.repository, commit: result.commit };
      if (listed.fetch.path) repository.path = listed.fetch.path;
      return { downloaded: true, version: result.version, all: result.profiles, repository, removed };
    }, (record, done): PluginManagement | undefined => {
      const removed = done.removed;
      if (removed) {
        shown = [...new Set([...(removed.profiles ?? []), profile])].filter(name => done.all.includes(name)).sort();
        const management: PluginManagement = { ...baseManagement(record, plugin), managedBy: 'me', profiles: shown };
        if (done.repository) management.source = done.repository;
        if (removed.base) management.base = removed.base;
        return management;
      }
      if (done.repository) {
        shown = [profile];
        return { managedBy: 'plugin', source: done.repository, profiles: [profile] };
      }
      shown = shownProfiles(record, done.all);
      if (shown.includes(profile)) return undefined;
      shown = [...shown, profile].sort();
      return { ...baseManagement(record, plugin), profiles: shown };
    }, async done => {
      // The kept history goes only once the record that makes the plugin yours is saved, still under the lock.
      if (done.removed) await this.discardRemoved(plugin);
    });
    this.listing = null;
    return { plugin, profile: `${plugin}/${profile}`, version: outcome.version, profiles: shown.map(name => `${plugin}/${name}`), downloaded: outcome.downloaded, restored: !!outcome.removed };
  }

  /**
   * Where Install fetches `plugin` from. From a preview, exactly what it showed (`expect`: the source, the
   * plugin's folder and its tree, and the commit when known), whatever the listing says now; from the CLI,
   * the source and folder tree Pane lists now. A fetch whose folder differs is refused (#1916 review).
   */
  private async listedSource(plugin: string, profile: string, expect?: ProfileInstallExpect): Promise<{ fetch: PluginFetchSpec; label: string }> {
    const catalog = await this.catalog();
    const notListed = () => new PaneError('PROFILE_NOT_LISTED', `None of your sources lists ${plugin}/${profile}.`, 'Run `runpane profiles sources list` to see your sources, add the one it comes from with `runpane profiles sources add`, then try again.');
    let sourceKeyed: string | undefined;
    let pluginPath: string;
    let tree: string | undefined;
    if (expect) {
      sourceKeyed = expect.source;
      pluginPath = expect.path;
      tree = expect.tree;
    } else {
      const listed = catalog.profiles.find(entry => entry.ref === `${plugin}/${profile}`);
      const listedPlugin = catalog.plugins.find(entry => entry.name === plugin);
      if (!listed || !listedPlugin) throw notListed();
      sourceKeyed = listed.source;
      pluginPath = listedPlugin.path;
      tree = listedPlugin.tree;
    }
    const source = catalog.sources.find(entry => entry.key === sourceKeyed);
    if (!source) throw notListed();
    if (!tree) throw new PaneError('PROFILE_SOURCE_CHANGED', `Pane's listing of ${source.label} doesn't say exactly which files ${plugin} has, so it won't install it unseen. Nothing was installed.`, 'Refresh Browse profiles, look at the profile again, then Install.');
    const folder = [source.path, pluginPath].filter(Boolean).join('/');
    const fetch: PluginFetchSpec = { repository: source.repository, tree };
    const commitish = source.ref ?? source.branch;
    if (commitish) fetch.ref = commitish;
    // A preview's commit is fetched itself. Without a preview (the CLI) a GitHub source is fetched at its
    // branch and checked against the listed tree, so a branch that moved is refused rather than the older
    // plugin installed quietly (#1916 review); other hosts keep pinning the commit they listed.
    const commit = expect ? expect.commit : githubRepository(source.repository) ? undefined : source.commit;
    if (commit) fetch.commit = commit;
    if (folder) fetch.path = folder;
    return { fetch, label: source.label };
  }

  /**
   * Uninstalls a profile (`plugin/profile`: it leaves Profiles, New and the sidebar on every computer;
   * its files stay in the plugin) or a whole plugin (its name). The last profile of a plugin removes
   * the plugin, through `agent-farm plugin uninstall`; a plugin you manage, or one whose files you
   * changed, first has its history (with your files as they are) moved to `forks/.removed/` for 30
   * days. Pane's own plugin keeps its files: its profiles are hidden, and the plugin itself can't be
   * removed. Which profiles show, and whether this is the last, is decided under sync's lock (#1916 review).
   */
  async uninstall(ref: string): Promise<ProfileUninstallResult> {
    const { plugin, profile } = parseProfileRef(ref);
    const bundled = BUNDLED.includes(plugin);
    if (!profile && bundled) throw new PaneError('PROFILE_PLUGIN_BUILT_IN', `${plugin} ships with Pane, so it can't be removed; you can hide its profiles one by one.`, `Uninstall its profiles instead, such as ${plugin}/orchestrator.`);
    if ((await readProfileSync(this.configRoot)).plugins[plugin]?.managedBy === undefined && await this.installedVersion(plugin) !== undefined) await this.options.host.migrate();
    const outcome = await this.options.host.manage(plugin, async (): Promise<UninstallOutcome> => {
      const version = await this.installedVersion(plugin);
      if (version === undefined) throw new PaneError('PROFILE_NOT_INSTALLED', `${plugin} isn't installed on this computer.`, 'Run `runpane profiles sources list --json` for what is installed.');
      const record = (await readProfileSync(this.configRoot)).plugins[plugin];
      const shown = shownProfiles(record, await this.pluginProfiles(plugin));
      if (profile && !shown.includes(profile)) throw new PaneError('PROFILE_NOT_INSTALLED', `${plugin}/${profile} isn't installed on this computer.`, 'Run `runpane profiles sources list --json` for what is installed.');
      const remaining = profile ? shown.filter(name => name !== profile) : [];
      if (profile && (remaining.length || bundled)) return { remaining, shown };
      // A fork's history is kept; so are the changed files of a plugin edited without forking, which Agent
      // Farm's uninstall would leave behind with no receipt and so block a reinstall (QA F-3).
      const changed = record && record.managedBy !== 'me' && await installedState(this.configRoot, plugin) === 'edited';
      const kept = record && (record.managedBy === 'me' || changed) ? await this.keepFork(plugin, record, version, shown) : undefined;
      await this.agentFarmUninstall(plugin);
      // Your edits are in the kept history; what Agent Farm left behind (your changed files) goes.
      if (kept) await fs.rm(this.pluginRoot(plugin), { recursive: true, force: true });
      return { shown, kept };
    }, (record, done) => (done.remaining ? { ...baseManagement(record, plugin), profiles: done.remaining } : undefined));
    this.listing = null;
    if (outcome.remaining && profile) return { plugin, removed: [`${plugin}/${profile}`], pluginRemoved: false };
    const result: ProfileUninstallResult = { plugin, removed: outcome.shown.map(name => `${plugin}/${name}`), pluginRemoved: true };
    if (outcome.kept) result.keptFork = outcome.kept;
    return result;
  }

  private async agentFarmUninstall(plugin: string): Promise<void> {
    try {
      await (this.options.run ?? runAgentFarm)(bundledAgentFarmProcess(this.bundle(), ['plugin', 'uninstall', plugin], this.configRoot));
    } catch (error) {
      if (error instanceof PaneError) throw error;
      const stderr = decodeOptionalBoundary(error, boundary.object({ stderr: boundary.string }))?.stderr ?? '';
      throw new PaneError('PROFILE_UNINSTALL_FAILED', `Agent Farm couldn't uninstall ${plugin}: ${agentFarmReason({ stderr, fallback: reasonOf(error) }, [], plugin)}.`, 'Try again; if it repeats, restart Pane.');
    }
  }

  /**
   * Keeps a fork's history when its plugin is uninstalled: your files as they are now are committed
   * to it, and it moves to `forks/.removed/<plugin>.git`, with what it needs to come back.
   */
  private async keepFork(plugin: string, record: ProfileSyncRecord, version: string, profiles: string[]): Promise<string> {
    const git = this.options.git ?? runGit;
    // An archive whose restore hasn't finished is your edits, not yet back: it stays as it is.
    const pending = await this.readRemoved(plugin);
    if (pending?.restoring) return path.join(this.configRoot, 'forks', '.removed', `${plugin}.git`);
    const gitDir = forkGitDir(this.configRoot, plugin);
    if (!await fs.stat(gitDir).then(() => true, () => false)) {
      await ensureFork({ configRoot: this.configRoot, bundle: this.options.bundle, git: this.options.git }, plugin, managementOf(record));
    }
    if (!await fs.stat(gitDir).then(() => true, () => false)) {
      throw new PaneError('PROFILE_UNINSTALL_FAILED', `Pane couldn't keep your edits to ${plugin} in its history, so it wasn't uninstalled.`, 'Try again; if it repeats, copy the plugin folder somewhere first.');
    }
    const root = this.pluginRoot(plugin);
    await git(['--git-dir', gitDir, '--work-tree', root, 'add', '-A'], { cwd: root, isolated: true });
    await git(['--git-dir', gitDir, '--work-tree', root, '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '--allow-empty', '-m', `Kept when you uninstalled ${plugin}`], { cwd: root, isolated: true });
    const folder = path.join(this.configRoot, 'forks', '.removed');
    await fs.mkdir(folder, { recursive: true });
    const target = path.join(folder, `${plugin}.git`);
    await fs.rm(target, { recursive: true, force: true });
    await fs.rename(gitDir, target);
    const kept: RemovedFork = { plugin, removedAt: this.now(), version, profiles };
    if (record.source && 'repository' in record.source) kept.source = record.source;
    if (record.base) kept.base = record.base;
    await this.writeRemoved(kept);
    return target;
  }

  /**
   * Brings a kept fork back over a fresh install: its history returns to forks/, and its newest files
   * are the plugin's files, byte for byte. Staged first (#1916 review): the kept history is copied,
   * its files checked out and checked beside the plugin, and only then swapped in; the archive in
   * forks/.removed stays until the install's record is saved (`discardRemoved`), so a restore that
   * stops part way can run again.
   */
  private async restoreFork(plugin: string): Promise<void> {
    const git = this.options.git ?? runGit;
    const kept = path.join(this.configRoot, 'forks', '.removed', `${plugin}.git`);
    const gitDir = forkGitDir(this.configRoot, plugin);
    const root = this.pluginRoot(plugin);
    const stage = path.join(this.configRoot, 'drafts', `.restore-${plugin}-${randomBytes(4).toString('hex')}`);
    const files = path.join(stage, 'files');
    const history = path.join(stage, 'history.git');
    const replaced = path.join(stage, 'replaced');
    const index = path.join(stage, 'index');
    try {
      await fs.mkdir(files, { recursive: true });
      await fs.cp(kept, history, { recursive: true });
      // The fork's plugin.yaml filter is required and has only a clean side (it drops the pack's checksums);
      // a required filter with no smudge stops a checkout, and writing files back changes nothing, so `cat`.
      const inStage = ['--git-dir', history, '--work-tree', files, '-c', 'filter.pane-checksums.smudge=cat'];
      await git([...inStage, 'checkout', '-f', 'HEAD', '--', '.'], { cwd: files, isolated: true, index });
      const left = await git([...inStage, 'status', '--porcelain', '--untracked-files=all'], { cwd: files, isolated: true, index });
      if (left.trim()) throw new Error(`the staged files differ from the kept history: ${left.trim().split('\n')[0]}`);
      const hadRoot = await fs.stat(root).then(() => true, () => false);
      if (hadRoot) await fs.rename(root, replaced);
      try {
        await fs.rename(files, root);
      } catch (error) {
        if (hadRoot) await fs.rename(replaced, root).catch(() => undefined);
        throw error;
      }
      await fs.rm(gitDir, { recursive: true, force: true });
      await fs.rename(history, gitDir);
      await git(['--git-dir', gitDir, 'config', 'core.worktree', root], { isolated: true });
      await git(['--git-dir', gitDir, 'read-tree', 'HEAD'], { isolated: true });
    } catch (error) {
      if (error instanceof PaneError) throw error;
      throw new PaneError('PROFILE_RESTORE_FAILED', `Pane couldn't bring your edits to ${plugin} back (${reasonOf(error)}). They are still kept.`, `Install ${plugin} with your edits again; Pane picks up where it stopped.`);
    } finally {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async writeRemoved(removed: RemovedFork): Promise<void> {
    const folder = path.join(this.configRoot, 'forks', '.removed');
    await fs.mkdir(folder, { recursive: true });
    await writeAtomic(path.join(folder, `${removed.plugin}.json`), `${JSON.stringify(removed, null, 2)}\n`);
  }

  /** Deletes a kept history once a restore is recorded. */
  private async discardRemoved(plugin: string): Promise<void> {
    const folder = path.join(this.configRoot, 'forks', '.removed');
    await fs.rm(path.join(folder, `${plugin}.git`), { recursive: true, force: true });
    await fs.rm(path.join(folder, `${plugin}.json`), { force: true });
  }
}

/** A record's management fields to change, or Pane's own plugin's when it has none yet. */
function baseManagement(record: ProfileSyncRecord | undefined, plugin: string): PluginManagement {
  if (record?.managedBy !== undefined) return managementOf(record);
  return { managedBy: BUNDLED.includes(plugin) || record?.state === 'pane' ? 'plugin' : 'me' };
}

/** A GitHub repository as Browse keys it (`https://github.com/<owner>/<repo>`); any other repository as it is. */
function githubCanonical(repository: string): string {
  const github = githubRepository(repository);
  return github ? `https://github.com/${github.owner}/${github.repo}` : repository;
}
