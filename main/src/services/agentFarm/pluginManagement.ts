import { execFile } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import yaml from 'js-yaml';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { sourceLabel, type PluginManagement, type PluginMigrationMove, type PluginSource } from '../../../../shared/types/pluginManagement';
import type { ProfileSyncRecord } from '../../../../shared/types/profileSync';
import { boundary, decodeOptionalBoundary, type JsonObject, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { windowsProgramToStart } from '../../utils/windowsProgram';
import { BUNDLED_AGENT_FARM_PLUGINS, installedState, type BundledAgentFarm } from './bundledAgentFarm';
import { pluginFiles } from './profileEditor';

/**
 * Who manages each installed plugin (T-164 rev 2, P-1, P-2, P-15), worked out once per plugin when
 * the Profiles switch is on, and each fork's Git history. Profile sync (profileSync.ts) calls
 * `classifyPlugin` for every record that has no `managedBy` yet, under its lock, and keeps the answer
 * on the record in sync.json. Nothing here installs, updates or rewrites a plugin's files: a fork's
 * repository lives beside them, in `<PANE_DIR>/agent-farm/forks/<plugin>.git`, with the installed
 * plugin folder as its work tree.
 */

const execFileAsync = promisify(execFile);
const BUNDLED: readonly string[] = BUNDLED_AGENT_FARM_PLUGINS;
/** The folders of a plugin Agent Farm reads, besides plugin.yaml: what a pristine copy is made of. */
const SECTIONS = ['profiles', 'agents', 'skills', 'instructions', 'references'];
/** How long fetching a fork's base may take before the fork starts from your files alone. */
const FETCH_TIMEOUT_MS = 30_000;
const GIT_TIMEOUT_MS = 60_000;
/** Who a fork's own commits are by: Pane, never the person's Git identity. */
const COMMITTER = { name: 'Pane', email: 'profiles@pane.invalid' };
/**
 * No global Git config. Git skips a config file that doesn't exist, but Git for Windows can't open
 * os.devNull (`\\.\nul`: "Invalid argument"), so on Windows this is a path that is never created.
 */
const NO_GLOBAL_CONFIG = process.platform === 'win32' ? path.join(os.tmpdir(), 'pane-no-git-config', 'none') : os.devNull;

/**
 * The ref storage every fork uses: loose files and packed-refs, never reftable (review round 5).
 * Given as `init.defaultRefFormat`, which a Git older than 2.45 ignores (its only format is files).
 */
export const FORK_REF_FORMAT = 'files';

/** Runs git and returns its stdout; `isolated` leaves out the person's own Git config (hooks, signing, identity). */
export type GitRunner = (args: string[], options: { cwd?: string; isolated: boolean; index?: string; timeoutMs?: number }) => Promise<string>;

export const runGit: GitRunner = async (args, { cwd, isolated, index, timeoutMs }) => {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  // A Pane terminal's own repository must never leak in, nor a default ref format: forks keep
  // their refs as files (review round 5), which Go back reads directly.
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_DEFAULT_REF_FORMAT']) delete env[name];
  if (isolated) {
    env.GIT_CONFIG_NOSYSTEM = '1';
    env.GIT_CONFIG_GLOBAL = NO_GLOBAL_CONFIG;
    env.GIT_AUTHOR_NAME = COMMITTER.name;
    env.GIT_AUTHOR_EMAIL = COMMITTER.email;
    env.GIT_COMMITTER_NAME = COMMITTER.name;
    env.GIT_COMMITTER_EMAIL = COMMITTER.email;
  }
  if (index) env.GIT_INDEX_FILE = index;
  const { stdout } = await execFileAsync(windowsProgramToStart('git', { cwd }), args, { cwd, env, timeout: timeoutMs ?? GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  return stdout;
};

export interface PluginManagementContext {
  configRoot: string;
  /** The bundled Agent Farm, whose plugins folder holds the pristine copy of Pane's own plugins. */
  bundle?: BundledAgentFarm | null;
  git?: GitRunner;
  log?: (message: string) => void;
  /** Whether the Profiles switch is still on: a fork is published only while it is (review). */
  stillOn?: () => boolean;
}

/** A fork's Git directory. */
export function forkGitDir(configRoot: string, plugin: string): string {
  return path.join(configRoot, 'forks', `${plugin}.git`);
}

const receiptSchema = boundary.object({
  version: boundary.string,
  source: boundary.optional(boundary.object({ repository: boundary.optional(boundary.string), commit: boundary.optional(boundary.string), path: boundary.optional(boundary.string) })),
  checksums: boundary.optional(boundary.record(boundary.string)),
});

/** An Agent Farm receipt: the installed version, where it came from, and the SHA-256 of each file it installed. */
type Receipt = { version: string; source?: { repository?: string; commit?: string; path?: string }; checksums?: Record<string, string> };

async function readReceipt(configRoot: string, plugin: string): Promise<Receipt | undefined> {
  try { return decodeOptionalBoundary(JSON.parse(await fs.readFile(path.join(configRoot, '.plugins', `${plugin}.json`), 'utf8')), receiptSchema); }
  catch { return undefined; }
}

/** What a pristine copy of the plugin is read from, when the source has one. */
type Pristine =
  | { from: 'bundle'; folder: string }
  | { from: 'git'; fetch: string; commit: string; path?: string }
  /** A checkout's commit, with each file's contents exactly as read when they matched the receipt. */
  | { from: 'checkout'; commit: string; files: Record<string, string> };

interface Classified {
  management: PluginManagement;
  /** For a plugin that became yours: what the notice says about it. */
  move?: PluginMigrationMove;
  pristine?: Pristine;
}

/**
 * The Git checkout a plugin was installed from: its toplevel, origin, HEAD, and the plugin's folder
 * inside it ('' at the top). Only when the plugin is that repository's own: its plugin.yaml is
 * committed at HEAD. A folder under Pane's Agent Farm root (New profile's drafts) never is, even
 * when PANE_DIR itself sits inside a checkout, such as a home folder kept in Git.
 */
async function checkoutOf(git: GitRunner, configRoot: string, folder: string): Promise<{ top: string; origin: string; commit: string; inside: string } | undefined> {
  if (!(await fs.stat(folder).catch(() => undefined))?.isDirectory()) return undefined;
  const real = await fs.realpath(folder).catch(() => folder);
  const root = await fs.realpath(configRoot).catch(() => configRoot);
  const underRoot = path.relative(root, real);
  if (underRoot === '' || (!underRoot.startsWith('..') && !path.isAbsolute(underRoot))) return undefined;
  try {
    const top = (await git(['rev-parse', '--show-toplevel'], { cwd: folder, isolated: false })).trim();
    const origin = (await git(['remote', 'get-url', 'origin'], { cwd: folder, isolated: false })).trim();
    const commit = (await git(['rev-parse', 'HEAD'], { cwd: folder, isolated: false })).trim();
    if (!top || !origin || !commit) return undefined;
    const relative = path.relative(await fs.realpath(top).catch(() => top), real).split(path.sep).join('/');
    const inside = relative === '.' ? '' : relative;
    await git(['cat-file', '-e', `${commit}:${inside ? `${inside}/` : ''}plugin.yaml`], { cwd: folder, isolated: false });
    return { top, origin, commit, inside };
  } catch {
    return undefined;
  }
}

/** How many of a checkout's commits that changed the plugin's folder are compared with its receipt. */
const CHECKOUT_HISTORY = 50;

/**
 * The commit of a checkout that holds exactly what was installed from it (review: the checkout may
 * have moved on since): its plugin folder has the receipt's files and no others Agent Farm reads,
 * each with the receipt's SHA-256 in its checked-out form. HEAD is tried first, then the most
 * recent commits that changed the folder. Undefined when none matches: the base is then unknown.
 */
async function installedCommit(git: GitRunner, checkout: { top: string; commit: string; inside: string }, checksums: Record<string, string> | undefined): Promise<{ commit: string; files: Record<string, string> } | undefined> {
  if (!checksums || !Object.keys(checksums).length) return undefined;
  const { top, inside } = checkout;
  const prefix = inside ? `${inside}/` : '';
  const run = (args: string[]) => git(args, { cwd: top, isolated: false });
  const changed = (await run(['log', '--format=%H', '-n', String(CHECKOUT_HISTORY), checkout.commit, '--', inside || '.'])).split('\n').map(line => line.trim()).filter(Boolean);
  const reads = new Map<string, { content: string; hash: string }>();
  for (const commit of new Set([checkout.commit, ...changed])) {
    const blobs = new Map<string, string>();
    for (const entry of (await run(['ls-tree', '-r', '-z', commit, '--', inside || '.'])).split('\0')) {
      const match = /^\d+ \w+ ([0-9a-f]+)\t(.+)$/.exec(entry);
      if (!match?.[2].startsWith(prefix)) continue;
      const file = match[2].slice(prefix.length);
      if (file === 'plugin.yaml' || SECTIONS.includes(file.split('/')[0])) blobs.set(file, match[1]);
    }
    if (blobs.size !== Object.keys(checksums).length) continue;
    let same = true;
    const files: Record<string, string> = {};
    for (const [file, blob] of blobs) {
      if (checksums[file] === undefined) { same = false; break; }
      // As committed, or checked out as the checkout does (line endings, filters): a checkout's files
      // can be in either form, and Agent Farm copied them as they were. The fork's base is written from
      // these very bytes, never a second read: a checkout's filter can give different ones (review).
      for (const args of [['cat-file', 'blob', blob], ['cat-file', '--filters', `${commit}:${prefix}${file}`]]) {
        const key = `${args.join(' ')} ${file}`;
        let read = reads.get(key);
        if (!read) {
          const content = await run(args);
          read = { content, hash: createHash('sha256').update(content).digest('hex') };
          reads.set(key, read);
        }
        if (read.hash === checksums[file]) { files[file] = read.content; break; }
      }
      if (files[file] === undefined) { same = false; break; }
    }
    if (same) return { commit, files };
  }
  return undefined;
}

/** The version in a plugin.yaml, if it has one. */
async function manifestVersion(file: string): Promise<string | undefined> {
  try { return decodeOptionalBoundary(yaml.load(await fs.readFile(file, 'utf8')), boundary.object({ version: boundary.string }))?.version; }
  catch { return undefined; }
}

/**
 * Who manages one installed plugin (P-15): Pane's own plugin is managed by it unless you edited it;
 * a plugin packed from a repository is managed by its source while its files match the receipt; a
 * plugin installed from a folder committed in a Git checkout uses that checkout's origin the same way;
 * anything else (made in Pane, a plain folder, uncommitted files in someone's
 * checkout) is yours, with no source. An edited plugin becomes yours, with its base the version it
 * was installed at. Profiles listed are every profile it has now.
 */
interface Provenance {
  version: string;
  bundled: boolean;
  source?: PluginSource;
  /** The source commit the installed files are known to come from: a fork's base commit. */
  baseCommit?: string;
  pristine?: Pristine;
}

/** Where an installed plugin came from, as its receipt and source show it now. */
async function provenance(context: PluginManagementContext, plugin: string): Promise<Provenance> {
  const { configRoot } = context;
  const git = context.git ?? runGit;
  const receipt = await readReceipt(configRoot, plugin);
  const version = receipt?.version ?? '';
  const bundled = BUNDLED.includes(plugin);
  let source: PluginSource | undefined;
  let baseCommit: string | undefined;
  let pristine: Pristine | undefined;
  const recorded = receipt?.source;
  if (recorded?.repository && recorded.commit) {
    source = recorded.path ? { repository: recorded.repository, commit: recorded.commit, path: recorded.path } : { repository: recorded.repository, commit: recorded.commit };
    baseCommit = recorded.commit;
    pristine = { from: 'git', fetch: recorded.repository, commit: recorded.commit, path: recorded.path };
  } else if (recorded?.path) {
    const checkout = bundled ? undefined : await checkoutOf(git, configRoot, recorded.path);
    if (checkout) {
      const { inside } = checkout;
      // A path-only receipt names the folder, not the commit: the checkout's commit is the base only
      // when it holds what was installed. Otherwise the origin still says whose it is, and the base is unknown.
      const installed = await installedCommit(git, checkout, receipt?.checksums).catch(() => undefined);
      baseCommit = installed?.commit;
      const commit = baseCommit ?? checkout.commit;
      source = inside ? { repository: checkout.origin, commit, path: inside } : { repository: checkout.origin, commit };
      // Read from the checkout itself, so no network is needed, byte for byte as it matched the receipt.
      if (installed) pristine = { from: 'checkout', commit: installed.commit, files: installed.files };
    } else if (bundled) {
      source = { path: recorded.path };
    }
  }
  if (bundled && context.bundle) {
    // Pane still ships the version you have, so its copy is your fork's base (P-15).
    const folder = path.join(context.bundle.root, 'plugins', plugin);
    if (version && await manifestVersion(path.join(folder, 'plugin.yaml')) === version) pristine = { from: 'bundle', folder };
    else if (pristine?.from !== 'git') pristine = undefined;
  }
  return { version, bundled, source, baseCommit, pristine };
}

/**
 * The pristine copy for a fork made after its plugin was classified (a pass that failed to make it,
 * or a plugin that became yours on another computer): the same base the record names, so a retry
 * gets the same two commits as a first pass. Undefined when the base can't be read again.
 */
export async function forkPristine(context: PluginManagementContext, plugin: string, management: PluginManagement): Promise<Pristine | undefined> {
  const { base } = management;
  if (!base) return undefined;
  const { version, pristine } = await provenance(context, plugin);
  if (pristine?.from === 'git' || pristine?.from === 'checkout') return pristine.commit === base.commit ? pristine : undefined;
  if (pristine?.from === 'bundle') return base.version === version ? pristine : undefined;
  return undefined;
}

export async function classifyPlugin(context: PluginManagementContext, plugin: string, record: ProfileSyncRecord | undefined): Promise<Classified> {
  const { configRoot } = context;
  const { version, bundled, source, baseCommit, pristine } = await provenance(context, plugin);
  // Pane's own plugin: your copy once sync recorded it as a save of files (an edit here, or one that arrived).
  const edited = bundled ? record?.state === 'saved' : await installedState(configRoot, plugin) === 'edited';
  if (!edited && (bundled || (source && 'repository' in source))) {
    const profiles = (await pluginFiles(path.join(configRoot, 'plugins', plugin)).catch(() => []))
      .map(file => /^profiles\/([a-z][a-z0-9_-]*)\.yaml$/.exec(file)?.[1]).filter((name): name is string => !!name);
    const management: PluginManagement = { managedBy: 'plugin', profiles };
    if (source) management.source = source;
    return { management };
  }
  if (!source || (!bundled && !('repository' in source))) {
    return { management: { managedBy: 'me' }, move: { plugin, reason: 'no-source' } };
  }
  const management: PluginManagement = { managedBy: 'me', source };
  management.base = baseCommit ? { version, commit: baseCommit } : { version };
  const from = bundled ? 'Pane' : sourceLabel(source);
  return { management, move: from ? { plugin, reason: 'edited', from } : { plugin, reason: 'edited' }, pristine };
}

/** plugin.yaml as a fork keeps it: without the pack's checksums (P-2), so the first edit still validates. */
function forkManifest(content: string, source?: JsonObject[string]): string | undefined {
  let data: JsonObject | undefined;
  try { data = decodeOptionalBoundary(yaml.load(content), boundary.jsonObject); }
  catch { return undefined; }
  if (!data) return undefined;
  const { checksums: _checksums, ...rest } = data;
  // A pack adds where it came from; the pristine copy says the same, so the base differs from your files only by your edits.
  if (source !== undefined && rest.source === undefined) rest.source = source;
  return yaml.dump(rest, { lineWidth: -1 });
}

/**
 * A fork's `plugin.yaml` reads without the pack's `checksums` (P-2), while the installed file keeps
 * them (P-15: the pass never changes an installed file). The fork's own config gives `/plugin.yaml` a
 * Git clean filter that drops the `checksums:` block (its line and the indented lines under it, up to
 * the next top-level key), so `git status` and `git diff` in a fork show only what changed after it
 * was made, for any Git, with no helper to remember. The fork's commits store what this filter makes
 * of the installed file, so the two agree byte for byte whatever the sed (review).
 */
const CHECKSUMS_FILTER = "sed -e '/^checksums:/,/^[^[:space:]]/{' -e '/^checksums:/d' -e '/^[[:space:]]/d' -e '}'";

/** Gives a fork's repository that filter on `/plugin.yaml`; safe to run again on one that has it. */
export async function setChecksumsFilter(gitDir: string, git: GitRunner): Promise<void> {
  await git(['--git-dir', gitDir, 'config', 'filter.pane-checksums.clean', CHECKSUMS_FILTER], { isolated: true });
  // Required: a Git that can't run the filter fails, never reports the checksums as your edit. A
  // required filter needs a smudge too, or checking out plugin.yaml fails: it writes the bytes as kept.
  await git(['--git-dir', gitDir, 'config', 'filter.pane-checksums.smudge', 'cat'], { isolated: true });
  await git(['--git-dir', gitDir, 'config', 'filter.pane-checksums.required', 'true'], { isolated: true });
  await fs.mkdir(path.join(gitDir, 'info'), { recursive: true });
  await fs.writeFile(path.join(gitDir, 'info', 'attributes'), '/plugin.yaml filter=pane-checksums\n');
}

/**
 * Git options that commit and check out `plugin.yaml` byte for byte, checksums and all, past that
 * filter: for the copies Go back restores (`refs/pane/installed` and the commit Go back makes),
 * which must equal the source's pack exactly. The smudge also serves a fork made before its config
 * had one.
 */
export const EXACT_BYTES = ['-c', 'filter.pane-checksums.clean=cat', '-c', 'filter.pane-checksums.smudge=cat'];

export function stripManifestChecksums(text: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  let inBlock = false;
  for (const [index, line] of lines.entries()) {
    if (inBlock && index > 0 && /^\S/.test(line)) inBlock = false;
    if (!inBlock && line.startsWith('checksums:')) { inBlock = true; continue; }
    if (inBlock && /^\s/.test(line)) continue;
    kept.push(line);
  }
  return kept.join('\n');
}

/** Whether two plugin.yaml texts say the same, ignoring checksums, formatting and key order. */
function sameManifest(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const read = (text: string) => {
    let value: JsonValue | undefined;
    try { value = decodeOptionalBoundary(yaml.load(text), boundary.json); }
    catch { return undefined; }
    const object = decodeOptionalBoundary(value, boundary.jsonObject);
    if (object) { const { checksums: _checksums, ...rest } = object; value = rest; }
    return value === undefined ? undefined : JSON.stringify(sortKeys(value));
  };
  const left = read(a);
  return left !== undefined && left === read(b);
}

function sortKeys(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(sortKeys);
  const object = decodeOptionalBoundary(value, boundary.jsonObject);
  if (!object) return value;
  return Object.fromEntries(Object.entries(object).sort(([x], [y]) => x.localeCompare(y)).map(([key, entry]) => [key, sortKeys(entry)]));
}

/** The installed plugin.yaml's `source`, which its pack added. */
async function installedManifestSource(pluginRoot: string): Promise<JsonObject[string] | undefined> {
  try { return decodeOptionalBoundary(yaml.load(await fs.readFile(path.join(pluginRoot, 'plugin.yaml'), 'utf8')), boundary.jsonObject)?.source; }
  catch { return undefined; }
}

/** Copies the files Agent Farm reads from `from` into `to`, with `manifest` as plugin.yaml when given. */
async function copyPluginFiles(from: string, to: string, files: string[], manifest?: string): Promise<void> {
  for (const file of files) {
    const target = path.join(to, ...file.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    if (file === 'plugin.yaml' && manifest !== undefined) { await fs.writeFile(target, manifest); continue; }
    await fs.copyFile(path.join(from, ...file.split('/')), target);
  }
}

/** The files of a pristine folder Agent Farm reads: its sections and plugin.yaml, links left out. */
async function sectionFiles(root: string): Promise<string[]> {
  return (await pluginFiles(root)).filter(file => file === 'plugin.yaml' || SECTIONS.includes(file.split('/')[0]));
}

/**
 * Makes a fork's Git repository for a plugin you manage, if it has none (P-2): `forks/<plugin>.git`,
 * with the installed plugin folder as its work tree. With a pristine copy it starts with two commits,
 * the base as it was installed and then your files; without one (no source, or the source can't be
 * reached), with your files alone. The plugin's files aren't touched. Built aside, index and all,
 * checked that its filter works, and moved into place only then (and only while the Profiles switch
 * is on), so a pass that stops halfway leaves no fork and the next one starts again. Returns whether
 * it made one; a failure is logged and left for the next pass.
 */
export async function ensureFork(context: PluginManagementContext, plugin: string, management: PluginManagement, pristine?: Pristine): Promise<boolean> {
  const { configRoot } = context;
  const git = context.git ?? runGit;
  const log = context.log ?? ((message: string) => console.warn(message));
  const gitDir = forkGitDir(configRoot, plugin);
  if (await fs.stat(gitDir).then(() => true, () => false)) return false;
  const pluginRoot = path.join(configRoot, 'plugins', plugin);
  if (!(await fs.lstat(pluginRoot).catch(() => undefined))?.isDirectory()) return false;
  const build = path.join(configRoot, 'forks', `.build-${plugin}-${randomBytes(4).toString('hex')}`);
  const building = path.join(build, 'repo.git');
  const index = path.join(build, 'index');
  const run = (args: string[], cwd?: string) => git(['--git-dir', building, ...args], { cwd, isolated: true, index });
  // Run beside it, never inside: on Windows a folder that is a running process's working directory can't be
  // moved or removed, and --work-tree reads paths against the folder anyway.
  const commit = async (folder: string, message: string) => {
    await run(['--work-tree', folder, 'add', '-A'], build);
    await run(['--work-tree', folder, '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '--allow-empty', '-m', message], build);
  };
  try {
    await fs.mkdir(build, { recursive: true });
    await git(['-c', `init.defaultRefFormat=${FORK_REF_FORMAT}`, 'init', '-q', '--initial-branch=main', '--bare', building], { isolated: true });
    await run(['config', 'core.bare', 'false']);
    await run(['config', 'filter.pane-checksums.clean', CHECKSUMS_FILTER]);
    // Required: a Git that can't run the filter fails, never reports the checksums as your edit. A
    // required filter needs a smudge too, or every checkout fails: files check out as committed.
    await run(['config', 'filter.pane-checksums.smudge', 'cat']);
    await run(['config', 'filter.pane-checksums.required', 'true']);
    await fs.mkdir(path.join(building, 'info'), { recursive: true });
    await fs.writeFile(path.join(building, 'info', 'attributes'), '/plugin.yaml filter=pane-checksums\n');
    const version = management.base?.version ?? '';
    const source = await installedManifestSource(pluginRoot);
    let base: string | undefined;
    if (pristine?.from === 'bundle') {
      base = pristine.folder;
    } else if (pristine?.from === 'checkout') {
      const fetched = path.join(build, 'fetched');
      for (const [file, content] of Object.entries(pristine.files)) {
        const target = path.join(fetched, ...file.split('/'));
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, content);
      }
      base = fetched;
    } else if (pristine?.from === 'git') {
      try {
        // Your Git config stays in (credentials, proxies) for the fetch only; a prompt never waits.
        await git(['--git-dir', building, 'fetch', '-q', '--depth', '1', '--no-tags', pristine.fetch, pristine.commit], { isolated: false, timeoutMs: FETCH_TIMEOUT_MS });
        const fetched = path.join(build, 'fetched');
        await fs.mkdir(fetched, { recursive: true });
        await git(['--git-dir', building, '--work-tree', fetched, 'checkout', pristine.commit, '--', pristine.path ?? '.'], { cwd: fetched, isolated: true, index: path.join(build, 'fetch-index') });
        base = pristine.path ? path.join(fetched, ...pristine.path.split('/')) : fetched;
      } catch (error) {
        log(`[Profiles] Pane couldn't fetch ${plugin}'s base ${pristine.commit.slice(0, 7)} from ${pristine.fetch} (${reasonOf(error)}), so its fork starts from your files alone.`);
      }
    }
    // Your plugin.yaml as the fork keeps it: what the clean filter makes of the installed file.
    const hasManifest = await fs.stat(path.join(pluginRoot, 'plugin.yaml')).then(() => true, () => false);
    const yourManifest = hasManifest
      ? await run(['cat-file', 'blob', (await run(['hash-object', '-w', '--path', 'plugin.yaml', path.join(pluginRoot, 'plugin.yaml')], build)).trim()])
      : undefined;
    if (base) {
      const pristineFolder = path.join(build, 'base');
      // The base's plugin.yaml with the installed `source` added; when it says what yours says (you
      // didn't edit plugin.yaml), the same bytes as yours, so the second commit shows only your edits.
      const pristineManifest = forkManifest(await fs.readFile(path.join(base, 'plugin.yaml'), 'utf8').catch(() => ''), source);
      await copyPluginFiles(base, pristineFolder, await sectionFiles(base), sameManifest(pristineManifest, yourManifest) ? yourManifest : pristineManifest);
      await commit(pristineFolder, `${plugin}${version ? ` ${version}` : ''} as installed${management.base?.commit ? ` (${management.base.commit.slice(0, 7)})` : ''}`);
    }
    const yours = path.join(build, 'yours');
    await copyPluginFiles(pluginRoot, yours, await pluginFiles(pluginRoot), yourManifest);
    await commit(yours, base ? `Your edits to ${plugin}, kept when Profiles moved it to Mine` : `${plugin} as it was when Profiles moved it to Mine`);
    await run(['config', 'core.worktree', pluginRoot]);
    if (yourManifest !== undefined) {
      // The filter must read the installed plugin.yaml as the commit has it, or the fork isn't published.
      const filtered = (await git(['--git-dir', building, 'hash-object', '--path', 'plugin.yaml', path.join(pluginRoot, 'plugin.yaml')], { cwd: pluginRoot, isolated: true })).trim();
      const committed = (await git(['--git-dir', building, 'rev-parse', 'HEAD:plugin.yaml'], { isolated: true })).trim();
      if (filtered !== committed) {
        throw new PaneError('PROFILES_FORK_FILTER', `Git's checksums filter read ${plugin}'s plugin.yaml as ${filtered.slice(0, 7)}, not the ${committed.slice(0, 7)} the fork committed.`, 'Check that sed runs in the shell Git uses; Pane tries again at the next start.');
      }
    }
    // The fork's own index, made before it is published: it matches HEAD and the filter leaves the
    // checksums out, so `git status` there shows only what changes after this.
    await git(['--git-dir', building, 'read-tree', 'HEAD'], { isolated: true });
    if (context.stillOn && !context.stillOn()) {
      log(`[Profiles] The Profiles switch went off, so Pane didn't keep ${plugin}'s fork history; its files are unchanged.`);
      return false;
    }
    await fs.rename(building, gitDir);
    return true;
  } catch (error) {
    log(`[Profiles] Pane couldn't make ${plugin}'s fork history in ${gitDir} (${reasonOf(error)}); its files are unchanged, and it tries again at the next start.`);
    return false;
  } finally {
    await fs.rm(build, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Gives a published fork its index back when it has none (made by a Pane that published first and
 * stopped before writing it): without one, Git reads every committed file as deleted.
 */
export async function repairFork(context: PluginManagementContext, plugin: string): Promise<void> {
  const gitDir = forkGitDir(context.configRoot, plugin);
  if (!await fs.stat(gitDir).then(() => true, () => false)) return;
  if (await fs.stat(path.join(gitDir, 'index')).then(() => true, () => false)) return;
  // The switch can go off while the folders are looked at: then the fork isn't written to (review).
  if (context.stillOn && !context.stillOn()) return;
  try {
    await (context.git ?? runGit)(['--git-dir', gitDir, 'read-tree', 'HEAD'], { isolated: true });
  } catch (error) {
    (context.log ?? ((message: string) => console.warn(message)))(`[Profiles] Pane couldn't write ${plugin}'s fork index in ${gitDir} (${reasonOf(error)}); it tries again at the next start.`);
  }
}
