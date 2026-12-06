import { createHash, randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import yaml from 'js-yaml';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { boundary, decodeOptionalBoundary, type JsonObject } from '../../../../shared/validation/boundaryDecoder';
import { bundledAgentFarmProcess, runAgentFarm, type AgentFarmRunner, type BundledAgentFarm } from './bundledAgentFarm';
import { runGit, type GitRunner } from './pluginManagement';
import { agentFarmReason, pluginFiles } from './profileEditor';
import { svgPhotoProblem } from './svgPhotoCheck';
import { MAX_SOURCE_YAML_BYTES, boundedYamlObject, parseSourceYaml } from './catalog/boundedYaml';

/**
 * Installing a plugin from a Git source (T-164 P-5, P-12): fetch → pack → validate → install, in
 * that order, each step able to stop it with nothing changed. Browse's Install (Phase 4) and Update
 * (Phase 3) share it: Update passes the commit it checked, Install the branch it listed.
 *
 * 1. fetch: a shallow fetch of one commit (or branch) into `drafts/.fetch-*`, with the person's own Git
 *    credentials and no prompt, then a checkout of just the plugin's folder;
 * 2. pack: Pane writes the plugin's sections and a plugin.yaml carrying `source: {repository, commit, path}`
 *    and checksums (as `agent-farm plugin pack` does, plus the folder, P-16), so the receipt names it;
 * 3. validate: `agent-farm plugin validate` on the pack;
 * 4. install: `agent-farm plugin install`, which is atomic and keeps the old copy on failure.
 * Nothing outside `<PANE_DIR>/agent-farm` is written, and the drafts are removed either way.
 */

/** The folders of a plugin Agent Farm reads, besides plugin.yaml. */
const SECTIONS = ['profiles', 'agents', 'skills', 'instructions', 'references'];
const FETCH_TIMEOUT_MS = 120_000;
const NAME = /^[a-z][a-z0-9_-]*$/;

export interface PluginInstallContext {
  configRoot: string;
  bundle: BundledAgentFarm;
  run?: AgentFarmRunner;
  git?: GitRunner;
}

/** A plugin in a Git repository: at `ref` (a branch or commit; the default branch when absent), in folder `path` (the root when absent). */
export interface PluginFetchSpec {
  repository: string;
  ref?: string;
  path?: string;
  /**
   * The Git tree SHA of the plugin's folder the person looked at (Browse's listing). Given, a fetch
   * whose folder differs (the branch moved on and changed the plugin) is refused, so Install never
   * installs instructions nobody saw (#1916 review).
   */
  tree?: string;
  /** The commit the person looked at, fetched first when the host serves it; else `ref`, checked against `tree`. */
  commit?: string;
}

interface FetchedPlugin {
  /** The checkout the plugin's folder is in. */
  root: string;
  /** The plugin's folder, checked out. */
  folder: string;
  /** The commit fetched. */
  commit: string;
  /** Removes the fetch. */
  dispose: () => Promise<void>;
}

/** A packed plugin, ready to validate and install. */
export interface PackedPlugin {
  folder: string;
  name: string;
  version: string;
  /** Its profiles, by name. */
  profiles: string[];
  /** Photos left out because the photo allowlist refuses them (`profiles/<file>`, and why); those profiles show initials. */
  photosLeftOut: { file: string; reason: string }[];
}

/** Where drafts for one install go: inside `<PANE_DIR>/agent-farm/drafts`, which Pane already owns and cleans. */
function draftFolder(configRoot: string, kind: string): string {
  return path.join(configRoot, 'drafts', `.${kind}-${randomBytes(6).toString('hex')}`);
}

/** Step 1: a shallow fetch of the plugin's commit and a checkout of its folder. */
async function fetchPlugin(context: PluginInstallContext, spec: PluginFetchSpec): Promise<FetchedPlugin> {
  const git = context.git ?? runGit;
  const root = draftFolder(context.configRoot, 'fetch');
  const repo = path.join(root, 'repo.git');
  const tree = path.join(root, 'tree');
  const dispose = () => fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  const folderPath = (spec.path ?? '').replace(/^\/+|\/+$/g, '');
  try {
    await fs.mkdir(tree, { recursive: true });
    await git(['init', '-q', '--bare', repo], { isolated: true });
    try {
      // Your Git config stays in (credentials, proxies) for the fetch only; a prompt never waits.
      const fetchRef = (ref: string) => git(['--git-dir', repo, 'fetch', '-q', '--depth', '1', '--no-tags', spec.repository, ref], { isolated: false, timeoutMs: FETCH_TIMEOUT_MS });
      // The previewed commit itself when the host lets Pane ask for it; `tree` is checked either way.
      const pinned = spec.commit ? await fetchRef(spec.commit).then(() => true, () => false) : false;
      if (!pinned) await fetchRef(spec.ref ?? 'HEAD');
    } catch (error) {
      throw new PaneError('PLUGIN_FETCH_FAILED', `Pane couldn't fetch ${spec.ref ? `${spec.ref} of ` : ''}${spec.repository} (${reasonOf(error)}). Nothing was installed.`, 'Check you can reach the repository (and are signed in with git or gh for a private one), then try again.');
    }
    const commit = (await git(['--git-dir', repo, 'rev-parse', 'FETCH_HEAD'], { isolated: true })).trim();
    try {
      await git(['--git-dir', repo, '--work-tree', tree, 'checkout', commit, '--', folderPath || '.'], { cwd: tree, isolated: true, index: path.join(root, 'index') });
    } catch (error) {
      throw new PaneError('PLUGIN_FETCH_FAILED', `${spec.repository} at ${commit.slice(0, 7)} has no folder ${folderPath || '(root)'} (${reasonOf(error)}). Nothing was installed.`, 'Refresh Browse profiles to list the source again, then try again.');
    }
    if (spec.tree) {
      const fetchedTree = (await git(['--git-dir', repo, 'rev-parse', folderPath ? `${commit}:${folderPath}` : `${commit}^{tree}`], { isolated: true })).trim();
      if (fetchedTree !== spec.tree) {
        throw new PaneError('PROFILE_SOURCE_CHANGED', `The plugin in ${spec.repository} has changed since Browse profiles listed it (now at ${commit.slice(0, 7)}), so Pane didn't install what you haven't seen. Nothing was installed.`, 'Refresh Browse profiles, look at the profile again, then Install.');
      }
    }
    return { root: tree, folder: folderPath ? path.join(tree, ...folderPath.split('/')) : tree, commit, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/** The fields of a plugin.yaml Pane reads, or a PaneError naming what is wrong. */
/**
 * The fields of a plugin.yaml Pane reads, or a PaneError naming what is wrong. The plugin's folder must
 * be inside the checkout and plugin.yaml a regular file there, both checked before anything is read: a
 * link in the source can't make Pane read a file of this computer (#1916 review).
 */
async function readManifest(fetched: Pick<FetchedPlugin, 'root' | 'folder'>): Promise<JsonObject> {
  const refuse = (why: string) => new PaneError('PLUGIN_INVALID', `The plugin's ${why}. Nothing was installed.`, 'Tell the source\'s owner: a plugin is a folder of regular files, with no links.');
  const root = await fs.realpath(fetched.root);
  const folder = await fs.realpath(fetched.folder).catch(() => undefined);
  const relative = folder === undefined ? undefined : path.relative(root, folder);
  if (relative === undefined || relative.startsWith('..') || path.isAbsolute(relative) || folder !== path.join(root, path.relative(fetched.root, fetched.folder))) throw refuse('folder is a link, or leads outside the repository');
  const file = path.join(folder, 'plugin.yaml');
  const stat = await fs.lstat(file).catch(() => undefined);
  if (!stat) throw new PaneError('PLUGIN_INVALID', 'The plugin has no plugin.yaml. Nothing was installed.', 'A plugin is a folder with plugin.yaml and at least one profiles/*.yaml.');
  if (!stat.isFile()) throw refuse('plugin.yaml is a link or not a file');
  if (stat.size > MAX_SOURCE_YAML_BYTES) throw refuse(`plugin.yaml is over ${MAX_SOURCE_YAML_BYTES / 1024} KB`);
  const text = await fs.readFile(file, 'utf8');
  // The same budget as Browse's listing: size, aliases and expanded values, all before anything copies it.
  const parsed = parseSourceYaml(text);
  if ('problem' in parsed) throw new PaneError('PLUGIN_INVALID', `The plugin's plugin.yaml can't be read: ${parsed.problem}. Nothing was installed.`, 'Tell the source\'s owner; a plugin needs a plugin.yaml with its name and version.');
  return parsed.data;
}

/**
 * Step 2: packs the fetched plugin into `drafts/.pack-*`: its sections as they are, and plugin.yaml
 * with `source` (repository, commit and folder) and per-file SHA-256 checksums, which Agent Farm
 * checks at install and keeps in the receipt.
 */
async function packPlugin(context: Pick<PluginInstallContext, 'configRoot'>, fetched: Pick<FetchedPlugin, 'root' | 'folder' | 'commit'>, spec: PluginFetchSpec): Promise<PackedPlugin> {
  const manifest = await readManifest(fetched);
  const name = decodeOptionalBoundary(manifest.name, boundary.string) ?? '';
  const version = decodeOptionalBoundary(manifest.version, boundary.string) ?? '';
  if (!NAME.test(name)) throw new PaneError('PLUGIN_INVALID', `The plugin's name ${JSON.stringify(name)} isn't one Agent Farm accepts. Nothing was installed.`, 'Tell the source\'s owner: a plugin name is lowercase letters, digits, - and _.');
  const listed = (await pluginFiles(fetched.folder)).filter(file => SECTIONS.includes(file.split('/')[0]));
  const { files, rewritten, photosLeftOut } = await withoutRefusedPhotos(fetched.folder, listed);
  const out = path.join(draftFolder(context.configRoot, 'pack'), name);
  const checksums: Record<string, string> = {};
  for (const file of files) {
    const content = rewritten.get(file) ?? await fs.readFile(path.join(fetched.folder, ...file.split('/')));
    checksums[file] = createHash('sha256').update(content).digest('hex');
    const target = path.join(out, ...file.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
  const folderPath = (spec.path ?? '').replace(/^\/+|\/+$/g, '');
  const source: JsonObject = { repository: spec.repository, commit: fetched.commit };
  if (folderPath) source.path = folderPath;
  const { checksums: _old, source: _oldSource, ...rest } = manifest;
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, 'plugin.yaml'), yaml.dump({ ...rest, source, checksums }, { lineWidth: -1 }));
  const profiles = files.map(file => /^profiles\/([a-z][a-z0-9_-]*)\.yaml$/.exec(file)?.[1]).filter((profile): profile is string => !!profile);
  return { folder: out, name, version, profiles, photosLeftOut };
}

/**
 * Leaves out the photos Agent Farm would refuse (a script in an SVG, say), so one profile's photo never
 * stops the plugin installing (QA F-1). The profile loses its `photo:` line and shows initials, as Browse
 * does; every other file is installed as the source has it.
 */
async function withoutRefusedPhotos(folder: string, listed: string[]): Promise<{ files: string[]; rewritten: Map<string, Buffer>; photosLeftOut: { file: string; reason: string }[] }> {
  const read = (file: string) => fs.readFile(path.join(folder, ...file.split('/')));
  const refused = new Map<string, string>();
  for (const file of listed.filter(entry => /^profiles\/[^/]+\.svg$/i.test(entry))) {
    const problem = svgPhotoProblem(await read(file));
    if (problem) refused.set(file, problem);
  }
  const rewritten = new Map<string, Buffer>();
  const has = new Set(listed);
  for (const file of listed.filter(entry => /^profiles\/[^/]+\.ya?ml$/.test(entry))) {
    const content = (await read(file)).toString('utf8');
    const data = boundedYamlObject(content);
    const photo = decodeOptionalBoundary(data?.photo, boundary.string);
    if (!data || !photo) continue;
    const target = path.posix.normalize(`profiles/${photo}`);
    const missing = path.posix.dirname(target) !== 'profiles' || !has.has(target);
    if (!missing && !refused.has(target)) continue;
    if (missing) refused.set(target, 'it is not next to the profile');
    const kept = content.replace(/^photo:[^\n]*(?:\n|$)/m, '');
    if (kept !== content) rewritten.set(file, Buffer.from(kept));
    else {
      const { photo: _photo, ...rest } = data;
      rewritten.set(file, Buffer.from(yaml.dump(rest, { lineWidth: -1 })));
    }
  }
  return {
    files: listed.filter(file => !refused.has(file)),
    rewritten,
    photosLeftOut: [...refused].map(([file, reason]) => ({ file, reason })),
  };
}

/** Runs Agent Farm, turning its refusal into a PaneError that names the file and the reason. */
async function agentFarm(context: PluginInstallContext, args: string[], packed: PackedPlugin, step: 'validate' | 'install'): Promise<void> {
  try {
    await (context.run ?? runAgentFarm)(bundledAgentFarmProcess(context.bundle, args, context.configRoot));
  } catch (error) {
    if (error instanceof PaneError) throw error;
    const stderr = decodeOptionalBoundary(error, boundary.object({ stderr: boundary.string }))?.stderr ?? '';
    const reason = agentFarmReason({ stderr, fallback: reasonOf(error) }, [packed.folder], packed.name);
    throw new PaneError(step === 'validate' ? 'PLUGIN_INVALID' : 'PLUGIN_INSTALL_FAILED', `${packed.name} ${packed.version} didn't pass ${step === 'validate' ? 'its checks' : 'Agent Farm\'s install'}: ${reason}. Nothing was installed.`, step === 'validate' ? 'Tell the source\'s owner what failed; Pane installs it once a version passes.' : 'Try again; if it repeats, restart Pane.');
  }
}

/** Steps 3 and 4: validates the pack, then installs it. */
async function validateAndInstall(context: PluginInstallContext, packed: PackedPlugin): Promise<void> {
  await agentFarm(context, ['plugin', 'validate', packed.folder], packed, 'validate');
  await agentFarm(context, ['plugin', 'install', packed.folder], packed, 'install');
}

/** The whole install: fetch, pack, validate, install. Returns what was installed and the commit. */
export async function installPluginFromSource(context: PluginInstallContext, spec: PluginFetchSpec, check?: (packed: PackedPlugin) => void): Promise<PackedPlugin & { commit: string }> {
  const fetched = await fetchPlugin(context, spec);
  let packed: PackedPlugin | undefined;
  try {
    packed = await packPlugin(context, fetched, spec);
    check?.(packed);
    await validateAndInstall(context, packed);
    return { ...packed, commit: fetched.commit };
  } finally {
    await fetched.dispose();
    if (packed) await fs.rm(path.dirname(packed.folder), { recursive: true, force: true }).catch(() => undefined);
  }
}
