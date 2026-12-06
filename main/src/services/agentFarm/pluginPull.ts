import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import yaml from 'js-yaml';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { pluginManagementSchema, sourceLabel, type PluginManagement, type PluginSource } from '../../../../shared/types/pluginManagement';
import {
  hasConflictMarkers,
  type PluginPullConflict,
  type PluginPullFile,
  type PluginPullPreview,
  type PluginPullResolution,
  type PluginUpstream,
} from '../../../../shared/types/pluginPull';
import { boundary, decodeOptionalBoundary, type JsonObject, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { bundledAgentFarmProcess, runAgentFarm } from './bundledAgentFarm';
import { INSTALLED_REF, commitChanges, pluginRoot, present, stderrSchema, type PluginForkContext } from './pluginFork';
import { forkGitDir, runGit } from './pluginManagement';
import { pluginFiles } from './profileEditor';

/**
 * Pull from source for a plugin you manage (T-164 rev 2, P-14, sheet R9). Pane never pulls by itself:
 * `readUpstream` says how many new changes the source has, `previewPull` shows how each file would
 * merge, and only `pull` changes anything, with one merge commit in the fork's history that Undo
 * pull takes back.
 *
 * Git does a three-way merge in the fork's repository. The three sides are trees of the plugin's
 * files as Agent Farm packs them, plugin.yaml without the pack's checksums (as a fork keeps it):
 * - base: what your copy last took from the source (`refs/pane/base`, else the fork's installed
 *   commit, else the source packed at the fork's base commit);
 * - yours: the plugin's files now;
 * - the source: its default branch's newest commit packed (Q-1), or for Pane's own plugin, the
 *   plugin in Pane's bundle (Q-2).
 * The source commit is kept in the fork as a commit with the base as its parent, so the merge
 * commit names both. The source's own Git history lives in a cache beside the plugins
 * (`<config root>/updates/<plugin>.git`), never in the fork.
 */

/** The fork's commit of the source's files as your copy last took them in; its message names the source's commit or version. */
const BASE_REF = 'refs/pane/base';
/** Your copy before the last pull, and its installed commit then, for Undo pull. */
const BEFORE_PULL_REF = 'refs/pane/before-pull';
const BEFORE_PULL_INSTALLED_REF = 'refs/pane/before-pull-installed';
const BEFORE_PULL_BASE_REF = 'refs/pane/before-pull-base';
/** The trailer in a base commit's message naming what it is. */
const SOURCE_TRAILER = 'Pane-Source';
const FETCH_TIMEOUT_MS = 60_000;
/** How deep the source cache's fetch goes, to count the commits since your base. */
const FETCH_DEPTH = 200;
/** The folders of a plugin Agent Farm installs, besides plugin.yaml (its plugins.js `sections`). */
const INSTALLED_SECTIONS = ['profiles', 'agents', 'skills', 'instructions', 'references'];

export interface PluginPullContext extends PluginForkContext {
  now?: () => number;
}

/** A fork's upstream: a repository's default branch, or the plugin in Pane's bundle. */
type Upstream =
  | { kind: 'repository'; source: Extract<PluginSource, { repository: string }>; label: string }
  | { kind: 'bundle'; folder: string; label: string };

function upstreamOf(context: PluginPullContext, plugin: string, management: PluginManagement, bundled: boolean): Upstream {
  if (management.managedBy !== 'me') throw new PaneError('PROFILE_NOT_A_FORK', `${plugin} is managed by its source, so there's nothing to pull: Update brings in its new versions.`, 'Use Update in the opened profile.');
  if (bundled) {
    if (!context.bundle) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm, so it has no newer greenfield to pull from.', 'Reinstall Pane from runpane.com.');
    return { kind: 'bundle', folder: path.join(context.bundle.root, 'plugins', plugin), label: 'Pane' };
  }
  const source = management.source;
  if (source && 'repository' in source) return { kind: 'repository', source, label: sourceLabel(source) ?? source.repository };
  throw new PaneError('PROFILE_NO_SOURCE', `${plugin} has no source to pull from: it was made in Pane or installed from a folder, so it's yours.`, 'Keep editing it here.');
}

/** What identifies the base: the source commit, or the bundle's version. */
function baseIdentity(upstream: Upstream, management: PluginManagement): string | undefined {
  if (upstream.kind === 'bundle') return management.base?.version ? `version ${management.base.version}` : undefined;
  return management.base?.commit ?? upstream.source.commit;
}

function short(commit: string): string {
  return /^[0-9a-f]{40}$/.test(commit) ? commit.slice(0, 7) : commit;
}

/** Git on the fork's repository: with a temporary index and work tree when given, never the person's Git config. */
function forkRepo(context: PluginPullContext, plugin: string) {
  const git = context.git ?? runGit;
  const gitDir = forkGitDir(context.configRoot, plugin);
  return (args: string[], options: { index?: string; workTree?: string } = {}) => git(
    ['--git-dir', gitDir, ...(options.workTree ? ['--work-tree', options.workTree] : []), '-c', 'commit.gpgsign=false', ...args],
    { cwd: context.configRoot, isolated: true, index: options.index },
  );
}

type ForkRepo = ReturnType<typeof forkRepo>;

/** A scratch folder under the config root's drafts, removed after `work`. */
async function scratch<T>(context: PluginPullContext, label: string, work: (folder: string) => Promise<T>): Promise<T> {
  const folder = path.join(context.configRoot, 'drafts', `.${label}-${randomBytes(4).toString('hex')}`);
  await fs.mkdir(folder, { recursive: true });
  try {
    return await work(folder);
  } finally {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
    await fs.rmdir(path.join(context.configRoot, 'drafts')).catch(() => undefined);
  }
}

/**
 * plugin.yaml as the base and the source's side keep it: without the pack's checksums (as a fork
 * keeps them), and with your copy's `source` (the commit a pack records changes with every commit
 * of the repository, and isn't a change to the plugin). Unchanged when there's nothing to change.
 */
function normalizedManifest(content: string, source: JsonValue | undefined): string {
  let data: JsonObject | undefined;
  try { data = decodeOptionalBoundary(yaml.load(content), boundary.jsonObject); }
  catch { return content; }
  if (!data) return content;
  const { checksums: _packed, ...rest } = data;
  if (source === undefined) delete rest.source;
  else rest.source = source;
  const changed = 'checksums' in data || JSON.stringify(rest.source) !== JSON.stringify(data.source);
  return changed ? yaml.dump(rest, { lineWidth: -1 }) : content;
}

/** Your copy's plugin.yaml `source`, which the base and the source's side take. */
async function forkManifestSource(repo: ForkRepo): Promise<JsonValue | undefined> {
  const manifest = await repo(['cat-file', '-p', 'HEAD:plugin.yaml']).catch(() => undefined);
  if (manifest === undefined) return undefined;
  try { return decodeOptionalBoundary(yaml.load(manifest), boundary.jsonObject)?.source; }
  catch { return undefined; }
}

/** The tree of a folder's files in the fork's repository, plugin.yaml normalized. The folder is copied first and left as it was. */
async function folderTree(context: PluginPullContext, plugin: string, folder: string): Promise<string> {
  return scratch(context, `tree-${plugin}`, async work => {
    const copy = path.join(work, 'files');
    // Electron reads Pane's bundle out of app.asar; git can't, so it reads a copy.
    await fs.cp(folder, copy, { recursive: true, verbatimSymlinks: true });
    const manifest = path.join(copy, 'plugin.yaml');
    const content = await fs.readFile(manifest, 'utf8').catch(() => undefined);
    if (content !== undefined) await fs.writeFile(manifest, normalizedManifest(content, await forkManifestSource(forkRepo(context, plugin))));
    const repo = forkRepo(context, plugin);
    const index = path.join(work, 'index');
    // Only what Agent Farm installs: plugin.yaml and its sections (a bundle's README stays out).
    const files = (await pluginFiles(copy)).filter(file => file === 'plugin.yaml' || INSTALLED_SECTIONS.includes(file.split('/')[0]));
    if (files.length) await repo(['add', '-f', '--', ...files], { index, workTree: copy });
    return (await repo(['write-tree'], { index })).trim();
  });
}

/** A tree with plugin.yaml normalized (the fork's installed commit keeps the pack's checksums). */
async function strippedTree(context: PluginPullContext, plugin: string, tree: string): Promise<string> {
  const repo = forkRepo(context, plugin);
  const manifest = await repo(['cat-file', '-p', `${tree}:plugin.yaml`]).catch(() => undefined);
  if (manifest === undefined) return tree;
  const stripped = normalizedManifest(manifest, await forkManifestSource(repo));
  if (stripped === manifest) return tree;
  return scratch(context, `strip-${plugin}`, async work => {
    const index = path.join(work, 'index');
    await repo(['read-tree', tree], { index });
    await setBlob(repo, work, index, 'plugin.yaml', stripped);
    return (await repo(['write-tree'], { index })).trim();
  });
}

/** Writes `content` as a blob and puts it at `file` in `index`. */
async function setBlob(repo: ForkRepo, work: string, index: string, file: string, content: string, mode = '100644'): Promise<void> {
  const temp = path.join(work, `blob-${randomBytes(4).toString('hex')}`);
  await fs.writeFile(temp, content);
  const blob = (await repo(['hash-object', '-w', '--', temp])).trim();
  await fs.rm(temp, { force: true });
  await repo(['update-index', '--add', '--cacheinfo', `${mode},${blob},${file}`], { index });
}

/** The tree of the plugin's files now, saved or not. */
async function workTree(context: PluginPullContext, plugin: string): Promise<string> {
  return scratch(context, `work-${plugin}`, async work => {
    const repo = forkRepo(context, plugin);
    const index = path.join(work, 'index');
    await repo(['read-tree', 'HEAD'], { index });
    await repo(['add', '-A', '--', '.'], { index, workTree: pluginRoot(context.configRoot, plugin) });
    return (await repo(['write-tree'], { index })).trim();
  });
}

async function refExists(repo: ForkRepo, ref: string): Promise<boolean> {
  return repo(['rev-parse', '--verify', '-q', `${ref}^{commit}`]).then(() => true, () => false);
}

async function revParse(repo: ForkRepo, rev: string): Promise<string> {
  return (await repo(['rev-parse', '--verify', '-q', rev])).trim();
}

/** The source cache's Git: a bare repository beside the plugins, which keeps only the source's history. */
function sourceCache(context: PluginPullContext, plugin: string) {
  const git = context.git ?? runGit;
  const dir = path.join(context.configRoot, 'updates', `${plugin}.git`);
  const run = (args: string[], options: { isolated?: boolean; timeoutMs?: number } = {}) => git(['--git-dir', dir, ...args], { cwd: context.configRoot, isolated: options.isolated ?? true, timeoutMs: options.timeoutMs });
  return { dir, run };
}

const PULL_HEAD_REF = 'refs/pane/pull-head';

/**
 * Fetches the source's default branch into the cache and returns its head. Your Git config stays in
 * for the fetch only (credentials, proxies, URL rewrites); a prompt never waits.
 */
async function fetchSourceHead(context: PluginPullContext, plugin: string, source: Extract<PluginSource, { repository: string }>, base: string | undefined): Promise<string> {
  const cache = sourceCache(context, plugin);
  if (!await present(path.join(cache.dir, 'HEAD'))) {
    await fs.mkdir(path.dirname(cache.dir), { recursive: true });
    await (context.git ?? runGit)(['init', '-q', '--bare', cache.dir], { cwd: context.configRoot, isolated: true });
  }
  try {
    await cache.run(['fetch', '-q', '--no-tags', `--depth=${FETCH_DEPTH}`, source.repository, `+HEAD:${PULL_HEAD_REF}`], { isolated: false, timeoutMs: FETCH_TIMEOUT_MS });
  } catch (error) {
    throw new PaneError('PROFILE_SOURCE_UNREACHABLE', `Pane couldn't read ${sourceLabel(source) ?? source.repository}: ${reasonOf(error)}.`, 'Check your connection and that you can open the repository, then try again.');
  }
  // The base may be older than the fetched history: fetch it on its own, so the count starts there.
  if (base && !await cache.run(['cat-file', '-e', `${base}^{commit}`]).then(() => true, () => false)) {
    await cache.run(['fetch', '-q', '--no-tags', '--depth=1', source.repository, base], { isolated: false, timeoutMs: FETCH_TIMEOUT_MS }).catch(() => undefined);
  }
  return (await cache.run(['rev-parse', PULL_HEAD_REF])).trim();
}

/** How many of the source's commits since `base` touch the plugin's folder. */
async function countChanges(context: PluginPullContext, plugin: string, source: Extract<PluginSource, { repository: string }>, base: string | undefined, head: string): Promise<number> {
  if (base === head) return 0;
  const cache = sourceCache(context, plugin);
  const known = base ? await cache.run(['cat-file', '-e', `${base}^{commit}`]).then(() => true, () => false) : false;
  const range = known && base ? [`${base}..${head}`] : [head];
  const out = await cache.run(['rev-list', '--count', ...range, ...(source.path ? ['--', source.path] : [])]);
  return Number.parseInt(out.trim(), 10) || 0;
}

/**
 * The plugin as Agent Farm packs it from the source at `commit`, as a tree in the fork. The commit
 * is checked out from the cache (its objects borrowed, nothing copied) and packed: a source that
 * doesn't pass Agent Farm's checks there can't be pulled.
 */
async function packedSourceTree(context: PluginPullContext, plugin: string, source: Extract<PluginSource, { repository: string }>, commit: string): Promise<string> {
  const git = context.git ?? runGit;
  const bundle = context.bundle;
  if (!bundle) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm, so it can\'t read a plugin\'s source.', 'Reinstall Pane from runpane.com.');
  const cache = sourceCache(context, plugin);
  return scratch(context, `pack-${plugin}`, async work => {
    const checkout = path.join(work, 'checkout');
    const packed = path.join(work, 'pack');
    await git(['init', '-q', checkout], { isolated: true });
    // The checkout borrows the cache's objects, so a commit the cache fetched by itself checks out too.
    await fs.writeFile(path.join(checkout, '.git', 'objects', 'info', 'alternates'), `${path.resolve(cache.dir, 'objects')}\n`);
    await git(['-C', checkout, 'update-ref', 'HEAD', commit], { isolated: true });
    await git(['-C', checkout, 'read-tree', '-u', '--reset', 'HEAD'], { isolated: true });
    // Agent Farm's pack records the repository from origin, as when it was installed.
    await git(['-C', checkout, 'remote', 'add', 'origin', source.repository], { isolated: true });
    const folder = source.path ? path.join(checkout, ...source.path.split('/')) : checkout;
    try {
      await (context.run ?? runAgentFarm)(bundledAgentFarmProcess(bundle, ['plugin', 'pack', folder, packed], context.configRoot));
    } catch (error) {
      if (error instanceof PaneError) throw error;
      const reason = decodeOptionalBoundary(error, stderrSchema)?.stderr.trim().split('\n').at(-1) || reasonOf(error);
      throw new PaneError('PROFILE_SOURCE_INVALID', `${sourceLabel(source) ?? source.repository} at ${short(commit)} doesn't pass Agent Farm's checks (${reason}), so it can't be pulled. Your copy is as it was.`, 'Wait for its next commit, then Review changes again.');
    }
    return folderTree(context, plugin, packed);
  });
}

/** The version a plugin.yaml in a tree names. */
async function treeVersion(repo: ForkRepo, tree: string): Promise<string | undefined> {
  const manifest = await repo(['cat-file', '-p', `${tree}:plugin.yaml`]).catch(() => undefined);
  if (manifest === undefined) return undefined;
  try { return decodeOptionalBoundary(yaml.load(manifest), boundary.object({ version: boundary.string }))?.version; }
  catch { return undefined; }
}

const receiptSourceSchema = boundary.object({
  version: boundary.string,
  source: boundary.optional(boundary.object({ commit: boundary.optional(boundary.string) })),
});

/**
 * The base tree, or undefined when Pane can't find what your copy came from: its base commit (from
 * a pull before), else its installed commit when that is the base, else the source packed at the
 * base commit, else Pane's bundle when it still is the base version.
 */
async function baseTree(context: PluginPullContext, plugin: string, upstream: Upstream, management: PluginManagement): Promise<string | undefined> {
  const repo = forkRepo(context, plugin);
  const identity = baseIdentity(upstream, management);
  if (!identity) return undefined;
  if (await refExists(repo, BASE_REF)) {
    const message = await repo(['log', '-1', '--format=%B', BASE_REF]);
    if (message.split('\n').some(line => line.trim() === `${SOURCE_TRAILER}: ${identity}`)) return revParse(repo, `${BASE_REF}^{tree}`);
  }
  if (await refExists(repo, INSTALLED_REF)) {
    const receipt = await fs.readFile(path.join(context.configRoot, '.plugins', `${plugin}.json`), 'utf8')
      .then(text => decodeOptionalBoundary(JSON.parse(text), receiptSourceSchema), () => undefined);
    const installed = upstream.kind === 'bundle' ? receipt && `version ${receipt.version}` : receipt?.source?.commit;
    if (installed === identity) return strippedTree(context, plugin, await revParse(repo, `${INSTALLED_REF}^{tree}`));
  }
  if (upstream.kind === 'repository') {
    const commit = management.base?.commit ?? upstream.source.commit;
    try {
      await fetchSourceHead(context, plugin, upstream.source, commit);
      return await packedSourceTree(context, plugin, upstream.source, commit);
    } catch (error) {
      (context.log ?? console.warn)(`[Profiles] Pane couldn't read ${plugin}'s base ${short(commit)} (${reasonOf(error)}).`);
      return undefined;
    }
  }
  const bundleTree = await folderTree(context, plugin, upstream.folder);
  return identity === `version ${await treeVersion(repo, bundleTree) ?? ''}` ? bundleTree : undefined;
}

/** The source's side: what Pull would merge, as a tree, with what it is called. */
interface SourceSide {
  tree: string;
  /** The head commit, or the bundle's version: what Pull checks hasn't moved, and the base trailer names. */
  target: string;
  identity: string;
  to: string;
  version?: string;
  changes: number;
}

async function sourceSide(context: PluginPullContext, plugin: string, upstream: Upstream, management: PluginManagement, base: string | undefined): Promise<SourceSide> {
  const repo = forkRepo(context, plugin);
  if (upstream.kind === 'bundle') {
    const bundled = await folderTree(context, plugin, upstream.folder);
    const version = await treeVersion(repo, bundled) ?? '';
    // The bundle still ships the version your copy started from: nothing new (a newer Pane brings one).
    const tree = base && version === management.base?.version ? base : bundled;
    const changes = base ? (await repo(['diff-tree', '-r', '--name-only', base, tree])).split('\n').filter(Boolean).length : 0;
    return { tree, target: version, identity: `version ${version}`, to: version, version, changes };
  }
  const baseCommit = management.base?.commit ?? upstream.source.commit;
  const head = await fetchSourceHead(context, plugin, upstream.source, baseCommit);
  const changes = await countChanges(context, plugin, upstream.source, baseCommit, head);
  // No commit touched the plugin: the source's files are the base's.
  const tree = changes === 0 && base ? base : await packedSourceTree(context, plugin, upstream.source, head);
  return { tree, target: head, identity: head, to: short(head), version: await treeVersion(repo, tree), changes };
}

/** The undo record of the last pull, beside the fork. */
interface PullRecord {
  merge: string;
  previous: string;
  management: PluginManagement;
  changes: number;
  at: number;
}

const pullRecordSchema = boundary.object({
  merge: boundary.string,
  previous: boundary.string,
  management: boundary.jsonObject,
  changes: boundary.number,
  at: boundary.number,
});

function pullRecordFile(configRoot: string, plugin: string): string {
  return path.join(configRoot, 'forks', `${plugin}.pull.json`);
}

async function readPullRecord(context: PluginPullContext, plugin: string): Promise<PullRecord | undefined> {
  try {
    const record = decodeOptionalBoundary(JSON.parse(await fs.readFile(pullRecordFile(context.configRoot, plugin), 'utf8')), pullRecordSchema);
    if (!record) return undefined;
    const management = decodeOptionalBoundary(record.management, pluginManagementSchema);
    return management ? { ...record, management } : undefined;
  } catch {
    return undefined;
  }
}

/** The last pull, while Undo pull can put everything back: nothing saved or synced since. */
async function undoablePull(context: PluginPullContext, plugin: string): Promise<PullRecord | undefined> {
  const record = await readPullRecord(context, plugin);
  if (!record) return undefined;
  const repo = forkRepo(context, plugin);
  const head = await revParse(repo, 'HEAD').catch(() => '');
  if (head !== record.merge) return undefined;
  return await workTree(context, plugin) === await revParse(repo, 'HEAD^{tree}') ? record : undefined;
}

async function requireFork(context: PluginPullContext, plugin: string): Promise<void> {
  if (!await present(forkGitDir(context.configRoot, plugin))) {
    throw new PaneError('PROFILE_NO_HISTORY', `${plugin} has no fork history yet, so Pane can't merge into it.`, 'Restart Pane: the management pass makes it, then try again.');
  }
}

/**
 * What the opened fork's card says (simplified design state 7): how many new changes its source
 * has, whether your copy matches the source, and the last pull while it can be undone. Reads the
 * source (the network, for a repository); changes nothing in your copy.
 */
export async function readUpstream(context: PluginPullContext, plugin: string, management: PluginManagement, bundled: boolean): Promise<PluginUpstream> {
  const upstream = upstreamOf(context, plugin, management, bundled);
  await requireFork(context, plugin);
  const base = await baseTree(context, plugin, upstream, management);
  const side = await sourceSide(context, plugin, upstream, management, base);
  // Your copy matches the source when nothing of yours is left and nothing of the source's is missing.
  const matches = side.tree === await workTree(context, plugin);
  const last = await undoablePull(context, plugin);
  const from = upstream.kind === 'bundle' ? management.base?.version ?? '' : short(management.base?.commit ?? upstream.source.commit);
  const result: PluginUpstream = {
    plugin,
    kind: upstream.kind,
    source: upstream.label,
    from,
    to: side.to,
    changes: base ? side.changes : 0,
    matches,
    checkedAt: (context.now ?? Date.now)(),
  };
  if (upstream.kind === 'repository') result.head = side.target;
  if (last) result.lastPull = { changes: last.changes, at: last.at };
  return result;
}

/** One entry of `git merge-tree -z`'s conflicted file info. */
interface ConflictEntry { mode: string; blob: string; stage: number; path: string }

/** `git merge-tree --write-tree` with an explicit base: the result tree and its conflicted files. */
async function mergeTrees(repo: ForkRepo, base: string, ours: string, theirs: string): Promise<{ tree: string; conflicts: Map<string, ConflictEntry[]>; messages: string }> {
  let out: string;
  try {
    out = await repo(['merge-tree', '--write-tree', '-z', '--messages', `--merge-base=${base}`, ours, theirs]);
  } catch (error) {
    // Exit status 1 means conflicts, with the same output.
    const failed = decodeOptionalBoundary(error, boundary.object({ code: boundary.number, stdout: boundary.string }));
    if (failed?.code !== 1) throw error;
    out = failed.stdout;
  }
  const parts = out.split('\0');
  const tree = parts[0]?.trim() ?? '';
  const conflicts = new Map<string, ConflictEntry[]>();
  let index = 1;
  for (; index < parts.length && parts[index] !== ''; index++) {
    const match = /^(\d+) ([0-9a-f]+) (\d)\t(.*)$/s.exec(parts[index]);
    if (!match) continue;
    const entry = { mode: match[1], blob: match[2], stage: Number(match[3]), path: match[4] };
    conflicts.set(entry.path, [...conflicts.get(entry.path) ?? [], entry]);
  }
  return { tree, conflicts, messages: parts.slice(index + 1).join('\n') };
}

/** A blob's text, or null when the path isn't in the tree. */
async function blobText(repo: ForkRepo, tree: string, file: string): Promise<string | null> {
  return repo(['cat-file', '-p', `${tree}:${file}`]).catch(() => null);
}

async function blobAt(repo: ForkRepo, tree: string, file: string): Promise<{ mode: string; blob: string } | undefined> {
  const line = (await repo(['ls-tree', tree, '--', file]).catch(() => '')).split('\n')[0];
  const match = /^(\d+) blob ([0-9a-f]+)\t/.exec(line ?? '');
  return match ? { mode: match[1], blob: match[2] } : undefined;
}

function binaryText(text: string | null): boolean {
  return text !== null && text.includes('\0');
}

/** Both sides' lines kept, as `git merge-file --union` makes them (Keep both). */
async function unionOf(context: PluginPullContext, plugin: string, mine: string | null, base: string | null, theirs: string | null): Promise<string> {
  if (mine === null) return theirs ?? '';
  if (theirs === null) return mine;
  return scratch(context, `union-${plugin}`, async work => {
    const files = { mine: path.join(work, 'mine'), base: path.join(work, 'base'), theirs: path.join(work, 'theirs') };
    await fs.writeFile(files.mine, mine);
    await fs.writeFile(files.base, base ?? '');
    await fs.writeFile(files.theirs, theirs);
    await (context.git ?? runGit)(['merge-file', '--union', files.mine, files.base, files.theirs], { cwd: work, isolated: true }).catch(() => undefined);
    return fs.readFile(files.mine, 'utf8');
  });
}

/** Everything a pull needs, worked out the same way for Review changes and for Pull. */
interface Prepared {
  upstream: Upstream;
  side: SourceSide;
  baseCommit: string;
  sourceCommit: string;
  ours: string;
  oursTree: string;
  merged: Awaited<ReturnType<typeof mergeTrees>>;
  baseTreeId: string;
}

async function prepare(context: PluginPullContext, plugin: string, management: PluginManagement, bundled: boolean, ours: string): Promise<Prepared> {
  const upstream = upstreamOf(context, plugin, management, bundled);
  await requireFork(context, plugin);
  const repo = forkRepo(context, plugin);
  const base = await baseTree(context, plugin, upstream, management);
  if (!base) {
    throw new PaneError('PROFILE_BASE_UNKNOWN', `Pane can't find the version of ${plugin} your copy started from, so it can't tell your changes from the source's. Nothing changed.`, 'Copy what you need from the source by hand, or Go back to the original and fork again.');
  }
  const side = await sourceSide(context, plugin, upstream, management, base);
  const identity = baseIdentity(upstream, management) ?? '';
  const baseCommit = (await repo(['commit-tree', base, '-m', `${upstream.label} as your copy last took it\n\n${SOURCE_TRAILER}: ${identity}`])).trim();
  const sourceCommit = (await repo(['commit-tree', side.tree, '-p', baseCommit, '-m', `${upstream.label} at ${side.to}\n\n${SOURCE_TRAILER}: ${side.identity}`])).trim();
  const oursTree = await revParse(repo, `${ours}^{tree}`);
  const merged = await mergeTrees(repo, baseCommit, ours, sourceCommit);
  return { upstream, side, baseCommit, sourceCommit, ours, oursTree, merged, baseTreeId: base };
}

/** Review changes (R9): every file the source changed since your base, how it merges, and each conflict's sides. Changes nothing. */
export async function previewPull(context: PluginPullContext, plugin: string, management: PluginManagement, bundled: boolean): Promise<PluginPullPreview> {
  const repo = forkRepo(context, plugin);
  await requireFork(context, plugin);
  // Your files now, saved or not, as a commit nothing points at.
  const ours = (await repo(['commit-tree', await workTree(context, plugin), '-p', 'HEAD', '-m', 'Your copy now'])).trim();
  const prepared = await prepare(context, plugin, management, bundled, ours);
  const { side, baseTreeId: base, merged } = prepared;
  const yours = new Set((await repo(['diff-tree', '-r', '--name-only', '-z', base, prepared.oursTree])).split('\0').filter(Boolean));
  const changed = (await repo(['diff-tree', '-r', '--name-status', '-z', '--no-renames', base, side.tree])).split('\0').filter(Boolean);
  const files: PluginPullFile[] = [];
  for (let index = 0; index + 1 < changed.length; index += 2) {
    const letter = changed[index];
    const file = changed[index + 1];
    let diff = await repo(['diff', '--no-color', '--no-ext-diff', '--no-renames', base, side.tree, '--', file]);
    if (/^Binary files /m.test(diff)) diff = '';
    const conflicted = merged.conflicts.has(file);
    const status: PluginPullFile['status'] = conflicted ? 'conflict' : letter === 'A' ? 'added' : letter === 'D' ? 'removed' : yours.has(file) ? 'merged' : 'clean';
    const entry: PluginPullFile = { path: file, status, diff };
    if (conflicted) entry.conflict = await conflictOf(context, plugin, prepared, file);
    files.push(entry);
  }
  return {
    plugin,
    kind: prepared.upstream.kind,
    source: prepared.upstream.label,
    from: prepared.upstream.kind === 'bundle' ? management.base?.version ?? '' : short(management.base?.commit ?? (prepared.upstream.source.commit)),
    to: side.to,
    target: side.target,
    changes: side.changes,
    yours: yours.size,
    files,
  };
}

async function conflictOf(context: PluginPullContext, plugin: string, prepared: Prepared, file: string): Promise<PluginPullConflict> {
  const repo = forkRepo(context, plugin);
  const mine = await blobText(repo, prepared.oursTree, file);
  const source = await blobText(repo, prepared.side.tree, file);
  const base = await blobText(repo, prepared.baseTreeId, file);
  const merged = await blobText(repo, prepared.merged.tree, file) ?? mine ?? source ?? '';
  const binary = binaryText(mine) || binaryText(source) || binaryText(base);
  return { mine, source, merged: binary ? '' : merged, both: binary ? '' : await unionOf(context, plugin, mine, base, source), binary };
}

/** What Pull did, for the editor to record. */
export interface PullOutcome {
  management: PluginManagement;
  changes: number;
}

/**
 * Pull (R9): merges the source into your copy as one merge commit, after every conflict has your
 * choice and the merged plugin passes `agent-farm plugin validate`. `target` is what Review
 * changes showed (the head commit, or the bundle's version): when the source moved since, nothing
 * changes. Your copy before the pull is kept for Undo pull.
 */
export async function pull(context: PluginPullContext, plugin: string, management: PluginManagement, bundled: boolean, target: string, resolutions: PluginPullResolution[]): Promise<PullOutcome> {
  await requireFork(context, plugin);
  const repo = forkRepo(context, plugin);
  // Saves since the last commit (an edit outside Pane) are part of your side.
  await commitChanges(context, plugin, `Your changes to ${plugin} before pulling from its source`);
  const previous = await revParse(repo, 'HEAD');
  const prepared = await prepare(context, plugin, management, bundled, previous);
  const { side, merged, upstream } = prepared;
  if (side.target !== target) {
    throw new PaneError('PROFILE_PULL_STALE', `${upstream.label} changed since you reviewed it (now ${side.to}). Nothing was pulled.`, 'Review changes again, then pull.');
  }
  const chosen = new Map(resolutions.map(resolution => [resolution.path, resolution]));
  const open = [...merged.conflicts.keys()].filter(file => {
    const resolution = chosen.get(file);
    return !resolution || (resolution.choice === 'edit' && (resolution.content === undefined || hasConflictMarkers(resolution.content)));
  });
  if (open.length) {
    throw new PaneError('PROFILE_PULL_CONFLICTS', `${open.join(', ')} ${open.length === 1 ? 'needs' : 'need'} your choice before Pane can pull: Keep mine, Take source, Keep both, or Edit result without conflict markers. Nothing was pulled.`, 'Resolve each conflict in the pull sheet, then press Pull.');
  }
  const finalTree = await scratch(context, `pull-${plugin}`, async work => {
    const index = path.join(work, 'index');
    await repo(['read-tree', merged.tree], { index });
    for (const file of merged.conflicts.keys()) {
      const resolution = chosen.get(file);
      if (!resolution) continue;
      const fromTree = resolution.choice === 'mine' ? prepared.oursTree : resolution.choice === 'source' ? side.tree : undefined;
      if (fromTree) {
        const entry = await blobAt(repo, fromTree, file);
        if (entry) await repo(['update-index', '--add', '--cacheinfo', `${entry.mode},${entry.blob},${file}`], { index });
        else await repo(['update-index', '--force-remove', '--', file], { index });
        continue;
      }
      const mode = (await blobAt(repo, prepared.oursTree, file) ?? await blobAt(repo, side.tree, file))?.mode ?? '100644';
      const content = resolution.choice === 'edit'
        ? resolution.content ?? ''
        : await unionOf(context, plugin, await blobText(repo, prepared.oursTree, file), await blobText(repo, prepared.baseTreeId, file), await blobText(repo, side.tree, file));
      await setBlob(repo, work, index, file, content, mode);
    }
    const tree = (await repo(['write-tree'], { index })).trim();
    await validateTree(context, plugin, tree, work);
    return tree;
  });
  const message = `Pull from ${upstream.label}: ${side.changes} change${side.changes === 1 ? '' : 's'} (${upstream.kind === 'bundle' ? management.base?.version ?? '?' : short(management.base?.commit ?? (upstream.kind === 'repository' ? upstream.source.commit : ''))} → ${side.to})`;
  const mergeCommit = (await repo(['commit-tree', finalTree, '-p', previous, '-p', prepared.sourceCommit, '-m', message])).trim();
  // Undo pull's record, before anything moves.
  const installed = await refExists(repo, INSTALLED_REF) ? await revParse(repo, INSTALLED_REF) : undefined;
  const oldBase = await refExists(repo, BASE_REF) ? await revParse(repo, BASE_REF) : undefined;
  await repo(['update-ref', BEFORE_PULL_REF, previous]);
  if (installed) await repo(['update-ref', BEFORE_PULL_INSTALLED_REF, installed]);
  else await repo(['update-ref', '-d', BEFORE_PULL_INSTALLED_REF]).catch(() => undefined);
  if (oldBase) await repo(['update-ref', BEFORE_PULL_BASE_REF, oldBase]);
  else await repo(['update-ref', '-d', BEFORE_PULL_BASE_REF]).catch(() => undefined);
  const record: PullRecord = { merge: mergeCommit, previous, management, changes: side.changes, at: (context.now ?? Date.now)() };
  await fs.writeFile(pullRecordFile(context.configRoot, plugin), `${JSON.stringify(record, null, 2)}\n`);
  // The files become the merge's, then the branch moves: a failure in between leaves your copy's commit as HEAD.
  const run = (args: string[]) => repo(args, { workTree: pluginRoot(context.configRoot, plugin) });
  // Fork commits stage in a private index, so the fork's own index has no stat data: refresh it, or
  // Git calls every file "not uptodate". A file that really changed still stops the merge below.
  await run(['update-index', '-q', '--refresh']).catch(() => undefined);
  await run(['read-tree', '-u', '-m', previous, mergeCommit]);
  await repo(['update-ref', '-m', message, 'HEAD', mergeCommit, previous]);
  await repo(['update-ref', BASE_REF, prepared.sourceCommit]);
  // Going back to the original now means the source's new version, not the old installed one.
  if (installed) await repo(['update-ref', '-d', INSTALLED_REF]);
  const next: PluginManagement = { ...management };
  if (upstream.kind === 'repository') {
    next.source = { ...upstream.source, commit: side.target };
    next.base = side.version !== undefined ? { version: side.version, commit: side.target } : { version: management.base?.version ?? '', commit: side.target };
  } else {
    next.base = { version: side.target };
  }
  return { management: next, changes: side.changes };
}

/** `agent-farm plugin validate` on the merged files, checked out beside the plugin; throws with what failed. */
async function validateTree(context: PluginPullContext, plugin: string, tree: string, work: string): Promise<void> {
  const bundle = context.bundle;
  if (!bundle) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm, so it can\'t check a merged plugin.', 'Reinstall Pane from runpane.com.');
  const repo = forkRepo(context, plugin);
  const staging = path.join(work, 'check', plugin);
  const index = path.join(work, 'check-index');
  await fs.mkdir(staging, { recursive: true });
  await repo(['read-tree', tree], { index });
  await repo(['checkout-index', '-a', '-f', `--prefix=${staging}${path.sep}`], { index, workTree: staging });
  try {
    await (context.run ?? runAgentFarm)(bundledAgentFarmProcess(bundle, ['plugin', 'validate', staging], context.configRoot));
  } catch (error) {
    if (error instanceof PaneError) throw error;
    const reason = (decodeOptionalBoundary(error, stderrSchema)?.stderr.trim().split('\n').at(-1) || reasonOf(error)).split(staging).join(plugin);
    throw new PaneError('PROFILE_PULL_INVALID', `The merged ${plugin} doesn't pass Agent Farm's checks (${reason}), so nothing was pulled. Your copy is as it was.`, 'Resolve the conflicts differently, or wait for the source to fix it, then Review changes again.');
  }
}

/**
 * Undo pull: your copy, its installed commit and base go back to exactly what they were before the
 * last pull, while nothing was saved since. Returns the management state to record again.
 */
export async function undoPull(context: PluginPullContext, plugin: string): Promise<PluginManagement> {
  await requireFork(context, plugin);
  const record = await undoablePull(context, plugin);
  if (!record) {
    throw new PaneError('PROFILE_UNDO_PULL_GONE', `There's no pull of ${plugin} to undo: it changed after the pull, or Undo already ran. Nothing changed.`, 'Edit the files by hand, or Pull from source again.');
  }
  const repo = forkRepo(context, plugin);
  const run = (args: string[]) => repo(args, { workTree: pluginRoot(context.configRoot, plugin) });
  await run(['update-index', '-q', '--refresh']).catch(() => undefined);
  await run(['read-tree', '-u', '-m', record.merge, record.previous]);
  await repo(['update-ref', '-m', 'Undo pull', 'HEAD', record.previous, record.merge]);
  const installed = await refExists(repo, BEFORE_PULL_INSTALLED_REF) ? await revParse(repo, BEFORE_PULL_INSTALLED_REF) : undefined;
  if (installed) await repo(['update-ref', INSTALLED_REF, installed]);
  const oldBase = await refExists(repo, BEFORE_PULL_BASE_REF) ? await revParse(repo, BEFORE_PULL_BASE_REF) : undefined;
  if (oldBase) await repo(['update-ref', BASE_REF, oldBase]);
  else await repo(['update-ref', '-d', BASE_REF]).catch(() => undefined);
  for (const ref of [BEFORE_PULL_REF, BEFORE_PULL_INSTALLED_REF, BEFORE_PULL_BASE_REF]) await repo(['update-ref', '-d', ref]).catch(() => undefined);
  await fs.rm(pullRecordFile(context.configRoot, plugin), { force: true });
  return record.management;
}

/** The base tree and your copy's tree, for Propose changes: what you changed since your base. */
export async function yourChanges(context: PluginPullContext, plugin: string, management: PluginManagement, bundled: boolean): Promise<{ base: string; yours: string }> {
  const upstream = upstreamOf(context, plugin, management, bundled);
  await requireFork(context, plugin);
  const base = await baseTree(context, plugin, upstream, management);
  if (!base) {
    throw new PaneError('PROFILE_BASE_UNKNOWN', `Pane can't find the version of ${plugin} your copy started from, so it can't tell which changes are yours. Nothing was sent.`, 'Pull from source first, then propose again.');
  }
  return { base, yours: await workTree(context, plugin) };
}

/** Git on the fork's repository for callers outside this file (Propose changes' diff). */
export function forkRepository(context: PluginPullContext, plugin: string): ForkRepo {
  return forkRepo(context, plugin);
}
