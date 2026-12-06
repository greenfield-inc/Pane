import { createHash, randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { PANE_PROFILE_PLUGIN } from '../../../../shared/agentProfiles';
import { sourceLabel, sourceRepository, type PluginManagement, type PluginSource } from '../../../../shared/types/pluginManagement';
import {
  PLUGIN_UPDATE_CHECK_INTERVAL_MS,
  PLUGIN_VERSIONS_KEPT,
  pluginReinstallNoticeSchema,
  pluginUpdateRunSchema,
  updateCounts,
  versionLabel,
  type PluginKeptVersion,
  type PluginReinstallNotice,
  type PluginUpdate,
  type PluginUpdateChange,
  type PluginUpdateFailure,
  type PluginUpdateProgress,
  type PluginUpdateResult,
  type PluginUpdateRun,
  type PluginUpdatesState,
  type PluginUpdateStep,
  type PluginUpdateTarget,
  type PluginVersionRef,
} from '../../../../shared/types/pluginUpdates';
import { managementOf, type ProfileSyncRecord, type ProfileSyncState } from '../../../../shared/types/profileSync';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import {
  BUNDLED_AGENT_FARM_PLUGINS,
  bundledAgentFarm,
  bundledAgentFarmProcess,
  holdBundledPlugin,
  receiptInventory,
  releaseHeldPlugin,
  REINSTALL_NOTICE_FILE,
  runAgentFarm,
  type AgentFarmRunner,
  type BundledAgentFarm,
} from './bundledAgentFarm';
import { runGit, type GitRunner } from './pluginManagement';
import { defaultSourceReader, manifestVersionOf, type SourceReader } from './pluginSources';
import { agentFarmReason, pluginFiles } from './profileEditor';
import { readProfileSync, writeProfileSync } from './profileSyncFile';

/**
 * Profile plugin updates (T-164 rev 2 P-4, P-5, P-6, P-8). Behind the Profiles switch: the caller
 * (ipc/profiles.ts) builds one only while it is on, and nothing here runs otherwise.
 *
 * - **Check** reads each plugin's source (Q-1: its default branch; Q-2: greenfield's is Pane's own
 *   bundle) and remembers what's newer. It never installs, and a source it can't reach keeps what
 *   was known (offline and rate limits fail quietly). Forks are read only to count their source's
 *   new commits, which never count as updates.
 * - **Update** is the person's click: fetch the commit, `agent-farm plugin pack` it into
 *   `versions/<plugin>/<commit>/`, `plugin validate`, then `plugin install` (which is atomic). A
 *   version that fails its checks installs nothing, keeps its dot with a warning, and isn't tried
 *   again by Update all until the source moves on.
 * - **Roll back** installs the version before from `versions/`, which keeps the last 3, and marks
 *   the newer one skipped on the plugin's sync record so its dot stays quiet.
 *
 * Its own state, per computer, is `<PANE_DIR>/agent-farm/updates.json`.
 */

const BUNDLED: readonly string[] = BUNDLED_AGENT_FARM_PLUGINS;
const STATE_FILE = 'updates.json';
const SECTIONS = ['profiles', 'agents', 'skills', 'instructions', 'references'];

/** What an update or roll back needs of profile sync: its lock, and the plugin's record. */
interface PluginUpdatesHost {
  /** Runs an install under sync's lock and records it before the lock goes (as the editor's saves do). */
  exclusive<T>(plugin: string, work: () => Promise<T>): Promise<T>;
  /** Sets a plugin's management fields (its source's commit, skipped versions) on its sync record. */
  setManagement(plugin: string, patch: Partial<PluginManagement>): Promise<boolean>;
  /** Brings `plugins`' records up to date with their files (ProfileSyncHost.state); throws while the switch is off. */
  state(from?: string, plugins?: readonly string[]): Promise<ProfileSyncState>;
  /** Keeps a source-managed plugin's files as the version other computers have, before the first change here (pluginVersionSync.ts). */
  keepSharedBase(plugin: string): Promise<void>;
  /** Lets that copy go once the plugin is back on the shared version. */
  settleSharedBase(plugin: string): Promise<void>;
}

/**
 * Credentials in a repository URL (`https://user:token@host/…`) taken out of text Pane logs, stores
 * or returns (review): the scheme and host stay, the userinfo reads `***`.
 */
export function redactCredentials(text: string): string {
  return text
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@')
    // Userinfo that lost its scheme ("user:token@host/repo", as a shortened label reads; review 2).
    .replace(/(^|[\s'"(=])[^\s/@:'"()=]+:[^\s/@'"]+@(?=[^\s/@'"]+)/g, '$1***@');
}

/** A source as people read it, with any userinfo taken out of its repository first (review 2: a label never carries a token). */
function sourceText(source: PluginSource | undefined): string | undefined {
  if (!source || !('repository' in source)) return sourceLabel(source);
  return redactCredentials(sourceLabel({ ...source, repository: source.repository.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1') }) ?? '') || undefined;
}

export interface PluginUpdatesOptions {
  configRoot: string;
  host: PluginUpdatesHost;
  bundle?: BundledAgentFarm | null;
  run?: AgentFarmRunner;
  git?: GitRunner;
  reader?: SourceReader;
  now?: () => number;
  log?: (message: string) => void;
  /** Called with the new state whenever it changes (a check, a step of an update, a result). */
  onChanged?: (state: PluginUpdatesState) => void;
  /** Called after an install changed a plugin, so Sessions are re-checked and the change is synced. */
  onInstalled?: (plugin: string) => void;
}

interface StoredHead {
  from: PluginVersionRef;
  to: PluginVersionRef & { commit: string };
  changes: PluginUpdateChange[];
  bundled: boolean;
  files?: string[];
}

interface StoredVersion {
  version: string;
  commit: string;
  installedAt: number;
}

interface StoredState {
  version: 1;
  checkedAt?: number;
  heads: Record<string, StoredHead>;
  failed: Record<string, PluginUpdateFailure>;
  versions: Record<string, StoredVersion[]>;
  upstream: Record<string, { commit: string; changes: number }>;
  /** Skipped versions of plugins without a sync record (an unedited greenfield has none). */
  skipped: Record<string, string[]>;
  lastRun?: PluginUpdateRun;
}

const refSchema = boundary.object({ version: boundary.optional(boundary.string), commit: boundary.optional(boundary.string) });
const storedSchema = boundary.object({
  version: boundary.literal(1),
  checkedAt: boundary.optional(boundary.number),
  heads: boundary.record(boundary.object({
    from: refSchema,
    to: boundary.object({ version: boundary.optional(boundary.string), commit: boundary.string }),
    changes: boundary.array(boundary.object({ commit: boundary.string, message: boundary.string, date: boundary.optional(boundary.string) })),
    bundled: boundary.boolean,
    files: boundary.optional(boundary.array(boundary.string)),
  })),
  failed: boundary.record(boundary.object({ commit: boundary.string, reason: boundary.string, file: boundary.optional(boundary.string), at: boundary.number })),
  versions: boundary.record(boundary.array(boundary.object({ version: boundary.string, commit: boundary.string, installedAt: boundary.number }))),
  upstream: boundary.record(boundary.object({ commit: boundary.string, changes: boundary.number })),
  skipped: boundary.record(boundary.array(boundary.string)),
  lastRun: boundary.optional(pluginUpdateRunSchema),
});

const receiptSchema = boundary.object({
  version: boundary.string,
  source: boundary.optional(boundary.object({ repository: boundary.optional(boundary.string), commit: boundary.optional(boundary.string), path: boundary.optional(boundary.string) })),
  checksums: boundary.optional(boundary.record(boundary.string)),
});
type Receipt = { version: string; source?: { repository?: string; commit?: string; path?: string }; checksums?: Record<string, string> };

/** The key a set of plugin files is known by when it has no commit (Pane's bundle): a hash of its checksums. */
function bundleKey(checksums: Record<string, string>): string {
  const entries = Object.entries(checksums).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `bundle-${createHash('sha256').update(JSON.stringify(entries)).digest('hex').slice(0, 12)}`;
}

/**
 * A reason with Pane's work folders taken out, longest first: a file in the plugin reads relative to
 * the plugin ("agents/ghost.md"), and a folder named on its own disappears.
 */
function withoutFolders(reason: string, folders: readonly string[]): string {
  let text = reason;
  for (const folder of [...new Set(folders)].sort((a, b) => b.length - a.length)) {
    text = text.split(`${folder}${path.sep}`).join('').split(`${folder}/`).join('').split(folder).join('');
  }
  // A file in the plugin reads the same on Windows ("agents\ghost.md" → "agents/ghost.md"), so failedFile finds it too.
  text = text.replace(/\b(?:profiles|agents|skills|instructions|references)(?:\\[^\s\\:'"`,;)]+)+/g, file => file.replace(/\\/g, '/'));
  return text.replace(/\s{2,}/g, ' ').trim();
}

/** The plugin file a failed check names, if its reason names one, relative to the plugin. */
export function failedFile(reason: string): string | undefined {
  return /((?:profiles|agents|skills|instructions|references)\/[^\s:'"`,;)]+|plugin\.yaml)/.exec(reason)?.[1];
}

const stderrSchema = boundary.object({ stderr: boundary.string });

async function exists(file: string): Promise<boolean> {
  return fs.stat(file).then(() => true, () => false);
}

export class PluginUpdates {
  private readonly configRoot: string;
  private queue: Promise<unknown> = Promise.resolve();
  private checking: Promise<PluginUpdatesState> | null = null;
  private running: PluginUpdateProgress | undefined;

  constructor(private readonly options: PluginUpdatesOptions) {
    this.configRoot = options.configRoot;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private log(message: string): void {
    (this.options.log ?? ((text: string) => console.warn(text)))(message);
  }

  private run(): AgentFarmRunner {
    return this.options.run ?? runAgentFarm;
  }

  private bundle(): BundledAgentFarm {
    const bundle = this.options.bundle === undefined ? bundledAgentFarm() : this.options.bundle;
    if (!bundle) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm, so it can\'t check or install profile updates.', 'Reinstall Pane from runpane.com.');
    return bundle;
  }

  private file(): string {
    return path.join(this.configRoot, STATE_FILE);
  }

  private async readStored(): Promise<StoredState> {
    const text = await fs.readFile(this.file(), 'utf8').catch(() => undefined);
    let parsed: unknown;
    try { parsed = text === undefined ? undefined : JSON.parse(text); }
    catch { parsed = undefined; }
    return decodeOptionalBoundary(parsed, storedSchema) ?? { version: 1, heads: {}, failed: {}, versions: {}, upstream: {}, skipped: {} };
  }

  private async writeStored(state: StoredState): Promise<void> {
    await fs.mkdir(this.configRoot, { recursive: true });
    const temporary = `${this.file()}.${randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`);
    await fs.rename(temporary, this.file());
  }

  private async readReceipt(plugin: string): Promise<Receipt | undefined> {
    try { return decodeOptionalBoundary(JSON.parse(await fs.readFile(path.join(this.configRoot, '.plugins', `${plugin}.json`), 'utf8')), receiptSchema); }
    catch { return undefined; }
  }

  /** Installed plugins (by their receipts), Pane's own plain profiles left out. */
  private async installed(): Promise<string[]> {
    const names = await fs.readdir(path.join(this.configRoot, '.plugins')).catch(() => []);
    return names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).filter(name => name !== PANE_PROFILE_PLUGIN).sort();
  }

  /** Who manages a plugin: its sync record, else for an unrecorded Pane plugin, its plugin. Undefined: not classified yet. */
  private management(plugin: string, records: Record<string, ProfileSyncRecord>): PluginManagement | undefined {
    const record = records[plugin];
    if (record && record.state !== 'deleted' && record.managedBy !== undefined) return managementOf(record);
    if (BUNDLED.includes(plugin) && (!record || record.state === 'pane')) return { managedBy: 'plugin' };
    return undefined;
  }

  /** The commit (or bundle key) installed now. */
  private installedKey(plugin: string, receipt: Receipt | undefined, management: PluginManagement | undefined): string | undefined {
    if (BUNDLED.includes(plugin)) return receipt?.checksums ? bundleKey(receipt.checksums) : undefined;
    const source = management?.source;
    return receipt?.source?.commit || (source && 'commit' in source ? source.commit : undefined);
  }

  private async profilesOf(plugin: string, management: PluginManagement | undefined): Promise<string[]> {
    if (management?.profiles) return management.profiles;
    const files = await pluginFiles(path.join(this.configRoot, 'plugins', plugin)).catch(() => []);
    return files.map(file => /^profiles\/([a-z][a-z0-9_-]*)\.yaml$/.exec(file)?.[1]).filter((name): name is string => !!name);
  }

  private skippedOf(plugin: string, records: Record<string, ProfileSyncRecord>, stored: StoredState): string[] {
    const record = records[plugin];
    return [...(record?.skipped ?? []), ...(stored.skipped[plugin] ?? [])];
  }

  private async noticeOf(): Promise<PluginReinstallNotice | undefined> {
    const text = await fs.readFile(path.join(this.configRoot, REINSTALL_NOTICE_FILE), 'utf8').catch(() => undefined);
    try { return text === undefined ? undefined : decodeOptionalBoundary(JSON.parse(text), pluginReinstallNoticeSchema); }
    catch { return undefined; }
  }

  /** Everything the Profiles screen and `runpane profiles updates` show. Reads only; never reaches a source. */
  async state(): Promise<PluginUpdatesState> {
    const stored = await this.readStored();
    const { plugins: records } = await readProfileSync(this.configRoot);
    const updates: PluginUpdate[] = [];
    const versions: PluginUpdatesState['versions'] = {};
    for (const plugin of await this.installed()) {
      const management = this.management(plugin, records);
      const receipt = await this.readReceipt(plugin);
      const current = this.installedKey(plugin, receipt, management);
      const skipped = this.skippedOf(plugin, records, stored);
      const kept = (stored.versions[plugin] ?? []).slice().sort((a, b) => b.installedAt - a.installedAt);
      const shown: PluginKeptVersion[] = [];
      for (const entry of kept) {
        if (!await exists(this.versionDir(plugin, entry.commit))) continue;
        shown.push({ ...entry, inUse: entry.commit === current, skipped: skipped.includes(entry.commit) });
      }
      if (shown.length) versions[plugin] = shown;
      const head = stored.heads[plugin];
      if (!head || management?.managedBy !== 'plugin' || head.to.commit === current) continue;
      const failed = stored.failed[plugin];
      const update: PluginUpdate = {
        plugin,
        from: { version: receipt?.version, commit: current },
        to: head.to,
        changes: head.changes,
        profiles: await this.profilesOf(plugin, management),
        bundled: head.bundled,
        skipped: skipped.includes(head.to.commit),
      };
      const from = head.bundled ? undefined : sourceText(management.source);
      if (from) update.source = management.source && 'repository' in management.source && management.source.path ? `${from} · ${management.source.path}` : from;
      if (head.files?.length) update.files = head.files;
      // A reason stored by an earlier Pane is redacted again on the way out (review 2).
      if (failed && failed.commit === head.to.commit) update.failed = { ...failed, reason: redactCredentials(failed.reason) };
      updates.push(update);
    }
    const counted = updates.filter(updateCounts);
    const state: PluginUpdatesState = {
      checking: this.checking !== null,
      updates,
      pending: counted.map(update => update.plugin),
      profiles: counted.reduce((sum, update) => sum + update.profiles.length, 0),
      versions,
      upstream: stored.upstream,
    };
    if (stored.checkedAt !== undefined) state.checkedAt = stored.checkedAt;
    if (this.running) state.running = this.running;
    if (stored.lastRun) state.lastRun = stored.lastRun;
    const notice = await this.noticeOf();
    if (notice) state.notice = notice;
    return state;
  }

  private async changed(): Promise<PluginUpdatesState> {
    const state = await this.state();
    this.options.onChanged?.(state);
    return state;
  }

  /**
   * Checks every plugin's source (P-4): once at a time, and a second call while one runs waits for
   * it. Never installs. Sources it can't reach keep what was known, and the check time moves on only
   * when at least one source answered (or there was nothing to check).
   */
  check(): Promise<PluginUpdatesState> {
    this.checking ??= (async () => {
      try {
        this.options.onChanged?.(await this.state());
        await this.checkUnlocked();
      } finally {
        this.checking = null;
      }
      return this.changed();
    })();
    return this.checking;
  }

  /**
   * Reads every source without holding anything, then merges what it learned into the state as it
   * is by then, in turn with updates and roll backs (review): a result for a plugin that an update
   * or roll back changed meanwhile is dropped, and failures, kept versions and the last run are
   * never written by a check.
   */
  private async checkUnlocked(): Promise<void> {
    const { plugins: records } = await readProfileSync(this.configRoot);
    const reader = this.options.reader ?? defaultSourceReader({ git: this.options.git });
    let reached = 0;
    let tried = 0;
    const installed = await this.installed();
    /** Per plugin: the installed key it was checked against, and its new head (null: none) or upstream count. */
    const learned = new Map<string, { current: string | undefined; head?: StoredHead | null; upstream?: { commit: string; changes: number } | null }>();
    for (const plugin of installed) {
      const management = this.management(plugin, records);
      if (!management) continue;
      const receipt = await this.readReceipt(plugin);
      const current = this.installedKey(plugin, receipt, management);
      if (management.managedBy === 'plugin' && BUNDLED.includes(plugin)) {
        // Q-2: greenfield's source is the copy in this Pane's bundle.
        const head = await this.bundleHead(plugin, receipt, current);
        if (head !== undefined) learned.set(plugin, { current, head });
        continue;
      }
      const repository = sourceRepository(management.source);
      if (!repository) continue;
      const source = management.source && 'repository' in management.source ? management.source : undefined;
      const since = management.managedBy === 'plugin' ? current : management.base?.commit;
      if (!source || !since) continue;
      tried++;
      try {
        const head = await reader({ repository, commit: since, path: source.path }, path.join(this.configRoot, 'updates', `${plugin}.git`));
        reached++;
        if (management.managedBy === 'me') {
          // A fork: information for the opened fork only, never an update.
          learned.set(plugin, { current, upstream: head.changes.length ? { commit: head.commit, changes: head.changes.length } : null });
          continue;
        }
        if (!head.changes.length) learned.set(plugin, { current, head: null });
        else {
          const next: StoredHead = { from: { version: receipt?.version, commit: current }, to: { version: head.version, commit: head.commit }, changes: head.changes, bundled: false };
          if (head.files?.length) next.files = head.files;
          learned.set(plugin, { current, head: next });
        }
      } catch (error) {
        this.log(redactCredentials(`[Profiles] Pane couldn't check ${plugin} for updates at ${repository} (${reasonOf(error)}); it keeps what it knew and checks again later.`));
      }
    }
    await this.serial(async () => {
      const stored = await this.readStored();
      const { plugins: now } = await readProfileSync(this.configRoot);
      const still = await this.installed();
      for (const plugin of Object.keys(stored.heads)) if (!still.includes(plugin)) delete stored.heads[plugin];
      for (const [plugin, result] of learned) {
        // An update or roll back since the read: what the check learned is about a version no longer here.
        if (this.installedKey(plugin, await this.readReceipt(plugin), this.management(plugin, now)) !== result.current) continue;
        if (result.head === null) delete stored.heads[plugin];
        else if (result.head) stored.heads[plugin] = result.head;
        if (result.upstream === null) delete stored.upstream[plugin];
        else if (result.upstream) stored.upstream[plugin] = result.upstream;
      }
      for (const plugin of Object.keys(stored.upstream)) {
        if (this.management(plugin, now)?.managedBy !== 'me') delete stored.upstream[plugin];
      }
      if (reached > 0 || tried === 0) stored.checkedAt = this.now();
      await this.writeStored(stored);
    });
  }

  /**
   * Greenfield's update (Q-2): the copy in this Pane's bundle when it differs from the one installed,
   * else null (none). Undefined when this build has no bundle to compare with.
   */
  private async bundleHead(plugin: string, receipt: Receipt | undefined, current: string | undefined): Promise<StoredHead | null | undefined> {
    const bundle = this.options.bundle === undefined ? bundledAgentFarm() : this.options.bundle;
    if (!bundle) return undefined;
    const folder = path.join(bundle.root, 'plugins', plugin);
    const key = bundleKey(await receiptInventory(folder));
    if (key === current) return null;
    const version = manifestVersionOf(await fs.readFile(path.join(folder, 'plugin.yaml'), 'utf8').catch(() => ''));
    return { from: { version: receipt?.version, commit: current }, to: { version, commit: key }, changes: [], bundled: true };
  }

  /**
   * P-8 with the switch later off: greenfield stays held while the copy installed isn't this Pane's
   * bundle (after an update to an older kept version or a roll back), so a start with Profiles off
   * installs the bundled one as before; it is released once they match.
   */
  private async holdIfNotBundle(plugin: string, installedKey: string, version: string): Promise<void> {
    const bundle = this.options.bundle === undefined ? bundledAgentFarm() : this.options.bundle;
    const key = bundle ? bundleKey(await receiptInventory(path.join(bundle.root, 'plugins', plugin))) : undefined;
    if (key === installedKey) await releaseHeldPlugin(this.configRoot, plugin, version);
    else await holdBundledPlugin(this.configRoot, plugin);
  }

  /**
   * P-3, D-517: an Update changes no choice other computers share, so it isn't a new save. Run under
   * sync's lock right after the install: the record takes the new files' hash, so no later refresh
   * takes it for a new save, but keeps the save it was (its time, computer and state), and `patch`
   * (the source's commit) goes on in the same write. A later save of the plugin (a title, a skipped
   * version) travels with the version other computers have, not this one (pluginVersionSync.ts).
   * False when there is nothing to keep: no record, not a plugin of files (Pane's own plugins'
   * versions never travel), or the switch is off.
   */
  private async keepSaveLocal(plugin: string, before: ProfileSyncRecord | undefined, patch: Partial<PluginManagement>): Promise<boolean> {
    if (!before || before.state !== 'saved') return false;
    try { await this.options.host.state(undefined, [plugin]); }
    catch { return false; }
    const data = await readProfileSync(this.configRoot);
    const after = data.plugins[plugin];
    if (!after || after.state !== before.state) return false;
    data.plugins[plugin] = { ...after, ...patch, savedAt: before.savedAt, machine: before.machine };
    await writeProfileSync(this.configRoot, data);
    return true;
  }

  private versionDir(plugin: string, commit: string): string {
    return path.join(this.configRoot, 'versions', plugin, commit);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async step(plugin: string, step: PluginUpdateStep, index: number, total: number): Promise<void> {
    this.running = { plugin, step, index, total };
    await this.changed();
  }

  /**
   * Installs a plugin's newer version (P-5): the person pressed Update (or asked an agent). Skipped
   * versions install too, as this is an explicit ask ("Update to 0.1.12 anyway"). Refused for a plugin
   * you manage, one with nothing newer, and a version that already failed its checks (until the
   * source moves on). With `commit`, the version the person confirmed: refused if the update is now
   * a different one. A failed check installs nothing and is returned, not thrown.
   */
  update(plugin: string, commit?: string): Promise<PluginUpdateRun> {
    return this.serial(async () => {
      try {
        const result = await this.updateOne(plugin, 1, 1, commit);
        return await this.finish('update', [result]);
      } finally {
        this.running = undefined;
        await this.changed();
      }
    });
  }

  /**
   * Update all (P-5): every counted update, one at a time; one that fails, or throws, doesn't stop
   * the rest, and the run keeps every result. Skipped versions, and versions that already failed
   * their checks, are left out until their source moves on. With `targets`, exactly the updates the
   * person confirmed on the Update sheet: one that changed since, or appeared since, isn't installed.
   */
  updateAll(targets?: readonly PluginUpdateTarget[]): Promise<PluginUpdateRun> {
    return this.serial(async () => {
      try {
        const state = await this.state();
        const counted = state.updates.filter(update => updateCounts(update) && !update.failed);
        const due: Array<{ plugin: string; commit: string }> = targets ? [...targets] : counted.map(update => ({ plugin: update.plugin, commit: update.to.commit }));
        if (!due.length) throw new PaneError('PLUGIN_UP_TO_DATE', 'There is nothing to update: every installed profile is up to date, skipped, or waiting on a fix from its source.', 'Check for updates again later.');
        const results: PluginUpdateResult[] = [];
        for (const [index, target] of due.entries()) {
          try { results.push(await this.updateOne(target.plugin, index + 1, due.length, target.commit)); }
          catch (error) {
            // Not a failed check (nothing is recorded against the version): this one stops, the rest go on.
            const known = state.updates.find(update => update.plugin === target.plugin);
            results.push({ plugin: target.plugin, ok: false, from: known?.from ?? {}, to: known?.to ?? { commit: target.commit }, profiles: known?.profiles ?? [], reason: redactCredentials(reasonOf(error)) });
            this.log(redactCredentials(`[Profiles] ${target.plugin} wasn't updated: ${reasonOf(error)}. The other updates went on.`));
          }
        }
        return await this.finish('update', results);
      } finally {
        this.running = undefined;
        await this.changed();
      }
    });
  }

  private async finish(kind: PluginUpdateRun['kind'], results: PluginUpdateResult[]): Promise<PluginUpdateRun> {
    const run: PluginUpdateRun = { kind, results, at: this.now() };
    const stored = await this.readStored();
    stored.lastRun = run;
    await this.writeStored(stored);
    return run;
  }

  private async updateOne(plugin: string, index: number, total: number, commit: string | undefined): Promise<PluginUpdateResult> {
    const state = await this.state();
    const update = state.updates.find(entry => entry.plugin === plugin);
    const { plugins: records } = await readProfileSync(this.configRoot);
    const management = this.management(plugin, records);
    if (management?.managedBy === 'me') throw new PaneError('PLUGIN_MANAGED_BY_YOU', `${plugin} is yours (under Mine), so Pane doesn't update it from its source. Nothing was changed.`, 'Pull from its source in the opened profile instead.');
    if (!update) {
      if (!(await this.installed()).includes(plugin)) throw new PaneError('PLUGIN_NOT_INSTALLED', `No plugin named ${plugin} is installed in Pane's Agent Farm. Nothing was changed.`, 'Run runpane profiles updates to see the plugins with updates.');
      throw new PaneError('PLUGIN_UP_TO_DATE', `${plugin} is up to date as of the last check. Nothing was changed.`, 'Check for updates first if its source changed since.');
    }
    if (commit !== undefined && update.to.commit !== commit) {
      throw new PaneError('PLUGIN_UPDATE_CHANGED', `${plugin}'s update is now ${versionLabel(update.to)}, not the version you confirmed, so it wasn't installed. Nothing was changed.`, 'Open the Update sheet again to see the new version.');
    }
    if (update.failed) {
      throw new PaneError('PLUGIN_UPDATE_FAILED_CHECKS', `${plugin} ${versionLabel(update.to)} didn't pass its checks (${update.failed.reason}), so Pane won't try it again until its source changes. Nothing was changed.`, 'Check for updates again after its source has a fix.');
    }
    const result: PluginUpdateResult = { plugin, ok: false, from: update.from, to: update.to, profiles: update.profiles };
    const work = path.join(this.configRoot, 'drafts', `.update-${plugin}-${randomBytes(4).toString('hex')}`);
    const target = this.versionDir(plugin, update.to.commit);
    const bundle = this.bundle();
    const checkoutFolder = path.join(work, 'source', management?.source && 'repository' in management.source ? management.source.path ?? '' : '');
    const fail = async (reason: string, recordFailure: boolean): Promise<PluginUpdateResult> => {
      // Paths read from the plugin's folder, not from Pane's work folders (QA F-5: no "/source/…").
      const cleaned = redactCredentials(withoutFolders(reason, [checkoutFolder, path.join(work, 'source'), work, target]));
      result.reason = cleaned;
      const file = failedFile(cleaned);
      if (file) result.file = file;
      if (recordFailure) {
        const stored = await this.readStored();
        const failure: PluginUpdateFailure = { commit: update.to.commit, reason: cleaned, at: this.now() };
        if (file) failure.file = file;
        stored.failed[plugin] = failure;
        await this.writeStored(stored);
      }
      this.log(`[Profiles] ${plugin} ${update.to.version ?? update.to.commit.slice(0, 7)} wasn't installed: ${cleaned}. ${plugin} stays as it was.`);
      return result;
    };
    try {
      await fs.mkdir(work, { recursive: true });
      await this.step(plugin, 'fetch', index, total);
      let folder: string;
      let source: PluginSource | undefined = management?.source;
      if (update.bundled) {
        folder = path.join(bundle.root, 'plugins', plugin);
      } else {
        if (!source || !('repository' in source)) throw new PaneError('PLUGIN_SOURCE_UNREADABLE', `${plugin} has no source repository to update from.`, 'Check for updates again.');
        try { folder = await this.fetchCommit(source.repository, update.to.commit, source.path, work); }
        catch (error) { return await fail(`Pane couldn't fetch ${update.to.commit.slice(0, 7)} from ${sourceText(source) ?? 'its source'} (${reasonOf(error)})`, false); }
        source = source.path ? { repository: source.repository, commit: update.to.commit, path: source.path } : { repository: source.repository, commit: update.to.commit };
      }
      await this.step(plugin, 'pack', index, total);
      // Greenfield's key is its files' hash: a kept copy that no longer hashes to it is dropped (review 2).
      if (update.bundled && await exists(target) && bundleKey(await receiptInventory(target)) !== update.to.commit) await fs.rm(target, { recursive: true, force: true });
      if (!await exists(target)) {
        const packing = path.join(work, 'pack');
        try {
          if (update.bundled) await copyPluginFiles(folder, packing);
          else await this.run()(bundledAgentFarmProcess(bundle, ['plugin', 'pack', folder, packing], this.configRoot));
        } catch (error) {
          return await fail(agentFarmReason({ stderr: decodeOptionalBoundary(error, stderrSchema)?.stderr ?? '', fallback: reasonOf(error) }), true);
        }
        // This Pane's bundle changed since the sheet showed it (a restart into a newer Pane before the
        // check ran): exactly the confirmed copy installs, or nothing (review 2).
        if (update.bundled && bundleKey(await receiptInventory(packing)) !== update.to.commit) {
          throw new PaneError('PLUGIN_UPDATE_CHANGED', `${plugin}'s update in this Pane is now a different copy from the ${versionLabel(update.to)} you confirmed, so it wasn't installed. Nothing was changed.`, 'Open the Update sheet again to see the version this Pane has.');
        }
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.rename(packing, target);
      }
      await this.step(plugin, 'validate', index, total);
      try { await this.run()(bundledAgentFarmProcess(bundle, ['plugin', 'validate', target], this.configRoot)); }
      catch (error) {
        await fs.rm(target, { recursive: true, force: true });
        return await fail(agentFarmReason({ stderr: decodeOptionalBoundary(error, stderrSchema)?.stderr ?? '', fallback: reasonOf(error) }), true);
      }
      await this.step(plugin, 'install', index, total);
      await this.keepInstalled(plugin, update.from);
      const installedSource = source;
      try {
        await this.options.host.exclusive(plugin, async () => {
          const before = (await readProfileSync(this.configRoot)).plugins[plugin];
          await this.options.host.keepSharedBase(plugin);
          // Exactly the pack that passed its checks, greenfield's too (review).
          await this.run()(bundledAgentFarmProcess(bundle, ['plugin', 'install', target], this.configRoot));
          const patch: Partial<PluginManagement> = installedSource && 'repository' in installedSource ? { source: installedSource } : {};
          if (!await this.keepSaveLocal(plugin, before, patch) && patch.source) await this.options.host.setManagement(plugin, patch);
          await this.options.host.settleSharedBase(plugin);
        });
      } catch (error) {
        return await fail(`Agent Farm couldn't install it (${agentFarmReason({ stderr: decodeOptionalBoundary(error, stderrSchema)?.stderr ?? '', fallback: reasonOf(error) })})`, false);
      }
      if (update.bundled) await this.holdIfNotBundle(plugin, update.to.commit, update.to.version ?? 'unknown').catch(() => undefined);
      const stored = await this.readStored();
      delete stored.heads[plugin];
      delete stored.failed[plugin];
      this.rememberVersion(stored, plugin, { version: update.to.version ?? 'unknown', commit: update.to.commit, installedAt: this.now() });
      await this.prune(stored, plugin, update.to.commit);
      await this.writeStored(stored);
      result.ok = true;
      this.options.onInstalled?.(plugin);
      return result;
    } finally {
      await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
      await fs.rmdir(path.join(this.configRoot, 'drafts')).catch(() => undefined);
    }
  }

  /** Fetches one commit of a repository into `work` and returns the plugin's folder in it, as a Git work tree `plugin pack` reads. */
  private async fetchCommit(repository: string, commit: string, subfolder: string | undefined, work: string): Promise<string> {
    const git = this.options.git ?? runGit;
    const checkout = path.join(work, 'source');
    await fs.mkdir(checkout, { recursive: true });
    await git(['init', '-q', checkout], { isolated: true });
    // `plugin pack` records the repository from origin and the commit from HEAD.
    await git(['remote', 'add', 'origin', repository], { cwd: checkout, isolated: true });
    // Your Git config stays in for the fetch (credentials, proxies); a prompt never waits.
    await git(['fetch', '-q', '--depth', '1', '--no-tags', 'origin', commit], { cwd: checkout, isolated: false, timeoutMs: 120_000 });
    await git(['-c', 'advice.detachedHead=false', 'checkout', '-q', commit], { cwd: checkout, isolated: true });
    return subfolder ? path.join(checkout, ...subfolder.split('/')) : checkout;
  }

  /** Keeps the installed version in `versions/` before an update replaces it, so Roll back has it. */
  private async keepInstalled(plugin: string, from: PluginVersionRef): Promise<void> {
    if (!from.commit) return;
    const target = this.versionDir(plugin, from.commit);
    const stored = await this.readStored();
    if (!await exists(target)) {
      const copying = `${target}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        await copyPluginFiles(path.join(this.configRoot, 'plugins', plugin), copying);
        await fs.rename(copying, target);
      } catch (error) {
        await fs.rm(copying, { recursive: true, force: true });
        this.log(`[Profiles] Pane couldn't keep ${plugin} ${from.version ?? ''} for Roll back (${reasonOf(error)}); the update goes ahead.`);
        return;
      }
    }
    if (!(stored.versions[plugin] ?? []).some(entry => entry.commit === from.commit)) {
      this.rememberVersion(stored, plugin, { version: from.version ?? 'unknown', commit: from.commit, installedAt: this.now() - 1 });
      await this.writeStored(stored);
    }
  }

  private rememberVersion(stored: StoredState, plugin: string, entry: StoredVersion): void {
    stored.versions[plugin] = [...(stored.versions[plugin] ?? []).filter(kept => kept.commit !== entry.commit), entry];
  }

  /** Keeps the newest PLUGIN_VERSIONS_KEPT versions (the one in use always), and deletes the rest. */
  private async prune(stored: StoredState, plugin: string, inUse: string): Promise<void> {
    const sorted = (stored.versions[plugin] ?? []).slice().sort((a, b) => b.installedAt - a.installedAt);
    const keep = sorted.filter(entry => entry.commit === inUse);
    for (const entry of sorted) if (keep.length < PLUGIN_VERSIONS_KEPT && entry.commit !== inUse) keep.push(entry);
    for (const entry of sorted) {
      if (!keep.includes(entry)) await fs.rm(this.versionDir(plugin, entry.commit), { recursive: true, force: true });
    }
    stored.versions[plugin] = keep;
  }

  /**
   * Roll back (P-6): installs the newest kept version older than the one in use, and marks the one
   * in use skipped, so its dot and the banner stay quiet until a newer version appears.
   */
  rollback(plugin: string): Promise<PluginUpdateRun> {
    return this.serial(async () => {
      const state = await this.state();
      const kept = state.versions[plugin] ?? [];
      const current = kept.find(entry => entry.inUse);
      // Never back to a version you already rolled back from.
      const previous = kept.filter(entry => !entry.inUse && !entry.skipped && (!current || entry.installedAt < current.installedAt))[0];
      if (!current || !previous) throw new PaneError('PLUGIN_NO_PREVIOUS_VERSION', `Pane has no earlier version of ${plugin} on this computer to roll back to. Nothing was changed.`, 'Roll back is there after an update; Pane keeps the last 3 versions.');
      const { plugins: records } = await readProfileSync(this.configRoot);
      const management = this.management(plugin, records);
      const profiles = await this.profilesOf(plugin, management);
      const result: PluginUpdateResult = { plugin, ok: false, from: { version: current.version, commit: current.commit }, to: { version: previous.version, commit: previous.commit }, profiles };
      const bundle = this.bundle();
      const source = management?.source;
      const skipped = [...new Set([...this.skippedOf(plugin, records, await this.readStored()), current.commit])];
      try {
        await this.options.host.exclusive(plugin, async () => {
          await this.options.host.keepSharedBase(plugin);
          await this.run()(bundledAgentFarmProcess(bundle, ['plugin', 'install', this.versionDir(plugin, previous.commit)], this.configRoot));
          const patch: Partial<PluginManagement> = { skipped };
          if (source && 'repository' in source) patch.source = source.path ? { repository: source.repository, commit: previous.commit, path: source.path } : { repository: source.repository, commit: previous.commit };
          // The skipped version is a shared choice, so the roll back is a new save once the lock goes
          // (review 2); its files stay here (pluginVersionSync.ts).
          if (!await this.options.host.setManagement(plugin, patch)) {
            const stored = await this.readStored();
            stored.skipped[plugin] = skipped;
            await this.writeStored(stored);
          }
          await this.options.host.settleSharedBase(plugin);
        });
      } catch (error) {
        result.reason = redactCredentials(`Agent Farm couldn't install ${previous.version} (${agentFarmReason({ stderr: decodeOptionalBoundary(error, stderrSchema)?.stderr ?? '', fallback: reasonOf(error) })})`);
        return this.finish('rollback', [result]);
      }
      const stored = await this.readStored();
      this.rememberVersion(stored, plugin, { version: previous.version, commit: previous.commit, installedAt: this.now() });
      // The version rolled back from stays known, skipped, so "Update to it anyway" works without a
      // check; for greenfield, a different copy in this Pane's bundle stays the update (review).
      const bundled = BUNDLED.includes(plugin);
      const bundleCandidate = bundled ? await this.bundleHead(plugin, { version: previous.version }, previous.commit) : undefined;
      if (bundleCandidate && bundleCandidate.to.commit !== current.commit) stored.heads[plugin] = bundleCandidate;
      else stored.heads[plugin] = { from: result.to, to: { version: current.version, commit: current.commit }, changes: stored.heads[plugin]?.changes ?? [], bundled };
      await this.writeStored(stored);
      if (bundled) await this.holdIfNotBundle(plugin, previous.commit, previous.version).catch(() => undefined);
      result.ok = true;
      this.options.onInstalled?.(plugin);
      const run = await this.finish('rollback', [result]);
      await this.changed();
      return run;
    });
  }

  /** Hides the greenfield reinstall notice for good. */
  async dismissNotice(): Promise<void> {
    await fs.rm(path.join(this.configRoot, REINSTALL_NOTICE_FILE), { force: true });
    await this.changed();
  }

  /** Clears the last run's result line. */
  async dismissResult(): Promise<void> {
    await this.serial(async () => {
      const stored = await this.readStored();
      delete stored.lastRun;
      await this.writeStored(stored);
    });
    await this.changed();
  }
}

/** Copies the files Agent Farm reads (its sections and plugin.yaml) from one plugin folder into a new one. */
async function copyPluginFiles(from: string, to: string): Promise<void> {
  const files = (await pluginFiles(from)).filter(file => file === 'plugin.yaml' || SECTIONS.includes(file.split('/')[0]));
  for (const file of files) {
    const target = path.join(to, ...file.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join(from, ...file.split('/')), target);
  }
}

/**
 * Runs `check` now and then every PLUGIN_UPDATE_CHECK_INTERVAL_MS (P-4: at start and every 6 hours)
 * until the returned stop is called. A check that fails is logged; the next one still runs.
 */
export function scheduleUpdateChecks(check: () => Promise<void>, intervalMs: number = PLUGIN_UPDATE_CHECK_INTERVAL_MS): () => void {
  const runCheck = () => { void check().catch(error => console.warn(`[Profiles] The update check failed (${reasonOf(error)}); Pane checks again in 6 hours.`)); };
  runCheck();
  const timer = setInterval(runCheck, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
