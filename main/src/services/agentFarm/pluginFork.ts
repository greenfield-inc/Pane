import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { pluginOwner, sourceLabel, type PluginManagement, type PluginSource } from '../../../../shared/types/pluginManagement';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { bundledAgentFarmProcess, clearInstallMarker, installMarkerPath, installedState, runAgentFarm, type AgentFarmRunner, type BundledAgentFarm } from './bundledAgentFarm';
import { EXACT_BYTES, FORK_REF_FORMAT, forkGitDir, runGit, stripManifestChecksums, setChecksumsFilter, type GitRunner } from './pluginManagement';
import { pluginFiles } from './profileEditor';

/**
 * A plugin you manage, as a fork (T-164 rev 2, P-2, P-14): its Git history in
 * `<PANE_DIR>/agent-farm/forks/<plugin>.git` with the installed plugin folder as the work tree, every
 * save a commit, and the way back to the source. Forking keeps the files exactly as they were
 * installed in one commit, under `refs/pane/installed`, so going back puts those bytes back without
 * the network; a fork Pane made from your edits on its first run (Phase 1) has no such commit and
 * goes back through the source itself. Nothing here touches sync.json: callers record the change.
 */

/** The error code of a change refused because someone else's plugin manages the files (T-164 P-14). */
export const PROFILE_MANAGED_BY_PLUGIN = 'PROFILE_MANAGED_BY_PLUGIN';

/** The fork's commit of the files exactly as they were installed from the source, which Return puts back. */
export const INSTALLED_REF = 'refs/pane/installed';

/**
 * The plugin's Agent Farm receipt as it was when `refs/pane/installed` was made, byte for byte, as a
 * blob: Return puts it back with those files, here or on a computer the Return reaches (review SF-4).
 */
const INSTALLED_RECEIPT_REF = 'refs/pane/installed-receipt';

const FETCH_TIMEOUT_MS = 60_000;

export interface PluginForkContext {
  configRoot: string;
  git?: GitRunner;
  bundle?: BundledAgentFarm | null;
  run?: AgentFarmRunner;
  log?: (message: string) => void;
  /** Runs work that sets the plugin aside and installs a new copy, with Profiles' list reads held off meanwhile (ProfileSyncHost.replacing). */
  replacing?: <T>(work: () => Promise<T>) => Promise<T>;
}

export function pluginRoot(configRoot: string, plugin: string): string {
  return path.join(configRoot, 'plugins', plugin);
}

function receiptPath(configRoot: string, plugin: string): string {
  return path.join(configRoot, '.plugins', `${plugin}.json`);
}

/** Keeps the plugin's receipt now as `refs/pane/installed-receipt`, beside the installed commit. */
async function keepReceipt(run: (args: string[]) => Promise<string>, configRoot: string, plugin: string): Promise<void> {
  const receipt = receiptPath(configRoot, plugin);
  if (!await present(receipt)) {
    await run(['update-ref', '-d', INSTALLED_RECEIPT_REF]).catch(() => undefined);
    return;
  }
  const blob = (await run(['hash-object', '-w', '--no-filters', receipt])).trim();
  await run(['update-ref', INSTALLED_RECEIPT_REF, blob]);
}

export async function present(file: string): Promise<boolean> {
  return fs.lstat(file).then(() => true, () => false);
}

/**
 * Git on a fork's repository, with the plugin folder as its work tree and none of the person's own Git config.
 * It runs from the config root, never inside the plugin folder: on Windows a running process's working
 * directory can't be moved or removed, which would block sync replacing the plugin (EBUSY).
 */
function forkGit(context: PluginForkContext, gitDir: string, plugin: string, index?: string) {
  const git = context.git ?? runGit;
  const root = pluginRoot(context.configRoot, plugin);
  return (args: string[]) => git(['--git-dir', gitDir, '--work-tree', root, '-c', 'commit.gpgsign=false', ...args], { cwd: context.configRoot, isolated: true, index });
}

/** The paths to stage: the plugin's files now, and the ones the fork tracks (so a removed file is staged as removed). */
async function stagedPaths(run: (args: string[]) => Promise<string>, root: string): Promise<string[]> {
  const tracked = (await run(['ls-files', '-z']).catch(() => '')).split('\0').filter(Boolean);
  return [...new Set([...await pluginFiles(root), ...tracked])].sort();
}

/**
 * Commits what changed among `paths` (all the plugin's files when absent); returns whether it made a
 * commit, and throws when Git fails. Each commit is staged in a private index read from the last
 * commit and removed after, so whatever a failed commit staged never reaches the next one, even
 * when Git couldn't clear it (review MF-2, round 2 MF-1). The fork's own index then follows the
 * commit, for `git status`; no commit reads it.
 */
export async function commitChanges(context: PluginForkContext, plugin: string, message: string, paths?: string[]): Promise<boolean> {
  const gitDir = forkGitDir(context.configRoot, plugin);
  if (!await present(gitDir)) return false;
  const index = path.join(gitDir, `pane-index-${randomBytes(4).toString('hex')}`);
  const staging = forkGit(context, gitDir, plugin, index);
  const root = pluginRoot(context.configRoot, plugin);
  try {
    await staging(['read-tree', 'HEAD']);
    const staged = paths ?? await stagedPaths(staging, root);
    if (!staged.length) return false;
    await staging(['add', '-A', '--', ...staged]);
    // Nothing staged: nothing to keep.
    if (!(await staging(['diff', '--cached', '--name-only'])).trim()) return false;
    await staging(['commit', '-q', '--no-verify', '-m', message]);
    await forkGit(context, gitDir, plugin)(['read-tree', 'HEAD']).catch(() => undefined);
    return true;
  } finally {
    await fs.rm(index, { force: true }).catch(() => undefined);
  }
}

/** A history write that failed, as the error a save, a sync or Go back reports. */
function historyFailed(plugin: string, context: PluginForkContext, reason: string, what: string, next: string): PaneError {
  return new PaneError('PROFILE_HISTORY_FAILED', `${what}: Pane couldn't add it to ${plugin}'s history in ${forkGitDir(context.configRoot, plugin)} (${reason}).`, next);
}

/**
 * Starts a fork's history from the plugin's installed files, kept byte for byte as one commit that
 * `refs/pane/installed` names, and returns whether it did. A plugin that was a fork before (forked,
 * then taken back to its source) keeps its history: the installed files are a new commit on top.
 * A new repository is built aside and moved into place, so a failure leaves no half-made fork.
 */
export async function recordInstalled(context: PluginForkContext, plugin: string, message: string): Promise<void> {
  const gitDir = forkGitDir(context.configRoot, plugin);
  const root = pluginRoot(context.configRoot, plugin);
  const git = context.git ?? runGit;
  if (await present(gitDir)) {
    const run = forkGit(context, gitDir, plugin);
    await setChecksumsFilter(gitDir, git);
    await run([...EXACT_BYTES, 'add', '-A', '--', ...await stagedPaths(run, root)]);
    await run(['commit', '-q', '--no-verify', '--allow-empty', '-m', message]);
    await run(['update-ref', INSTALLED_REF, 'HEAD']);
    await keepReceipt(run, context.configRoot, plugin);
    return;
  }
  const build = path.join(context.configRoot, 'forks', `.build-${plugin}-${randomBytes(4).toString('hex')}`);
  const building = path.join(build, 'repo.git');
  try {
    await fs.mkdir(build, { recursive: true });
    await git(['-c', `init.defaultRefFormat=${FORK_REF_FORMAT}`, 'init', '-q', '--initial-branch=main', '--bare', building], { isolated: true });
    await git(['--git-dir', building, 'config', 'core.bare', 'false'], { isolated: true });
    await git(['--git-dir', building, 'config', 'core.worktree', root], { isolated: true });
    await setChecksumsFilter(building, git);
    const run = forkGit(context, building, plugin);
    await run([...EXACT_BYTES, 'add', '-A', '--', ...await pluginFiles(root)]);
    await run(['commit', '-q', '--no-verify', '--allow-empty', '-m', message]);
    await run(['update-ref', INSTALLED_REF, 'HEAD']);
    await keepReceipt(run, context.configRoot, plugin);
    await fs.rename(building, gitDir);
  } finally {
    await fs.rm(build, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** What a fork's first commit says: the plugin, its version and where it was installed from. */
export function installedMessage(plugin: string, management: PluginManagement, version: string, bundled: boolean): string {
  const from = bundled ? 'Pane' : sourceLabel(management.source);
  const commit = management.source && 'commit' in management.source ? ` (${management.source.commit.slice(0, 7)})` : '';
  return `${plugin}${version ? ` ${version}` : ''} as installed${from ? ` from ${from}` : ''}${commit}`;
}

/**
 * Fork to edit (P-14): the plugin's files as installed become the fork's first commit, then the
 * pack's checksums leave plugin.yaml as its second, so an edited file still passes `plugin validate`
 * (P-2). The plugin's other files don't change.
 */
export async function forkPlugin(context: PluginForkContext, plugin: string, management: PluginManagement, version: string, bundled: boolean): Promise<void> {
  await recordInstalled(context, plugin, installedMessage(plugin, management, version, bundled));
  // The same bytes the fork's clean filter reads (Phase 1 F1), so `git status` there shows only your edits.
  const manifest = path.join(pluginRoot(context.configRoot, plugin), 'plugin.yaml');
  const text = await fs.readFile(manifest, 'utf8').catch(() => undefined);
  if (text !== undefined && stripManifestChecksums(text) !== text) await fs.writeFile(manifest, stripManifestChecksums(text));
  await commitChanges(context, plugin, `Fork ${plugin}: plugin.yaml without the pack's checksums, so your edits validate`, ['plugin.yaml']);
}

/**
 * One save in a fork, as one commit of the files it changed (P-2); a fork without a history yet is
 * left alone. Throws when the commit fails, so the save puts its files back (review MF-2).
 */
export async function commitSave(context: PluginForkContext, plugin: string, files: string[]): Promise<void> {
  try {
    await commitChanges(context, plugin, files.length === 1 ? `Edit ${files[0]}` : `Edit ${files.join(', ')}`, files);
  } catch (error) {
    throw historyFailed(plugin, context, reasonOf(error), `${plugin} wasn't saved`, 'Check that the folder can be written, then save again. Nothing was changed.');
  }
}

/**
 * A save that arrived from another computer, as one commit of every change since the fork's last
 * one (P-2). Returns how to take that commit back when the save is rolled back, so it lands only
 * with the save; throws when Git fails, so sync keeps your copy and tries again (review MF-2).
 */
export async function commitSynced(context: PluginForkContext, plugin: string, message: string): Promise<(() => Promise<void>) | undefined> {
  const gitDir = forkGitDir(context.configRoot, plugin);
  if (!await present(gitDir)) return undefined;
  const run = forkGit(context, gitDir, plugin);
  try {
    const before = (await run(['rev-parse', '--verify', 'HEAD'])).trim();
    if (!await commitChanges(context, plugin, message)) return undefined;
    // Back to the commit before, index too; the work tree is the rollback's.
    return async () => { await run(['reset', '-q', before]); };
  } catch (error) {
    throw historyFailed(plugin, context, reasonOf(error), `${plugin} from your other computer wasn't installed`, 'Check that the folder can be written; the next sync tries again. Your copy was kept.');
  }
}

/** Whether a fork has the installed commit Return puts back without the network. */
export async function hasInstalledCommit(context: PluginForkContext, plugin: string): Promise<boolean> {
  const gitDir = forkGitDir(context.configRoot, plugin);
  return await exists(gitDir) && await readRef(context, plugin, INSTALLED_REF) !== undefined;
}

/**
 * A fork's ref, read exactly: undefined only when neither a loose ref file nor a packed-refs line
 * names it. A ref file Git can't read throws, where Git itself may warn, print nothing and succeed,
 * which would read as absent (review round 4 SF-2).
 */
async function readRef(context: PluginForkContext, plugin: string, name: string): Promise<string | undefined> {
  const gitDir = forkGitDir(context.configRoot, plugin);
  const notFound = (error: Error) => { if (decodeOptionalBoundary(error, errorCodeSchema)?.code === 'ENOENT') return undefined; throw error; };
  const loose = await fs.readFile(path.join(gitDir, ...name.split('/')), 'utf8').catch(notFound);
  if (loose !== undefined) return (await forkGit(context, gitDir, plugin)(['rev-parse', '--verify', name])).trim();
  const packed = await fs.readFile(path.join(gitDir, 'packed-refs'), 'utf8').catch(notFound);
  return packed?.split('\n').find(line => line.endsWith(` ${name}`))?.split(' ')[0];
}

/**
 * Puts the installed commit's files in the plugin folder, byte for byte, and its receipt beside
 * them when the fork kept it; files the fork tracks that the commit doesn't have go. Works on an
 * empty folder too (a synced Go back sets the plugin aside first).
 */
export async function restoreInstalled(context: PluginForkContext, plugin: string): Promise<void> {
  const run = forkGit(context, forkGitDir(context.configRoot, plugin), plugin);
  await fs.mkdir(pluginRoot(context.configRoot, plugin), { recursive: true });
  await run([...EXACT_BYTES, 'read-tree', '-u', '--reset', INSTALLED_REF]);
  // Every file, including one the index already listed but the folder doesn't have.
  await run([...EXACT_BYTES, 'checkout-index', '-a', '-f']);
  const receipt = await run(['cat-file', 'blob', INSTALLED_RECEIPT_REF]).catch(() => undefined);
  if (receipt !== undefined) {
    await fs.mkdir(path.dirname(receiptPath(context.configRoot, plugin)), { recursive: true });
    await fs.writeFile(receiptPath(context.configRoot, plugin), receipt);
  }
}

/** The fork's index back at its last commit, after a restore that isn't kept (the folder is the caller's). */
export async function resetForkIndex(context: PluginForkContext, plugin: string): Promise<void> {
  await forkGit(context, forkGitDir(context.configRoot, plugin), plugin)(['read-tree', '--reset', 'HEAD']);
}

/** Whether the plugin's files match its Agent Farm receipt: exactly what its source installed. */
export async function matchesReceipt(configRoot: string, plugin: string): Promise<boolean> {
  const state = await installedState(configRoot, plugin);
  return !!state && state !== 'edited' && !('unreadable' in state);
}

/**
 * Go back to the original (P-14, Return to managed by <owner>): puts the files the source installed
 * back in place, byte for byte, and keeps your edits in the fork's history with a commit on top.
 * Pane's own plugin comes from Pane's bundle; any other from the fork's own installed commit when
 * it has one (no network), else from the source's commit, fetched and packed again.
 *
 * One transaction (review round 3): the source is fetched and packed first, with nothing live
 * changed. Then, with Profiles' list reads held off, Pane reads the fork's HEAD and refs and
 * whether the plugin and its receipt exist (anything but "not found" stops it, nothing changed),
 * moves the plugin and its receipt aside, puts the source's copy in place, checks it against the
 * receipt and writes the history. Your copy stays aside until all of that has succeeded. A failure
 * puts back the fork's HEAD, index and refs, then the receipt, then the plugin folder last, so if
 * any of that fails the folder is still aside and the error names where.
 */
export async function returnToSource(context: PluginForkContext, plugin: string, management: PluginManagement, bundled: boolean, reinstallBundled: () => Promise<void>): Promise<void> {
  // Go back reads a fork's refs as files: a fork kept any other way is refused, nothing changed (review round 5).
  // Read from its config file itself: Git won't open a repository whose ref storage it can't use.
  const storage = await (context.git ?? runGit)(['config', '--file', path.join(forkGitDir(context.configRoot, plugin), 'config'), '--get', 'extensions.refStorage'], { cwd: context.configRoot, isolated: true }).then(out => out.trim(), () => '');
  if (storage && storage !== FORK_REF_FORMAT) {
    throw new PaneError('PROFILE_RETURN_FAILED', `${plugin}'s history in ${forkGitDir(context.configRoot, plugin)} keeps its refs as ${storage}, which Go back doesn't read. Nothing was changed.`, `Convert it with "git --git-dir ${forkGitDir(context.configRoot, plugin)} refs migrate --ref-format=files", then try again.`);
  }
  // Saves since the last commit (an edit outside Pane) are kept in the history first; when they
  // can't be, nothing goes back (review MF-2).
  try { await commitChanges(context, plugin, `Your changes to ${plugin} before going back to the original`); }
  catch (error) {
    throw historyFailed(plugin, context, reasonOf(error), `${plugin} didn't go back: your latest changes would have been lost`, 'Check that the folder can be written, then try again. Your copy is as it was.');
  }
  const installed = await hasInstalledCommit(context, plugin).catch((error: Error) => {
    throw new PaneError('PROFILE_RETURN_FAILED', `Pane couldn't read ${plugin}'s history to go back (${reasonOf(error)}). Nothing was changed.`, 'Check that its history folder can be read, then try again.');
  });
  const source = management.source && 'repository' in management.source ? management.source : undefined;
  if (!bundled && !installed && !source) {
    throw new PaneError('PROFILE_NO_SOURCE', `${plugin} has no source to go back to: it was made in Pane or installed from a folder, so it's yours.`, 'Keep editing it, or uninstall it from Profiles.');
  }
  const drafts = path.join(context.configRoot, 'drafts');
  const work = path.join(drafts, `.return-${plugin}-${randomBytes(4).toString('hex')}`);
  try {
    // The network stays outside the gate: list reads go on while the source is fetched.
    const packed = !bundled && !installed && source ? await packFromSource(context, plugin, source, work) : undefined;
    const route: ReturnRoute = bundled ? { kind: 'bundled', reinstall: reinstallBundled } : packed ? { kind: 'pack', packed } : { kind: 'installed', work };
    await (context.replacing ? context.replacing(() => returnLive(context, plugin, management, bundled, route)) : returnLive(context, plugin, management, bundled, route));
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
    await fs.rmdir(drafts).catch(() => undefined);
  }
}

type ReturnRoute = { kind: 'bundled'; reinstall: () => Promise<void> } | { kind: 'pack'; packed: string } | { kind: 'installed'; work: string };

const errorCodeSchema = boundary.object({ code: boundary.string });

/** Whether a file or folder exists: only "not found" means no; any other failure is thrown. */
async function exists(file: string): Promise<boolean> {
  try {
    await fs.lstat(file);
    return true;
  } catch (error) {
    if (decodeOptionalBoundary(error, errorCodeSchema)?.code === 'ENOENT') return false;
    throw error;
  }
}

/** Go back's live part, under the replacement gate: see returnToSource. */
async function returnLive(context: PluginForkContext, plugin: string, management: PluginManagement, bundled: boolean, route: ReturnRoute): Promise<void> {
  const owner = pluginOwner(management, bundled) ?? 'its source';
  const message = `Back to managed by ${owner}: files as ${bundled ? 'Pane ships them' : sourceLabel(management.source) ?? 'the source has them'}`;
  const gitDir = forkGitDir(context.configRoot, plugin);
  const run = forkGit(context, gitDir, plugin);
  const root = pluginRoot(context.configRoot, plugin);
  const receipt = receiptPath(context.configRoot, plugin);
  // Refs read exactly, and the receipt and folder read, not just found: anything Pane can't read
  // stops Go back before it changes anything (review round 3 MF-1, round 4 SF-2).
  const read = async () => {
    const fork = await exists(gitDir);
    const receiptFile = await exists(receipt);
    if (receiptFile) await fs.readFile(receipt);
    const folder = await exists(root);
    if (folder) await fs.readdir(root);
    return {
      head: fork ? (await run(['rev-parse', '--verify', 'HEAD'])).trim() : undefined,
      installed: fork ? await readRef(context, plugin, INSTALLED_REF) : undefined,
      receipt: fork ? await readRef(context, plugin, INSTALLED_RECEIPT_REF) : undefined,
      plugin: folder,
      receiptFile,
    };
  };
  const before = await read().catch((error: Error) => {
    throw new PaneError('PROFILE_RETURN_FAILED', `Pane couldn't read ${plugin}'s current state to keep it while going back (${reasonOf(error)}). Nothing was changed.`, 'Check that the plugin folder, its receipt and its history can be read, then try again.');
  });
  const backup = path.join(context.configRoot, 'drafts', `.previous-${plugin}-${randomBytes(4).toString('hex')}`);
  const aside = { plugin: path.join(backup, 'plugin'), receipt: path.join(backup, 'receipt.json') };
  const moved = { plugin: false, receipt: false };
  try {
    await fs.mkdir(backup, { recursive: true });
    if (before.plugin) { await fs.rename(root, aside.plugin); moved.plugin = true; }
    if (before.receiptFile) { await fs.rename(receipt, aside.receipt); moved.receipt = true; }
    if (route.kind === 'bundled') {
      // Pane's own plugin follows Pane's bundle (Q-2), and its reinstall keeps Pane's own record of it right.
      await route.reinstall();
    } else if (route.kind === 'pack') {
      await installPack(context, plugin, route.packed);
    } else {
      // The installed commit's files, and the receipt kept with them (review SF-4).
      await restoreInstalled(context, plugin);
      // A fork made before Pane kept the receipt, after a save from another computer was installed
      // with its own: install the source's files again, so the receipt is the source's.
      if (!await matchesReceipt(context.configRoot, plugin)) await reinstallInPlace(context, plugin, route.work);
    }
    if (!await matchesReceipt(context.configRoot, plugin)) {
      throw new PaneError('PROFILE_RETURN_FAILED', `Pane couldn't put back ${plugin} as ${owner} installed it: its files don't match the install receipt. Your copy is as it was.`, 'Reinstall the plugin from its source, then try again.');
    }
    if (before.head) {
      try {
        await run([...EXACT_BYTES, 'add', '-A', '--', ...await stagedPaths(run, root)]);
        await run(['commit', '-q', '--no-verify', '--allow-empty', '-m', message]);
        await run(['update-ref', INSTALLED_REF, 'HEAD']);
        await keepReceipt(run, context.configRoot, plugin);
      } catch (error) {
        throw historyFailed(plugin, context, reasonOf(error), `${plugin} didn't go back`, 'Check that the folder can be written, then try again. Your copy is as it was.');
      }
    }
  } catch (error) {
    try {
      // History first, while the folder is still aside: HEAD, index and refs as they were. Git
      // needs its work tree to exist, so the folder is made if the attempt left none.
      if (before.head) {
        await fs.mkdir(root, { recursive: true });
        await run(['update-ref', 'HEAD', before.head]);
        await run(['read-tree', '--reset', before.head]);
        for (const [name, value] of [[INSTALLED_REF, before.installed], [INSTALLED_RECEIPT_REF, before.receipt]] as const) {
          await run(value ? ['update-ref', name, value] : ['update-ref', '-d', name]);
        }
      }
      // An install marker naming the plugin (greenfield's reinstall writes one) would make the next
      // start remove the live folder as Pane's half-install: it goes before your folder comes back,
      // and if it can't, your folder stays aside (review round 4 MF-1).
      await clearInstallMarker(context.configRoot, plugin);
      // A live path is removed only when it is this attempt's: yours was moved aside, or wasn't
      // there. One that never moved (its move failed) is yours and stays.
      if (moved.receipt || !before.receiptFile) await fs.rm(receipt, { force: true });
      if (moved.receipt) await fs.rename(aside.receipt, receipt);
      if (moved.plugin || !before.plugin) await fs.rm(root, { recursive: true, force: true });
      // The folder last: until it is back, it is in the backup the error names.
      if (moved.plugin) await fs.rename(aside.plugin, root);
    } catch (rollback) {
      // Recovery keeps the backup and clears the install marker before anything goes back to the
      // live paths: with the marker there, the next start removes the live folder (review round 5).
      throw new PaneError('PROFILE_RETURN_ROLLBACK', `${plugin} didn't go back (${reasonOf(error)}), and putting your copy back failed too (${reasonOf(rollback)}). Your copy is kept in ${backup}.`, `Keep ${backup} as it is. Quit Pane and delete ${installMarkerPath(context.configRoot)} if it is there; only then copy ${aside.plugin} to ${root}${moved.receipt ? ` and ${aside.receipt} to ${receipt}` : ''}, and start Pane.`);
    }
    await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined);
    if (error instanceof PaneError) throw error;
    const reason = decodeOptionalBoundary(error, stderrSchema)?.stderr.trim().split('\n').at(-1) || reasonOf(error);
    throw new PaneError('PROFILE_RETURN_FAILED', `Pane couldn't put back ${plugin} as ${owner} installed it: ${reason}. Your copy is as it was.`, 'Try again; if it keeps failing, restart Pane.');
  }
  await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined);
}

export const stderrSchema = boundary.object({ stderr: boundary.string });

/**
 * A fork's source, fetched at its commit (your Git credentials apply, a prompt never waits) and
 * packed with Agent Farm as it was packed to install, in `work`. Nothing live changes.
 */
async function packFromSource(context: PluginForkContext, plugin: string, source: Extract<PluginSource, { repository: string }>, work: string): Promise<string> {
  const git = context.git ?? runGit;
  const bundle = context.bundle;
  if (!bundle) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm, so it can\'t put a plugin back from its source.', 'Reinstall Pane from runpane.com.');
  const checkout = path.join(work, 'checkout');
  const packed = path.join(work, 'pack');
  await fs.mkdir(checkout, { recursive: true });
  try {
    await git(['init', '-q', checkout], { isolated: true });
    await git(['-C', checkout, 'fetch', '-q', '--depth', '1', '--no-tags', source.repository, source.commit], { isolated: false, timeoutMs: FETCH_TIMEOUT_MS });
    await git(['-C', checkout, '-c', 'advice.detachedHead=false', 'checkout', '-q', 'FETCH_HEAD'], { isolated: true });
    await git(['-C', checkout, 'remote', 'add', 'origin', source.repository], { isolated: true });
  } catch (error) {
    throw new PaneError('PROFILE_SOURCE_UNREACHABLE', `Pane couldn't fetch ${plugin}'s source (${sourceLabel(source)} at ${source.commit.slice(0, 7)}): ${reasonOf(error)}. Your copy is as it was.`, 'Check your connection and that you can open the repository, then try again.');
  }
  const folder = source.path ? path.join(checkout, ...source.path.split('/')) : checkout;
  try {
    await (context.run ?? runAgentFarm)(bundledAgentFarmProcess(bundle, ['plugin', 'pack', folder, packed], context.configRoot));
  } catch (error) {
    if (error instanceof PaneError) throw error;
    const reason = decodeOptionalBoundary(error, stderrSchema)?.stderr.trim().split('\n').at(-1) || reasonOf(error);
    throw new PaneError('PROFILE_RETURN_FAILED', `Agent Farm couldn't pack ${plugin} from its source: ${reason}. Your copy is as it was.`, 'Reinstall the plugin from its source, then try again.');
  }
  return packed;
}

/** `agent-farm plugin install <packed>` into a plugin folder Go back has emptied (yours is aside). */
async function installPack(context: PluginForkContext, plugin: string, packed: string): Promise<void> {
  const bundle = context.bundle;
  if (!bundle) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm, so it can\'t put a plugin back from its source.', 'Reinstall Pane from runpane.com.');
  try {
    await (context.run ?? runAgentFarm)(bundledAgentFarmProcess(bundle, ['plugin', 'install', packed], context.configRoot));
  } catch (error) {
    if (error instanceof PaneError) throw error;
    const reason = decodeOptionalBoundary(error, stderrSchema)?.stderr.trim().split('\n').at(-1) || reasonOf(error);
    throw new PaneError('PROFILE_RETURN_FAILED', `Agent Farm refused ${plugin} from its source: ${reason}. Your copy is as it was.`, 'Reinstall the plugin from its source, then try again.');
  }
}

/** Installs the restored files again with Agent Farm (a pack's plugin.yaml checks them), so the receipt is theirs. */
async function reinstallInPlace(context: PluginForkContext, plugin: string, work: string): Promise<void> {
  const staged = path.join(work, 'reinstall', plugin);
  const root = pluginRoot(context.configRoot, plugin);
  for (const file of await pluginFiles(root)) {
    await fs.mkdir(path.dirname(path.join(staged, file)), { recursive: true });
    await fs.copyFile(path.join(root, file), path.join(staged, file));
  }
  // These are Go back's own files (yours are aside): the install starts clean.
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(receiptPath(context.configRoot, plugin), { force: true });
  await installPack(context, plugin, staged);
}
