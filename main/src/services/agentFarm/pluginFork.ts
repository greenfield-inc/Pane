import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { pluginOwner, sourceLabel, type PluginManagement, type PluginSource } from '../../../../shared/types/pluginManagement';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { bundledAgentFarmProcess, installedState, runAgentFarm, type AgentFarmRunner, type BundledAgentFarm } from './bundledAgentFarm';
import { EXACT_BYTES, forkGitDir, runGit, stripManifestChecksums, setChecksumsFilter, type GitRunner } from './pluginManagement';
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

function pluginRoot(configRoot: string, plugin: string): string {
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

async function present(file: string): Promise<boolean> {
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
async function commitChanges(context: PluginForkContext, plugin: string, message: string, paths?: string[]): Promise<boolean> {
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
    await git(['init', '-q', '--initial-branch=main', '--bare', building], { isolated: true });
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
  return await present(gitDir) && await forkGit(context, gitDir, plugin)(['rev-parse', '--verify', '-q', INSTALLED_REF]).then(() => true, () => false);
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
 * it has one (no network), else from the source's commit, fetched and packed again. Throws, with your files as they were,
 * when none of those can be had or the result doesn't match the receipt.
 */
export async function returnToSource(context: PluginForkContext, plugin: string, management: PluginManagement, bundled: boolean, reinstallBundled: () => Promise<void>): Promise<void> {
  const owner = pluginOwner(management, bundled) ?? 'its source';
  const gitDir = forkGitDir(context.configRoot, plugin);
  const message = `Back to managed by ${owner}: files as ${bundled ? 'Pane ships them' : sourceLabel(management.source) ?? 'the source has them'}`;
  // Saves since the last commit (an edit outside Pane) are kept in the history first; when they
  // can't be, nothing goes back (review MF-2).
  try { await commitChanges(context, plugin, `Your changes to ${plugin} before going back to the original`); }
  catch (error) {
    throw historyFailed(plugin, context, reasonOf(error), `${plugin} didn't go back: your latest changes would have been lost`, 'Check that the folder can be written, then try again. Your copy is as it was.');
  }
  const installed = await hasInstalledCommit(context, plugin);
  const source = management.source && 'repository' in management.source ? management.source : undefined;
  if (!bundled && !installed && !source) {
    throw new PaneError('PROFILE_NO_SOURCE', `${plugin} has no source to go back to: it was made in Pane or installed from a folder, so it's yours.`, 'Keep editing it, or uninstall it from Profiles.');
  }
  const run = forkGit(context, gitDir, plugin);
  // Your copy as it is now, kept until Go back is finished (review round 2 SF-3): the fork's commit
  // and refs, and the receipt's bytes. Any failure puts all of them back, never against a HEAD or
  // ref Go back itself moved.
  const ref = (name: string) => run(['rev-parse', '--verify', '-q', name]).then(out => out.trim(), () => undefined);
  const before = await present(gitDir) ? { head: await ref('HEAD'), installed: await ref(INSTALLED_REF), receipt: await ref(INSTALLED_RECEIPT_REF) } : undefined;
  const receipt = receiptPath(context.configRoot, plugin);
  const receiptBefore = await fs.readFile(receipt).catch(() => undefined);
  // The fork keeps plugin.yaml through its checksums filter, so its commit may lack the checksums
  // the live file has: the live bytes are kept too.
  const manifest = path.join(pluginRoot(context.configRoot, plugin), 'plugin.yaml');
  const manifestBefore = await fs.readFile(manifest).catch(() => undefined);
  const undo = async () => {
    if (before?.head) {
      await run(['update-ref', 'HEAD', before.head]).catch(() => undefined);
      await run([...EXACT_BYTES, 'read-tree', '-u', '--reset', before.head]).catch(() => undefined);
      if (manifestBefore !== undefined) await fs.writeFile(manifest, manifestBefore).catch(() => undefined);
      for (const [name, value] of [[INSTALLED_REF, before.installed], [INSTALLED_RECEIPT_REF, before.receipt]] as const) {
        await run(value ? ['update-ref', name, value] : ['update-ref', '-d', name]).catch(() => undefined);
      }
    }
    if (receiptBefore !== undefined) await fs.writeFile(receipt, receiptBefore).catch(() => undefined);
    else await fs.rm(receipt, { force: true }).catch(() => undefined);
  };
  try {
    if (bundled) {
      // Pane's own plugin follows Pane's bundle (Q-2), and its reinstall keeps Pane's own record of it right.
      await reinstallBundled();
    } else if (installed) {
      // The installed commit's files, and the receipt kept with them (review SF-4).
      await restoreInstalled(context, plugin);
      // A fork made before Pane kept the receipt, after a save from another computer was installed
      // with its own: install the source's files again, so the receipt is the source's.
      if (!await matchesReceipt(context.configRoot, plugin)) await reinstallInPlace(context, plugin);
    } else if (source) {
      await installFromSource(context, plugin, source);
    }
    if (!await matchesReceipt(context.configRoot, plugin)) {
      throw new PaneError('PROFILE_RETURN_FAILED', `Pane couldn't put back ${plugin} as ${owner} installed it: its files don't match the install receipt. Your copy is as it was.`, 'Reinstall the plugin from its source, then try again.');
    }
    if (before) {
      try {
        await run([...EXACT_BYTES, 'add', '-A', '--', ...await stagedPaths(run, pluginRoot(context.configRoot, plugin))]);
        await run(['commit', '-q', '--no-verify', '--allow-empty', '-m', message]);
        await run(['update-ref', INSTALLED_REF, 'HEAD']);
        await keepReceipt(run, context.configRoot, plugin);
      } catch (error) {
        throw historyFailed(plugin, context, reasonOf(error), `${plugin} didn't go back`, 'Check that the folder can be written, then try again. Your copy is as it was.');
      }
    }
  } catch (error) {
    await undo();
    if (error instanceof PaneError) throw error;
    throw new PaneError('PROFILE_RETURN_FAILED', `Pane couldn't put back ${plugin} as ${owner} installed it: ${reasonOf(error)}. Your copy is as it was.`, 'Try again; if it keeps failing, restart Pane.');
  }
}

const stderrSchema = boundary.object({ stderr: boundary.string });

/**
 * Puts a fork's source back from the source itself: fetches its commit (your Git credentials apply,
 * a prompt never waits), packs the plugin's folder with Agent Farm as it was packed to install, and
 * installs that pack with the fork and its receipt set aside, put back when anything fails.
 */
async function installFromSource(context: PluginForkContext, plugin: string, source: Extract<PluginSource, { repository: string }>): Promise<void> {
  const git = context.git ?? runGit;
  const bundle = context.bundle;
  if (!bundle) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm, so it can\'t put a plugin back from its source.', 'Reinstall Pane from runpane.com.');
  const run = context.run ?? runAgentFarm;
  const work = path.join(context.configRoot, 'drafts', `.return-${plugin}-${randomBytes(4).toString('hex')}`);
  const checkout = path.join(work, 'checkout');
  const packed = path.join(work, 'pack');
  try {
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
      await run(bundledAgentFarmProcess(bundle, ['plugin', 'pack', folder, packed], context.configRoot));
    } catch (error) {
      if (error instanceof PaneError) throw error;
      const reason = decodeOptionalBoundary(error, stderrSchema)?.stderr.trim().split('\n').at(-1) || reasonOf(error);
      throw new PaneError('PROFILE_RETURN_FAILED', `Agent Farm couldn't pack ${plugin} from its source: ${reason}. Your copy is as it was.`, 'Reinstall the plugin from its source, then try again.');
    }
    await installSetAside(context, plugin, packed);
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
    await fs.rmdir(path.join(context.configRoot, 'drafts')).catch(() => undefined);
  }
}

/** Installs the plugin's own files again with Agent Farm (a pack's plugin.yaml checks them), so its receipt is theirs. */
async function reinstallInPlace(context: PluginForkContext, plugin: string): Promise<void> {
  const work = path.join(context.configRoot, 'drafts', `.return-${plugin}-${randomBytes(4).toString('hex')}`);
  const staged = path.join(work, 'pack', plugin);
  const root = pluginRoot(context.configRoot, plugin);
  try {
    for (const file of await pluginFiles(root)) {
      await fs.mkdir(path.dirname(path.join(staged, file)), { recursive: true });
      await fs.copyFile(path.join(root, file), path.join(staged, file));
    }
    await installSetAside(context, plugin, staged);
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
    await fs.rmdir(path.join(context.configRoot, 'drafts')).catch(() => undefined);
  }
}

/**
 * `agent-farm plugin install <packed>` with the plugin and its receipt set aside first, so the
 * install starts clean (an edited file would make Agent Farm refuse it), and put back on failure.
 * Both moves are inside that rollback (review MF-3): a receipt that can't be moved puts the plugin
 * back. The copy set aside lives in its own folder in drafts/, never the caller's `work` (which is
 * removed); if even putting it back fails, it stays there and the error names it, as sync does.
 */
async function installSetAside(context: PluginForkContext, plugin: string, packed: string): Promise<void> {
  return context.replacing ? context.replacing(() => installSetAsideNow(context, plugin, packed)) : installSetAsideNow(context, plugin, packed);
}

async function installSetAsideNow(context: PluginForkContext, plugin: string, packed: string): Promise<void> {
  const bundle = context.bundle;
  if (!bundle) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm, so it can\'t put a plugin back from its source.', 'Reinstall Pane from runpane.com.');
  const root = pluginRoot(context.configRoot, plugin);
  const receipt = receiptPath(context.configRoot, plugin);
  const backup = path.join(context.configRoot, 'drafts', `.previous-${plugin}-${randomBytes(4).toString('hex')}`);
  const aside = { plugin: path.join(backup, 'plugin'), receipt: path.join(backup, 'receipt.json') };
  const moved = { plugin: false, receipt: false };
  let setAside = false;
  try {
    await fs.mkdir(backup, { recursive: true });
    if (await present(root)) { await fs.rename(root, aside.plugin); moved.plugin = true; }
    if (await present(receipt)) { await fs.rename(receipt, aside.receipt); moved.receipt = true; }
    setAside = true;
    await (context.run ?? runAgentFarm)(bundledAgentFarmProcess(bundle, ['plugin', 'install', packed], context.configRoot));
  } catch (error) {
    try {
      // Everything live was set aside before the install, so what is there now is the install's.
      if (setAside) {
        await fs.rm(root, { recursive: true, force: true });
        await fs.rm(receipt, { force: true });
      }
      if (moved.plugin) await fs.rename(aside.plugin, root);
      if (moved.receipt) await fs.rename(aside.receipt, receipt);
    } catch (rollback) {
      throw new PaneError('PROFILE_RETURN_ROLLBACK', `${plugin} didn't go back (${reasonOf(error)}), and putting your copy back failed too (${reasonOf(rollback)}). Your copy is kept in ${backup}.`, `Move ${aside.plugin} back to ${root}, then restart Pane.`);
    }
    await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined);
    if (error instanceof PaneError) throw error;
    if (!setAside) throw new PaneError('PROFILE_RETURN_FAILED', `Pane couldn't set ${plugin} aside to put back its source: ${reasonOf(error)}. Your copy is as it was.`, 'Close any program using the plugin\'s files, then try again.');
    const reason = decodeOptionalBoundary(error, stderrSchema)?.stderr.trim().split('\n').at(-1) || reasonOf(error);
    throw new PaneError('PROFILE_RETURN_FAILED', `Agent Farm refused ${plugin} from its source: ${reason}. Your copy is as it was.`, 'Reinstall the plugin from its source, then try again.');
  }
  await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined);
}
