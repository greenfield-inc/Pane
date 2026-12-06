import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { promisify } from 'util';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { repositoryName, type PluginManagement } from '../../../../shared/types/pluginManagement';
import type { PluginProposal, PluginProposalFile, PluginProposeRequest, PluginProposeResult } from '../../../../shared/types/pluginPull';
import { decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { windowsProgramToStart } from '../../utils/windowsProgram';
import { stderrSchema } from './pluginFork';
import { forkRepository, yourChanges, type PluginPullContext } from './pluginPull';
import { runGit } from './pluginManagement';

/**
 * Propose changes (T-164 rev 2, P-14, sheet R10): a pull request to a fork's source with the
 * changes you choose, run only when you press it. One call drives gh: it checks the sign-in, makes
 * your GitHub copy of the source if you have none, branches from the source's newest commit, puts
 * your changes under the plugin's folder there, pushes, and opens the pull request. Signed out (or
 * without gh), it saves a patch and opens GitHub's compare page instead. Your copy in Pane, its
 * history and its HEAD never change.
 */

const execFileAsync = promisify(execFile);
const GH_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 120_000;
/** Pane's own plugin is proposed to Agent Farm's repository, in its folder there (Q-2, Phase 0). */
const BUNDLED_REPOSITORY = { owner: 'greenfield-inc', repo: 'agent-farm' };

/** Runs gh and returns its stdout; tests pass a fake GitHub. */
export type GhRunner = (args: string[]) => Promise<string>;

const runGh: GhRunner = async args => {
  const { stdout } = await execFileAsync(windowsProgramToStart('gh'), args, {
    timeout: GH_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' },
  });
  return stdout;
};

export interface PluginProposeContext extends PluginPullContext {
  gh?: GhRunner;
  /** The Git URL of a GitHub repository (`owner/repo`); a sandbox points it at local repositories. */
  githubRemote?: (fullName: string) => string;
  /** Where a patch is saved when you're signed out. */
  patchDir: string;
  /** Opens a page in the person's browser. */
  openUrl: (url: string) => Promise<void>;
  /** Waits between pushes to a GitHub copy that's still being made. */
  delay?: (ms: number) => Promise<void>;
}

function remoteOf(context: PluginProposeContext, fullName: string): string {
  return context.githubRemote?.(fullName) ?? `https://github.com/${fullName}.git`;
}

/** Where a fork's changes are proposed: a GitHub repository and the plugin's folder in it ('' at the top). */
interface ProposeTarget {
  owner: string;
  repo: string;
  path: string;
}

function targetOf(plugin: string, management: PluginManagement, bundled: boolean): ProposeTarget {
  if (management.managedBy !== 'me') throw new PaneError('PROFILE_NOT_A_FORK', `${plugin} is managed by its source, so there's nothing of yours to propose.`, 'Fork it to edit, then propose your changes.');
  if (bundled) return { ...BUNDLED_REPOSITORY, path: `plugins/${plugin}` };
  const source = management.source;
  if (!source || !('repository' in source)) throw new PaneError('PROFILE_NO_SOURCE', `${plugin} has no source to propose changes to: it was made in Pane or installed from a folder.`, 'Share its files another way.');
  const name = repositoryName(source.repository);
  // github.com URLs, and a bare owner/repo, which means GitHub.
  if (!name || !(/github\.com[/:]/i.test(source.repository) || /^[^/:]+\/[^/:]+$/.test(source.repository))) {
    throw new PaneError('PROFILE_PROPOSE_NOT_GITHUB', `${plugin}'s source (${source.repository}) isn't on GitHub, so Pane can't open a pull request to it.`, 'Send your changes to its author another way.');
  }
  return { ...name, path: source.path ?? '' };
}

/** gh's signed-in account on github.com, or undefined when gh is missing or signed out. */
async function signedInAccount(gh: GhRunner): Promise<string | undefined> {
  try {
    await gh(['auth', 'status', '--hostname', 'github.com']);
    return (await gh(['api', 'user', '--jq', '.login'])).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Your changed files since your copy's base, with line counts. */
async function changedFiles(context: PluginProposeContext, plugin: string, base: string, yours: string): Promise<PluginProposalFile[]> {
  const repo = forkRepository(context, plugin);
  const status = new Map<string, string>();
  const names = (await repo(['diff-tree', '-r', '--name-status', '-z', '--no-renames', base, yours])).split('\0').filter(Boolean);
  for (let index = 0; index + 1 < names.length; index += 2) status.set(names[index + 1], names[index]);
  const files: PluginProposalFile[] = [];
  for (const line of (await repo(['diff-tree', '-r', '--numstat', '-z', '--no-renames', base, yours])).split('\0').filter(Boolean)) {
    const [added = '0', removed = '0', ...rest] = line.split('\t');
    const file = rest.join('\t');
    const letter = status.get(file);
    files.push({ path: file, added: Number.parseInt(added, 10) || 0, removed: Number.parseInt(removed, 10) || 0, status: letter === 'A' ? 'added' : letter === 'D' ? 'removed' : 'modified' });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** The sheet's prefill (R10): the target, your changed files, the sign-in, and a title and description from the changes. */
export async function proposal(context: PluginProposeContext, plugin: string, management: PluginManagement, bundled: boolean): Promise<PluginProposal> {
  const target = targetOf(plugin, management, bundled);
  const { base, yours } = await yourChanges(context, plugin, management, bundled);
  const files = await changedFiles(context, plugin, base, yours);
  const account = await signedInAccount(context.gh ?? runGh);
  const title = files.length === 1 ? `${plugin}: update ${files[0].path}` : `${plugin}: update ${files.length} files`;
  const body = [
    `Changes to ${plugin} made in Pane.`,
    '',
    ...files.map(file => `- ${file.path} (${file.status === 'added' ? 'new, ' : file.status === 'removed' ? 'removed, ' : ''}+${file.added} −${file.removed})`),
  ].join('\n');
  const result: PluginProposal = { plugin, repository: `${target.owner}/${target.repo}`, path: target.path, files, signedIn: !!account, title, body };
  if (account) result.account = account;
  return result;
}

/** Your diff of the chosen files, with paths under the plugin's folder in the source. */
async function patchOf(context: PluginProposeContext, plugin: string, base: string, yours: string, folder: string, files: string[]): Promise<string> {
  const repo = forkRepository(context, plugin);
  const prefix = folder ? `${folder.replace(/\/+$/, '')}/` : '';
  return repo(['diff', '--binary', '--full-index', '--no-color', '--no-ext-diff', '--no-renames', `--src-prefix=a/${prefix}`, `--dst-prefix=b/${prefix}`, base, yours, '--', ...files]);
}

function branchName(plugin: string, now: number): string {
  return `pane/${plugin}-${new Date(now).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}`;
}

/**
 * Propose changes: a pull request with the chosen files when gh is signed in, else a patch saved
 * in `patchDir` and the compare page opened. Never touches your copy.
 */
export async function propose(context: PluginProposeContext, plugin: string, management: PluginManagement, bundled: boolean, request: PluginProposeRequest): Promise<PluginProposeResult> {
  const target = targetOf(plugin, management, bundled);
  const full = `${target.owner}/${target.repo}`;
  const { base, yours } = await yourChanges(context, plugin, management, bundled);
  const available = new Set((await changedFiles(context, plugin, base, yours)).map(file => file.path));
  const unknown = request.files.filter(file => !available.has(file));
  if (!request.files.length || unknown.length) {
    throw new PaneError('PROFILE_PROPOSE_FILES', request.files.length ? `${unknown.join(', ')} ${unknown.length === 1 ? 'isn\'t a file' : 'aren\'t files'} you changed in ${plugin}. Nothing was sent.` : 'Choose at least one file to propose. Nothing was sent.', 'Open Propose changes again and pick from its list.');
  }
  const patch = await patchOf(context, plugin, base, yours, target.path, request.files);
  const gh = context.gh ?? runGh;
  const account = await signedInAccount(gh);
  const now = (context.now ?? Date.now)();
  if (!account) {
    await fs.mkdir(context.patchDir, { recursive: true });
    const file = path.join(context.patchDir, `${plugin}-${new Date(now).toISOString().replace(/[:.]/g, '-')}.patch`);
    await fs.writeFile(file, `${request.title}\n\n${request.body ? `${request.body}\n\n` : ''}Apply with: git apply ${path.basename(file)} (at the top of ${full})\n\n${patch}`);
    const compareUrl = `https://github.com/${full}/compare`;
    await context.openUrl(compareUrl).catch(error => (context.log ?? console.warn)(`[Profiles] Pane couldn't open ${compareUrl}: ${reasonOf(error)}`));
    return { kind: 'patch', file, compareUrl };
  }
  return openPullRequest(context, plugin, { ...target, full }, account, patch, request, branchName(plugin, now));
}

async function openPullRequest(context: PluginProposeContext, plugin: string, target: ProposeTarget & { full: string }, account: string, patch: string, request: PluginProposeRequest, branch: string): Promise<PluginProposeResult> {
  const gh = context.gh ?? runGh;
  const git = context.git ?? runGit;
  const ghStep = async (what: string, args: string[]) => {
    try { return (await gh(args)).trim(); }
    catch (error) {
      throw new PaneError('PROFILE_PROPOSE_GITHUB', `GitHub refused to ${what} (${lastLine(decodeOptionalBoundary(error, stderrSchema)?.stderr, reasonOf(error))}). Your copy in Pane didn't change.`, 'Check gh auth status, then try Propose changes again.');
    }
  };
  const defaultBranch = await ghStep(`read ${target.full}`, ['api', `repos/${target.full}`, '--jq', '.default_branch']);
  // Your GitHub copy of the source; GitHub answers with the one you have when it exists. Your own repository needs none.
  const pushTo = account.toLowerCase() === target.owner.toLowerCase()
    ? target.full
    : await ghStep(`make your copy of ${target.full}`, ['api', '-X', 'POST', `repos/${target.full}/forks`, '--jq', '.full_name']);
  const work = path.join(context.configRoot, 'drafts', `.propose-${plugin}-${randomBytes(4).toString('hex')}`);
  try {
    await fs.mkdir(work, { recursive: true });
    const checkout = path.join(work, 'checkout');
    await git(['init', '-q', checkout], { isolated: true });
    const inCheckout = (args: string[], isolated = true, timeoutMs?: number) => git(['-C', checkout, '-c', 'commit.gpgsign=false', ...args], { isolated, timeoutMs });
    try {
      // Your Git config stays in for the network (credentials, proxies); a prompt never waits.
      await inCheckout(['fetch', '-q', '--no-tags', '--depth=1', remoteOf(context, target.full), defaultBranch], false, NETWORK_TIMEOUT_MS);
    } catch (error) {
      throw new PaneError('PROFILE_SOURCE_UNREACHABLE', `Pane couldn't read ${target.full}: ${reasonOf(error)}. Nothing was sent.`, 'Check your connection, then try again.');
    }
    await inCheckout(['checkout', '-q', '-b', branch, 'FETCH_HEAD']);
    const patchFile = path.join(work, 'changes.patch');
    await fs.writeFile(patchFile, patch);
    try {
      await inCheckout(['apply', '--index', '--whitespace=nowarn', patchFile]);
    } catch (error) {
      throw new PaneError('PROFILE_PROPOSE_CONFLICT', `Your changes don't apply to ${target.full}'s newest version (${lastLine(decodeOptionalBoundary(error, stderrSchema)?.stderr, reasonOf(error))}): it changed the same lines since your copy's base. Nothing was sent.`, 'Pull from source first, then propose again.');
    }
    const message = ['commit', '-q', '--no-verify', '-m', request.title, ...(request.body ? ['-m', request.body] : [])];
    // Your own Git identity when you have one, else Pane's.
    await inCheckout(message, false).catch(() => inCheckout(message));
    const remote = remoteOf(context, pushTo);
    const push = () => inCheckout(['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', 'push', '-q', remote, `HEAD:refs/heads/${branch}`], false, NETWORK_TIMEOUT_MS);
    let pushed: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await push(); pushed = undefined; break; }
      catch (error) {
        pushed = error;
        // GitHub makes a new copy in the background: wait for it.
        await (context.delay ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(3000);
      }
    }
    if (pushed) throw new PaneError('PROFILE_PROPOSE_PUSH', `Pane couldn't push your branch to ${pushTo} (${lastLine(decodeOptionalBoundary(pushed, stderrSchema)?.stderr, reasonOf(pushed))}). Nothing was opened.`, 'Check gh auth status, then try again.');
    const created = await ghStep(`open the pull request on ${target.full}`, ['pr', 'create', '--repo', target.full, '--base', defaultBranch, '--head', `${pushTo.split('/')[0]}:${branch}`, '--title', request.title, '--body', request.body || request.title]);
    const url = created.split('\n').map(line => line.trim()).filter(Boolean).pop() ?? '';
    return { kind: 'pull-request', url, branch };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
    await fs.rmdir(path.join(context.configRoot, 'drafts')).catch(() => undefined);
  }
}

/** A failed command's last line of stderr, else `fallback`. */
function lastLine(stderr: string | undefined, fallback: string): string {
  return stderr?.trim().split('\n').at(-1) || fallback;
}
