import { createHash, randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { promisify } from 'util';
import zlib from 'zlib';
import yaml from 'js-yaml';
import { PaneError } from '../../../../shared/paneError';
import { PROFILE_NAME_PATTERN } from '../../../../shared/types/profileEditor';
import type { PluginSource } from '../../../../shared/types/pluginManagement';
import { versionStaysLocal } from '../../../../shared/types/pluginUpdates';
import {
  isNewerSave,
  profileSyncRecordSchema,
  sameSave,
  type ProfileSyncApplyRequest,
  type ProfileSyncApplyResult,
  type ProfileSyncExport,
  type ProfileSyncRecord,
} from '../../../../shared/types/profileSync';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema, type JsonObject } from '../../../../shared/validation/boundaryDecoder';
import { fileDigest } from '../../../../packages/runpane/src/checkedCopy';
import { MoveReceiver } from '../sessionMove/transfer';
import { agentFarmConfigRoot } from './bundledAgentFarm';
import { pluginFiles, writeAtomic } from './profileEditor';
import { ProfileSyncHost, packHash, type ProfileSyncHostOptions } from './profileSync';
import { readProfileSync, writeProfileSync } from './profileSyncFile';

/**
 * T-164 P-3, D-517: a plugin managed by its source (`versionStaysLocal`) has its version on each
 * computer, which changes only when the person confirms an Update or Roll back there. Profile sync
 * (ProfileSyncHost, unchanged) carries a save's files; this host keeps those files from carrying a
 * version, on both ends of a sync and for computers on an older Pane:
 *
 * - **Shared choices travel, versions don't.** An arriving save of such a plugin, on a computer that
 *   already has it managed by its source, takes the save's display overrides, installed profiles,
 *   skipped versions and who manages it; the plugin's files (its version) and its source's commit
 *   stay as they are here. A computer that doesn't have the plugin installs it, as before.
 * - **What leaves is the shared version.** Before the first Update or Roll back of such a plugin
 *   here, its files are kept in `sync-base/<plugin>/` (`keepSharedBase`): the version the other
 *   computers have. While that copy is there, a save of the plugin is sent with those files, not the
 *   version installed here, so a computer on an older Pane (which installs whatever arrives) keeps
 *   the version it had, and one without the plugin starts from the shared version and is offered the
 *   update. Once the plugin here is back on the shared version, or a save with files arrives, the
 *   copy goes (`settleSharedBase`).
 */

const gzip = promisify(zlib.gzip);
/** The folders of a plugin Agent Farm reads, besides plugin.yaml (Agent Farm's plugins.js). */
const SECTIONS = ['profiles', 'agents', 'skills', 'instructions', 'references'];
/** Pane's own cover pages in a plugin, which travel from the files here whatever the version. */
const PANE_FILE = /^covers\/[a-z][a-z0-9_-]*\.(html|md)$/;
/** A display override Agent Farm's `profiles set` writes, and the largest sync carries (profileSync.ts). */
const OVERRIDE_FILE = /^[a-z][a-z0-9_-]*\.(json|svg)$/;
const MAX_OVERRIDE_BYTES = 64 * 1024;

interface Pack { plugin: string; record: ProfileSyncRecord; files: Record<string, string>; overrides: Record<string, string> }

const packSchema: BoundarySchema<Pack> = boundary.object({
  plugin: boundary.nonEmptyString,
  record: profileSyncRecordSchema,
  files: boundary.record(boundary.string),
  overrides: boundary.record(boundary.string),
});
const baseSchema = boundary.object({ repository: boundary.string, commit: boundary.string, path: boundary.optional(boundary.string) });

function decoded(entries: Record<string, string>): Record<string, Buffer> {
  return Object.fromEntries(Object.entries(entries).map(([name, content]) => [name, Buffer.from(content, 'base64')]));
}

function encoded(entries: Record<string, Buffer>): Record<string, string> {
  return Object.fromEntries(Object.entries(entries).map(([name, content]) => [name, content.toString('base64')]));
}

/** plugin.yaml as a pack carries it: its data without a pack's source, with each section file's SHA-256 (profileSync.ts `packManifest`). */
function packManifest(manifest: string, files: Record<string, Buffer>): string {
  let data: JsonObject = {};
  try { data = decodeOptionalBoundary(yaml.load(manifest), boundary.jsonObject) ?? {}; }
  catch { data = {}; }
  const { checksums: _checksums, source: _source, ...rest } = data;
  const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');
  const checksums = Object.fromEntries(Object.entries(files).filter(([file]) => SECTIONS.includes(file.split('/')[0])).sort(([a], [b]) => a.localeCompare(b)).map(([file, content]) => [file, sha256(content)]));
  return yaml.dump({ ...rest, checksums }, { lineWidth: -1 });
}

function damaged(plugin: string, what: string): PaneError {
  return new PaneError('PROFILE_SYNC_DAMAGED', `${plugin} arrived ${what}, so nothing was changed.`, 'Sync profiles again.');
}

export class PluginVersionSyncHost extends ProfileSyncHost {
  private readonly root: string;
  private readonly incoming: MoveReceiver;
  private readonly applied?: (plugin: string) => void;

  constructor(options: ProfileSyncHostOptions) {
    super(options);
    this.root = agentFarmConfigRoot(options.paneDir);
    // The folder ProfileSyncHost's own receiver writes arriving packs to.
    this.incoming = new MoveReceiver(path.join(this.root, 'drafts', '.incoming'));
    this.applied = options.onApplied;
  }

  private baseFolder(plugin: string): string {
    return path.join(this.root, 'sync-base', plugin);
  }

  private baseFile(plugin: string): string {
    return path.join(this.root, 'sync-base', `${plugin}.json`);
  }

  /** The shared version kept here for `record`'s plugin, when there is one and it is of the same source. */
  private async sharedBase(plugin: string, record: ProfileSyncRecord): Promise<{ source: PluginSource; files: Record<string, Buffer> } | undefined> {
    const text = await fs.readFile(this.baseFile(plugin), 'utf8').catch(() => undefined);
    let source: { repository: string; commit: string; path?: string } | undefined;
    try { source = text === undefined ? undefined : decodeOptionalBoundary(JSON.parse(text), baseSchema); }
    catch { source = undefined; }
    const current = record.source && 'repository' in record.source ? record.source : undefined;
    if (!source || !current || current.repository !== source.repository || (current.path ?? '') !== (source.path ?? '')) return undefined;
    const folder = this.baseFolder(plugin);
    const files: Record<string, Buffer> = {};
    for (const file of await pluginFiles(folder).catch(() => [])) {
      if (file === 'plugin.yaml' || SECTIONS.includes(file.split('/')[0])) files[file] = await fs.readFile(path.join(folder, ...file.split('/')));
    }
    return files['plugin.yaml'] ? { source, files } : undefined;
  }

  /**
   * Keeps the plugin's files as the shared version before an Update or Roll back here changes them,
   * once: a second change keeps the first copy. Only for a plugin managed by its source.
   */
  async keepSharedBase(plugin: string): Promise<void> {
    const record = (await readProfileSync(this.root)).plugins[plugin];
    const source = record?.source && 'repository' in record.source ? record.source : undefined;
    if (!record || !versionStaysLocal(record) || !source || await this.sharedBase(plugin, record)) return;
    const live = path.join(this.root, 'plugins', plugin);
    const copying = `${this.baseFolder(plugin)}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      for (const file of await pluginFiles(live)) {
        if (file !== 'plugin.yaml' && !SECTIONS.includes(file.split('/')[0])) continue;
        await fs.mkdir(path.dirname(path.join(copying, ...file.split('/'))), { recursive: true });
        await fs.copyFile(path.join(live, ...file.split('/')), path.join(copying, ...file.split('/')));
      }
      await fs.rm(this.baseFolder(plugin), { recursive: true, force: true });
      await fs.rename(copying, this.baseFolder(plugin));
      await writeAtomic(this.baseFile(plugin), Buffer.from(`${JSON.stringify(source)}\n`));
    } finally {
      await fs.rm(copying, { recursive: true, force: true });
    }
  }

  /** After an Update or Roll back here: the kept copy goes once the plugin is on the shared version again. */
  async settleSharedBase(plugin: string): Promise<void> {
    const record = (await readProfileSync(this.root)).plugins[plugin];
    const base = record ? await this.sharedBase(plugin, record) : undefined;
    const commit = record?.source && 'commit' in record.source ? record.source.commit : undefined;
    if (!base || (base.source && 'commit' in base.source && base.source.commit === commit)) await this.dropSharedBase(plugin);
  }

  private async dropSharedBase(plugin: string): Promise<void> {
    await fs.rm(this.baseFile(plugin), { force: true });
    await fs.rm(this.baseFolder(plugin), { recursive: true, force: true });
  }

  /** A save of a plugin managed by its source leaves with the shared version's files, when one is kept here. */
  override async export(plugin: string): Promise<ProfileSyncExport> {
    if (!PROFILE_NAME_PATTERN.test(plugin)) return super.export(plugin);
    return this.exclusive(plugin, async () => {
      const exported = await super.export(plugin);
      if (!exported.transferId || !exported.pack || !versionStaysLocal(exported.record)) return exported;
      const base = await this.sharedBase(plugin, exported.record);
      if (!base) return exported;
      try {
        return await this.withFiles(exported.transferId, exported.record, base);
      } catch (error) {
        await this.discard(exported.transferId);
        throw error;
      }
    });
  }

  /** Rewrites an export's pack with `base`'s files (and this computer's cover pages), and its record with their hash and commit. */
  private async withFiles(transferId: string, record: ProfileSyncRecord, base: { source: PluginSource; files: Record<string, Buffer> }): Promise<ProfileSyncExport> {
    const file = this.packFile(transferId);
    const pack = decodeBoundary(JSON.parse(await fs.readFile(file, 'utf8')), packSchema);
    const files = { ...base.files };
    for (const [name, content] of Object.entries(decoded(pack.files))) if (PANE_FILE.test(name)) files[name] = content;
    files['plugin.yaml'] = Buffer.from(packManifest(base.files['plugin.yaml'].toString('utf8'), files));
    const overrides = decoded(pack.overrides);
    const shared: ProfileSyncRecord = { ...record, hash: packHash(record.state, files, overrides), source: base.source };
    await fs.writeFile(file, JSON.stringify({ plugin: pack.plugin, record: shared, files: encoded(files), overrides: pack.overrides }));
    await fs.writeFile(`${file}.gz`, await gzip(await fs.readFile(file)));
    const digest = await fileDigest(file);
    return { record: shared, transferId, pack: { path: 'pack.json', bytes: digest.bytes, sha256: digest.sha256 } };
  }

  /**
   * An arriving save of a plugin managed by its source, on a computer that has the plugin managed by
   * its source too, keeps the version here and takes the save's shared choices. Any other save is
   * ProfileSyncHost's; once one installs files here, they are the shared version. The arrived pack is
   * removed either way, a Sync now from an older Pane's included.
   */
  override async apply(request: ProfileSyncApplyRequest): Promise<ProfileSyncApplyResult> {
    const { plugin } = request;
    if (!versionStaysLocal(request.record) || plugin === 'pane' || !PROFILE_NAME_PATTERN.test(plugin)) return this.applyFiles(request);
    try {
      return await this.exclusive(plugin, () => this.applyKeepingVersion(request));
    } finally {
      if (request.transferId) await this.incoming.remove(request.transferId).catch(() => undefined);
    }
  }

  private async applyFiles(request: ProfileSyncApplyRequest): Promise<ProfileSyncApplyResult> {
    const result = await super.apply(request);
    if (result.applied) await this.dropSharedBase(request.plugin);
    return result;
  }

  private async applyKeepingVersion(request: ProfileSyncApplyRequest): Promise<ProfileSyncApplyResult> {
    const { plugin, record } = request;
    // Brought up to date first, under the lock; refused once the switch is off.
    const current = (await this.state(undefined, [plugin])).plugins[plugin];
    if (!current || !versionStaysLocal(current)) return this.applyFiles(request);
    if (sameSave(record, current) || !isNewerSave(record, current)) return { applied: false, record: current };
    await this.replaceOverridesHere(plugin, await this.arrivingOverrides(request));
    // The overrides changed the hash here: take it, under the arriving save's time and computer.
    const refreshed = (await this.state(undefined, [plugin])).plugins[plugin] ?? current;
    const next: ProfileSyncRecord = { state: refreshed.state, hash: refreshed.hash, savedAt: record.savedAt, machine: record.machine, managedBy: record.managedBy };
    if (refreshed.source) next.source = refreshed.source;
    if (refreshed.base) next.base = refreshed.base;
    if (record.profiles) next.profiles = record.profiles;
    if (record.skipped) next.skipped = record.skipped;
    const data = await readProfileSync(this.root);
    data.plugins[plugin] = next;
    await writeProfileSync(this.root, data);
    this.applied?.(plugin);
    return { applied: true, record: next };
  }

  /** The display overrides of an arrived pack, checked as ProfileSyncHost checks a pack before installing it. */
  private async arrivingOverrides({ plugin, record, transferId, pack }: ProfileSyncApplyRequest): Promise<Record<string, Buffer>> {
    if (!transferId || !pack) throw damaged(plugin, 'without its files');
    if (!await this.incoming.verify(transferId, pack)) throw damaged(plugin, 'damaged (its size or SHA-256 doesn\'t match the other computer\'s copy)');
    let arrived: Pack | undefined;
    try { arrived = decodeOptionalBoundary(JSON.parse(await fs.readFile(this.incoming.filePath(transferId, pack.path), 'utf8')), packSchema); }
    catch { arrived = undefined; }
    if (!arrived || arrived.plugin !== plugin || !sameSave(arrived.record, record)) throw damaged(plugin, 'as a pack Pane can\'t read');
    const overrides = decoded(arrived.overrides);
    if (packHash(record.state, decoded(arrived.files), overrides) !== record.hash) throw damaged(plugin, 'with files that don\'t match the other computer\'s save');
    for (const [name, bytes] of Object.entries(overrides)) {
      if (!OVERRIDE_FILE.test(name) || bytes.length > MAX_OVERRIDE_BYTES) throw damaged(plugin, `with a display override "${name}" that isn't a <profile>.json or <profile>.svg of 64 KB or less`);
      if (name.endsWith('.json')) {
        let readable = false;
        try { readable = decodeOptionalBoundary(JSON.parse(bytes.toString('utf8')), boundary.jsonObject) !== undefined; }
        catch { readable = false; }
        if (!readable) throw damaged(plugin, `with a display override "${name}" that isn't valid JSON`);
      }
    }
    return overrides;
  }

  /**
   * Makes `profile-overrides/<plugin>/` hold exactly `overrides` (profileSync.ts `replaceOverrides`):
   * a folder that is a link is refused, so nothing is written outside Pane's Agent Farm folder.
   */
  private async replaceOverridesHere(plugin: string, overrides: Record<string, Buffer>): Promise<void> {
    const parent = path.join(this.root, 'profile-overrides');
    const folder = path.join(parent, plugin);
    for (const checked of [parent, folder]) {
      const stat = await fs.lstat(checked).catch(() => undefined);
      if (stat && !stat.isDirectory()) throw new PaneError('PROFILE_PATH_INVALID', `${path.relative(this.root, checked)} is a link, which Pane doesn't follow, so it wasn't synced.`, 'Replace the link with the folder itself, then sync again.');
    }
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (OVERRIDE_FILE.test(entry.name) && !entry.isDirectory() && !overrides[entry.name]) await fs.rm(path.join(folder, entry.name), { force: true });
    }
    for (const [name, bytes] of Object.entries(overrides)) {
      const file = path.join(folder, name);
      if (await fs.readFile(file).then(here => here.equals(bytes), () => false)) continue;
      await writeAtomic(file, bytes);
      await fs.chmod(file, 0o600);
    }
    if (!Object.keys(overrides).length) await fs.rmdir(folder).catch(() => undefined);
  }
}
