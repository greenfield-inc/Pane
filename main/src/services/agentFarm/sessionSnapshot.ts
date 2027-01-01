import { createHash } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import type { OrchestrationSessionRecord } from '../../../../shared/types/orchestrationSession';

/**
 * A Session's Agent Farm snapshot (T-110): a frozen copy of every plugin Pane's Agent Farm had
 * installed, which the Session's agents read until Reload profile takes a new one. Agent Farm
 * writes it under `<Session folder>/.agent-farm/snapshots/<digest>/` (CONFIGURATION.md, "Session
 * snapshots"), where a Session move carries it. Pane keeps its path relative to the Session folder.
 */
export interface SessionSnapshot {
  /** Relative to the Session folder, with `/`: `.agent-farm/snapshots/<digest>`. */
  path: string;
  digest: string;
  /** The plugins it holds, by name, with their versions. */
  plugins: Record<string, string>;
}

/** Agent Farm's variable for the snapshot a launch resolves from, inherited by everything it starts. */
const AGENT_FARM_SNAPSHOT_ENV = 'AGENT_FARM_SNAPSHOT';

/** Where Agent Farm keeps a launch directory's snapshots. */
const SNAPSHOTS_FOLDER = '.agent-farm/snapshots';

const createdOutput = boundary.object({ path: boundary.nonEmptyString, digest: boundary.nonEmptyString, plugins: boundary.record(boundary.string) });

/**
 * Reads `agent-farm snapshot create --directory <Session folder> --json`. Throws a PaneError when
 * it is not that output, or names a folder outside the Session's snapshots.
 */
export function parseSnapshotCreated(stdout: string, sessionFolder: string): SessionSnapshot {
  let created;
  try { created = decodeBoundary(JSON.parse(stdout), createdOutput); }
  catch (error) { throw new PaneError('AGENT_FARM_SNAPSHOT_FAILED', `Agent Farm's snapshot create printed something Pane can't read: ${reasonOf(error)}.`, 'Restart Pane, which reinstalls its bundled Agent Farm, then try again.'); }
  const relative = path.relative(sessionFolder, path.resolve(sessionFolder, created.path)).split(path.sep).join('/');
  if (!relative.startsWith(`${SNAPSHOTS_FOLDER}/`) || relative.split('/').length !== 3) {
    throw new PaneError('AGENT_FARM_SNAPSHOT_FAILED', `Agent Farm saved the Session's snapshot at ${created.path}, outside its folder's ${SNAPSHOTS_FOLDER}.`, 'Update Pane, then try again.');
  }
  return { path: relative, digest: created.digest, plugins: created.plugins };
}

/** A snapshot's folder, from its path relative to the Session folder. */
export function snapshotLocation(sessionFolder: string, relative: string): string {
  return path.join(sessionFolder, ...relative.split('/'));
}

/**
 * Whether Agent Farm refused a launch because its snapshot can't be read (missing, failed its
 * checksum, or written by a newer Agent Farm). Agent Farm then never falls back to the installed
 * plugins, and Reload profile is the way on.
 */
export function snapshotRefused(output: string | undefined): boolean {
  return !!output && /Snapshot .+ will not fall back to the installed plugins/is.test(output);
}

/** When a snapshot folder was taken, as `18 Dec 12:10` in this computer's time; undefined when it doesn't say. */
export async function snapshotTakenAt(folder: string): Promise<string | undefined> {
  try {
    const { created_at } = decodeBoundary(JSON.parse(await fs.readFile(path.join(folder, 'snapshot.json'), 'utf8')), boundary.object({ created_at: boundary.string }));
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(created_at)).replace(',', '');
  } catch { return undefined; }
}

const checksumsSchema = boundary.record(boundary.string);

/** Files a file browser drops into folders, which Agent Farm neither copies into a snapshot nor checks. */
const OS_METADATA = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Checks a snapshot folder against its own checksums.json, as Agent Farm does before it reads one:
 * every file but checksums.json, by its path relative to the folder, with its SHA-256. Returns why
 * it fails, or undefined when it matches.
 */
export async function snapshotProblem(folder: string): Promise<string | undefined> {
  let expected: Record<string, string>;
  try { expected = decodeBoundary(JSON.parse(await fs.readFile(path.join(folder, 'checksums.json'), 'utf8')), checksumsSchema); }
  catch (error) { return `its checksums.json can't be read (${reasonOf(error)})`; }
  const found = new Map<string, string>();
  // As Agent Farm 0.3.1 checks one (#1762 F-7): `/` paths, and a file browser's metadata files ignored.
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (OS_METADATA.has(entry.name)) continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(full);
      else found.set(path.relative(folder, full).split(path.sep).join('/'), createHash('sha256').update(await fs.readFile(full)).digest('hex'));
    }
  };
  try { await visit(folder); }
  catch (error) { return `it can't be read (${reasonOf(error)})`; }
  found.delete('checksums.json');
  for (const [file, sha256] of Object.entries(expected)) {
    const actual = found.get(file);
    if (actual === undefined) return `${file} is missing`;
    if (actual !== sha256) return `${file} changed`;
    found.delete(file);
  }
  const extra = [...found.keys()][0];
  return extra === undefined ? undefined : `${extra} was added`;
}

/** The snapshots in a Session folder that fail their checksums, each with why; empty when all match or there are none. */
export async function unreadableSnapshots(sessionFolder: string, only?: ReadonlySet<string>): Promise<Array<{ path: string; problem: string }>> {
  const root = snapshotLocation(sessionFolder, SNAPSHOTS_FOLDER);
  let entries;
  try { entries = await fs.readdir(root, { withFileTypes: true }); }
  catch { return []; }
  const failed: Array<{ path: string; problem: string }> = [];
  // Agent Farm builds in `.building-*` and renames; one left by a killed launch is not a snapshot.
  // `only`: the digests something still resolves from; an old one nothing names can't block (#1762 F-7).
  for (const entry of entries.filter(item => item.isDirectory() && !item.name.startsWith('.') && (!only || only.has(item.name)))) {
    const problem = await snapshotProblem(path.join(root, entry.name));
    if (problem) failed.push({ path: `${SNAPSHOTS_FOLDER}/${entry.name}`, problem });
  }
  return failed;
}

const receiptSchema = boundary.object({ checksums: boundary.record(boundary.string) });

/** The plugin folders whose files a snapshot takes even when the receipt doesn't list them (Agent Farm 0.3.5). */
const PLUGIN_SECTIONS = ['agents', 'profiles', 'skills', 'instructions', 'references'];
/** The largest unlisted file a snapshot takes. */
const UNLISTED_LIMIT = 5 * 1024 * 1024;

/**
 * The files a snapshot takes from an installed plugin, as sorted `/` paths: those its receipt lists,
 * and those added in place to its sections, by Agent Farm 0.3.5's rules (no dot names, `node_modules`,
 * `__pycache__`, browser metadata or files over 5 MB; a linked folder is followed once).
 * Undefined when the plugin has no readable receipt in `configRoot`.
 */
async function pluginFiles(configRoot: string, plugin: string): Promise<string[] | undefined> {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(plugin)) return undefined;
  let files: Set<string>;
  try { files = new Set(Object.keys(decodeBoundary(JSON.parse(await fs.readFile(path.join(configRoot, '.plugins', `${plugin}.json`), 'utf8')), receiptSchema).checksums)); }
  catch { return undefined; }
  const root = path.join(configRoot, 'plugins', plugin);
  for (const section of PLUGIN_SECTIONS) {
    const seen = new Set([await fs.realpath(path.join(root, section)).catch(() => '')]);
    const visit = async (relative: string): Promise<void> => {
      const entries = await fs.readdir(path.join(root, ...relative.split('/')), { withFileTypes: true }).catch(() => []);
      for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__pycache__' || OS_METADATA.has(entry.name)) continue;
        const name = `${relative}/${entry.name}`;
        if (files.has(name)) continue;
        const full = path.join(root, ...name.split('/'));
        const stat = entry.isDirectory() ? entry : await fs.stat(full).catch(() => undefined);
        if (stat?.isDirectory()) {
          if (entry.isSymbolicLink()) {
            const real = await fs.realpath(full).catch(() => '');
            if (seen.has(real)) continue;
            seen.add(real);
          }
          await visit(name);
        } else if (stat?.isFile() && 'size' in stat && stat.size <= UNLISTED_LIMIT) files.add(name);
      }
    };
    await visit(section);
  }
  return [...files].sort();
}

/**
 * The content hash of an installed plugin as a snapshot holds it (review r2): its pluginFiles, read as
 * they are now, so an edit or a file added in place counts and a cache, virtualenv or `.DS_Store` left
 * beside them doesn't. A listed file that is gone counts as a change. Undefined without a receipt.
 */
export async function receiptFilesHash(configRoot: string, plugin: string): Promise<string | undefined> {
  const files = await pluginFiles(configRoot, plugin);
  if (!files) return undefined;
  const hash = createHash('sha256');
  const folder = path.join(configRoot, 'plugins', plugin);
  for (const relative of files) {
    const content = await fs.readFile(path.join(folder, ...relative.split('/'))).catch(() => undefined);
    hash.update(`${relative}\0`).update(content === undefined ? '\0missing' : `${content.length}\0`);
    if (content) hash.update(content);
  }
  return hash.digest('hex');
}

/**
 * Each plugin's receiptFilesHash in a snapshot folder, which reads as a config root, by plugin name.
 * A snapshot never changes once written, so callers may keep the result.
 */
export async function snapshotPluginHashes(folder: string): Promise<Record<string, string>> {
  let receipts: string[];
  try { receipts = (await fs.readdir(path.join(folder, '.plugins'))).filter(name => name.endsWith('.json')).map(name => name.slice(0, -'.json'.length)); }
  catch { return {}; }
  const hashes: Record<string, string> = {};
  for (const plugin of receipts.sort()) {
    const hash = await receiptFilesHash(folder, plugin);
    if (hash) hashes[plugin] = hash;
  }
  return hashes;
}

/** What of a Session record finds the snapshot a tab in its Panes gets. */
export type SnapshotHolder = Pick<OrchestrationSessionRecord, 'id' | 'internalSessionId' | 'associations' | 'agentFarmSnapshot' | 'firstAgentFarmSnapshot' | 'archived'>;

/**
 * The snapshot folder a new tab in Pane `paneId` gets (T-110, D-4): its Session's, whether the tab is
 * the Session's own (its lead, or any tab in the Session's Pane) or in a Pane the Session holds.
 * A tab opened during creation waits for the same copy as the lead.
 */
export function sessionSnapshotForTab(sessions: readonly SnapshotHolder[], tab: { paneId: string; orchestrationSessionId?: string }, folderOf: (sessionId: string) => string): { agentFarmSnapshot: string } | { pendingSnapshotSessionId: string } | undefined {
  const session = sessions.find(item => item.archived !== true && (item.id === tab.orchestrationSessionId || item.internalSessionId === tab.paneId))
    ?? sessions.find(item => item.archived !== true && item.associations.some(association => association.paneId === tab.paneId && !association.machine));
  if (session?.agentFarmSnapshot) return { agentFarmSnapshot: snapshotLocation(folderOf(session.id), session.agentFarmSnapshot) };
  if (session?.firstAgentFarmSnapshot === null) return { pendingSnapshotSessionId: session.id };
  return undefined;
}

/**
 * A tab's environment with AGENT_FARM_SNAPSHOT set to `snapshot` (T-110), so an `agent-farm run` in it
 * reads its Session's files. With Profiles off the environment is left as it is; on, an inherited
 * value never leaks into a tab outside a Session.
 */
export function withSnapshotEnv(env: Readonly<Record<string, string>>, snapshot: string | undefined, profiles: boolean) {
  if (!profiles) return { ...env };
  const { [AGENT_FARM_SNAPSHOT_ENV]: _inherited, ...rest } = env;
  return snapshot ? { ...rest, [AGENT_FARM_SNAPSHOT_ENV]: snapshot } : rest;
}

/**
 * Whether a snapshot can run `name` (`plugin/name`, or a bare name through its `default_plugin`):
 * its plugin folder has that profile, agent or agent variant set, and the snapshot passes its checksums, as Agent Farm
 * needs before it reads one. A Session move counts a profile it holds as present (T-110, D-3).
 */
export async function snapshotHoldsProfile(folder: string, name: string): Promise<boolean> {
  if (await snapshotProblem(folder)) return false;
  const [named, profile] = name.includes('/') ? name.split('/', 2) : [undefined, name];
  let plugin = named;
  if (!plugin) {
    try { plugin = decodeBoundary(JSON.parse(await fs.readFile(path.join(folder, 'settings.json'), 'utf8')), boundary.object({ default_plugin: boundary.optional(boundary.string) })).default_plugin; }
    catch { return false; }
  }
  const safe = /^[a-z0-9][a-z0-9_-]*$/i;
  if (!plugin || !safe.test(plugin) || !safe.test(profile)) return false;
  const root = path.join(folder, 'plugins', plugin);
  // A profile, an agent, or an agent's variant set (`agents/<name>.yaml`, as greenfield 0.1's planner).
  for (const file of [path.join(root, 'profiles', `${profile}.yaml`), path.join(root, 'agents', `${profile}.md`), path.join(root, 'agents', `${profile}.yaml`)]) {
    if (await fs.stat(file).then(stat => stat.isFile(), () => false)) return true;
  }
  return false;
}

/**
 * The snapshot a terminal tab exports as AGENT_FARM_SNAPSHOT: the one it was pinned when it opened,
 * except in WSL or over SSH, where this machine's path means nothing to the shell.
 */
export function terminalSnapshot(state: { agentFarmSnapshot?: string; sshHost?: string }, isWSL: boolean): string | undefined {
  return isWSL || state.sshHost ? undefined : state.agentFarmSnapshot;
}

/**
 * receiptFilesHash for the plugins installed in one config root, read again only when the receipt or
 * one of its pluginFiles came, went or changed size or mtime (review F-4): the 10 s check stats a few hundred
 * files instead of reading a few MB. An edit in place moves its file's mtime, so it still counts.
 */
export class ReceiptHashes {
  private readonly cached = new Map<string, { signature: string; hash: string | undefined }>();

  constructor(private readonly configRoot: string) {}

  async hash(plugin: string): Promise<string | undefined> {
    const files = await pluginFiles(this.configRoot, plugin);
    if (!files) { this.cached.delete(plugin); return undefined; }
    const folder = path.join(this.configRoot, 'plugins', plugin);
    const stamp = async (file: string) => fs.stat(file).then(stat => `${stat.size}:${stat.mtimeMs}`, () => 'missing');
    const parts = [await stamp(path.join(this.configRoot, '.plugins', `${plugin}.json`))];
    for (const relative of files) parts.push(`${relative}=${await stamp(path.join(folder, ...relative.split('/')))}`);
    const signature = parts.join('\n');
    const known = this.cached.get(plugin);
    if (known?.signature === signature) return known.hash;
    const hash = await receiptFilesHash(this.configRoot, plugin);
    this.cached.set(plugin, { signature, hash });
    return hash;
  }
}
