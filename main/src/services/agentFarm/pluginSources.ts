import { execFile } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import { promisify } from 'util';
import yaml from 'js-yaml';
import { PaneError } from '../../../../shared/paneError';
import { repositoryName } from '../../../../shared/types/pluginManagement';
import type { PluginUpdateChange } from '../../../../shared/types/pluginUpdates';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { runGit, type GitRunner } from './pluginManagement';

/**
 * Reading a plugin's source for update checks (T-164 P-4, Q-1): the newest commit on the source's
 * default branch that touches the plugin's folder, the commits since the installed one, and the
 * version in its plugin.yaml then. A check never installs anything and never changes the plugin.
 *
 * GitHub repositories are read through GitHub's REST API (as the person when `gh` is signed in,
 * for private repositories and the 5,000-an-hour limit); any other repository through git itself:
 * `git ls-remote` for the head, and only when it moved, a shallow fetch into a cache beside the
 * plugins to read the version and the commits. Offline or rate-limited, a read throws, and the
 * caller keeps what it knew.
 */

const execFileAsync = promisify(execFile);
const LS_REMOTE_TIMEOUT_MS = 20_000;
const FETCH_TIMEOUT_MS = 60_000;
const GITHUB_TIMEOUT_MS = 15_000;
/** How many commits a check lists ("what's new"). */
const MAX_CHANGES = 20;
/** How deep a check's fetch goes to find the installed commit. */
const FETCH_DEPTH = 50;

/** A plugin's source as a check reads it: a repository, the installed commit, and the plugin's folder in it. */
interface CheckedSource {
  repository: string;
  /** The installed commit, to list what came after it. */
  commit: string;
  path?: string;
}

/** The newest version of a plugin on its source's default branch. */
interface SourceHead {
  /** The newest commit touching the plugin's folder, which Update installs. */
  commit: string;
  version?: string;
  /** Commits since the installed one that touch the plugin's folder, newest first. Empty: nothing new. */
  changes: PluginUpdateChange[];
  /** The plugin's files changed since the installed commit, relative to its folder, when the source says. */
  files?: string[];
}

/** Reads one source; `cacheDir` is a folder this plugin's reader may keep a Git cache in. */
export type SourceReader = (source: CheckedSource, cacheDir: string) => Promise<SourceHead>;

/** The HTTP call the GitHub reader makes; tests pass recorded answers. */
export type HttpFetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; headers: { get(name: string): string | null }; text(): Promise<string> }>;

/** The person's gh token for github.com, or undefined when gh isn't installed or signed in. */
async function ghToken(): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('gh', ['auth', 'token', '--hostname', 'github.com'], { timeout: 10_000, maxBuffer: 65536, windowsHide: true });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The version in a plugin.yaml's text, if it names one. */
export function manifestVersionOf(text: string): string | undefined {
  try { return decodeOptionalBoundary(yaml.load(text), boundary.object({ version: boundary.string }))?.version; }
  catch { return undefined; }
}

function joinPath(folder: string | undefined, file: string): string {
  return folder ? `${folder.replace(/\/+$/, '')}/${file}` : file;
}

const repoSchema = boundary.object({ default_branch: boundary.string });
const commitsSchema = boundary.array(boundary.object({
  sha: boundary.string,
  commit: boundary.object({
    message: boundary.string,
    committer: boundary.optional(boundary.nullable(boundary.object({ date: boundary.optional(boundary.string) }))),
  }),
}));
const compareSchema = boundary.object({
  status: boundary.string,
  commits: boundary.array(boundary.object({ sha: boundary.string })),
  files: boundary.optional(boundary.array(boundary.object({ filename: boundary.string }))),
});

/** How many changed files a check keeps for the Update sheet. */
const MAX_FILES = 200;

/** Repository paths inside the plugin's folder, relative to it, sorted and at most MAX_FILES. */
function pluginFiles(paths: readonly string[], folder: string | undefined): string[] {
  const prefix = folder ? `${folder.replace(/\/+$/, '')}/` : '';
  return [...new Set(paths.filter(file => file.startsWith(prefix)).map(file => file.slice(prefix.length)).filter(Boolean))].sort().slice(0, MAX_FILES);
}

/**
 * Reads a github.com source through the REST API: the repository (its default branch), the
 * branch's commits touching the plugin's folder, a compare from the installed commit (which of them
 * came after it), and plugin.yaml at the newest. About four requests, or two when nothing changed.
 */
export function githubReader(options: { fetch?: HttpFetch; token?: () => Promise<string | undefined> } = {}): SourceReader {
  const http: HttpFetch = options.fetch ?? ((url, init) => fetch(url, init));
  let tokenRead: Promise<string | undefined> | undefined;
  const token = () => (tokenRead ??= (options.token ?? ghToken)());
  return async (source) => {
    const name = repositoryName(source.repository);
    if (!name) throw new PaneError('PLUGIN_SOURCE_UNREADABLE', `${source.repository} isn't a GitHub repository.`, 'Check the plugin\'s source.');
    const api = `https://api.github.com/repos/${encodeURIComponent(name.owner)}/${encodeURIComponent(name.repo)}`;
    const auth = await token();
    const get = async (url: string, accept = 'application/vnd.github+json'): Promise<string> => {
      const base = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Pane' };
      const headers = auth ? { ...base, Authorization: `Bearer ${auth}` } : base;
      const response = await http(url, { headers, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
      if (!response.ok) {
        const limited = response.status === 403 || response.status === 429 ? response.headers.get('x-ratelimit-remaining') === '0' : false;
        throw new PaneError('PLUGIN_SOURCE_UNREADABLE', limited
          ? `GitHub's rate limit for ${auth ? 'your account' : 'requests without a sign-in'} is used up, so ${name.owner}/${name.repo} wasn't checked.`
          : `GitHub answered ${response.status} for ${name.owner}/${name.repo}${response.status === 404 ? ' (it is private, or it doesn\'t exist)' : ''}.`, auth ? 'Pane checks again later.' : 'Sign in with gh auth login for private repositories and a higher limit.');
      }
      return response.text();
    };
    const { default_branch: branch } = decodeBoundary(JSON.parse(await get(api)), repoSchema);
    const query = new URLSearchParams({ sha: branch, per_page: String(MAX_CHANGES) });
    if (source.path) query.set('path', source.path);
    const listed = decodeBoundary(JSON.parse(await get(`${api}/commits?${query.toString()}`)), commitsSchema);
    const newest = listed[0];
    if (!newest || newest.sha === source.commit) return { commit: source.commit, changes: [] };
    // Which listed commits came after the installed one: a compare from it to the branch.
    let after: Set<string> | undefined;
    let files: string[] | undefined;
    try {
      const compared = decodeBoundary(JSON.parse(await get(`${api}/compare/${encodeURIComponent(source.commit)}...${encodeURIComponent(branch)}`)), compareSchema);
      after = new Set(compared.commits.map(commit => commit.sha));
      if (compared.files) files = pluginFiles(compared.files.map(file => file.filename), source.path);
    } catch (error) {
      // The installed commit is gone from the source (a rewritten history): every listed commit is new.
      if (!(error instanceof PaneError) || !/answered 404/.test(error.message)) throw error;
    }
    const changes = listed
      .filter(commit => commit.sha !== source.commit && (!after || after.has(commit.sha)))
      .map(commit => ({ commit: commit.sha, message: commit.commit.message.split('\n')[0] ?? '', date: commit.commit.committer?.date }));
    if (!changes.length) return { commit: source.commit, changes: [] };
    const head = changes[0].commit;
    let version: string | undefined;
    try { version = manifestVersionOf(await get(`${api}/contents/${joinPath(source.path, 'plugin.yaml').split('/').map(encodeURIComponent).join('/')}?ref=${head}`, 'application/vnd.github.raw')); }
    catch (error) {
      // Only a plugin.yaml that isn't there reads as no version; a rate limit or a dropped connection
      // fails the read, so the check keeps what it knew and "Checked" doesn't move on (review).
      if (!(error instanceof PaneError) || !/answered 404/.test(error.message)) throw error;
      version = undefined;
    }
    return files?.length ? { commit: head, version, changes, files } : { commit: head, version, changes };
  };
}

/** The head commit of a repository's default branch, by `git ls-remote` (no clone). */
async function lsRemoteHead(git: GitRunner, repository: string): Promise<string> {
  const out = await git(['ls-remote', repository, 'HEAD'], { isolated: false, timeoutMs: LS_REMOTE_TIMEOUT_MS });
  const head = out.split('\n')[0]?.split('\t')[0]?.trim();
  if (!head || !/^[0-9a-f]{40}$/.test(head)) throw new PaneError('PLUGIN_SOURCE_UNREADABLE', `${repository} has no default branch Pane could read.`, 'Check the plugin\'s source.');
  return head;
}

/**
 * Reads any Git source: `git ls-remote` for the default branch's head; when it differs from the
 * installed commit, a shallow fetch into `cacheDir` (a bare repository Pane keeps per plugin) to
 * list the commits touching the plugin's folder and read its plugin.yaml.
 */
function gitReader(options: { git?: GitRunner } = {}): SourceReader {
  const git = options.git ?? runGit;
  return async (source, cacheDir) => {
    const head = await lsRemoteHead(git, source.repository);
    if (head === source.commit) return { commit: source.commit, changes: [] };
    const run = (args: string[], timeoutMs?: number, isolated = true) => git(['--git-dir', cacheDir, ...args], { isolated, timeoutMs });
    if (!await fs.stat(path.join(cacheDir, 'HEAD')).then(() => true, () => false)) {
      await fs.mkdir(path.dirname(cacheDir), { recursive: true });
      await git(['init', '-q', '--bare', cacheDir], { isolated: true });
    }
    // Your Git config stays in for the fetch only (credentials, proxies); a prompt never waits.
    await run(['fetch', '-q', '--no-tags', `--depth=${FETCH_DEPTH}`, source.repository, `+${head}:refs/pane/head`], FETCH_TIMEOUT_MS, false)
      .catch(() => run(['fetch', '-q', '--no-tags', `--depth=${FETCH_DEPTH}`, source.repository, '+HEAD:refs/pane/head'], FETCH_TIMEOUT_MS, false));
    const known = await run(['cat-file', '-e', `${source.commit}^{commit}`]).then(() => true, () => false);
    const range = known ? [`${source.commit}..refs/pane/head`] : ['refs/pane/head', `--max-count=${MAX_CHANGES}`];
    const log = await run(['log', '--format=%H%x09%cI%x09%s', ...range, ...(source.path ? ['--', source.path] : [])]);
    const changes = log.split('\n').filter(Boolean).slice(0, MAX_CHANGES).map(line => {
      const [commit = '', date, ...message] = line.split('\t');
      return { commit, date, message: message.join('\t') };
    }).filter(change => change.commit && change.commit !== source.commit);
    if (!changes.length) return { commit: source.commit, changes: [] };
    const newest = changes[0].commit;
    const version = await run(['show', `${newest}:${joinPath(source.path, 'plugin.yaml')}`]).then(manifestVersionOf, () => undefined);
    const files = known
      ? await run(['diff', '--name-only', source.commit, newest, ...(source.path ? ['--', source.path] : [])]).then(out => pluginFiles(out.split('\n').filter(Boolean), source.path), () => [])
      : [];
    return files.length ? { commit: newest, version, changes, files } : { commit: newest, version, changes };
  };
}

/** GitHub's API for github.com sources, git for everything else. */
export function defaultSourceReader(options: { git?: GitRunner; fetch?: HttpFetch; token?: () => Promise<string | undefined> } = {}): SourceReader {
  const github = githubReader(options);
  const plain = gitReader(options);
  return (source, cacheDir) => (isGitHub(source.repository) ? github : plain)(source, cacheDir);
}

/** Whether a repository URL is on github.com. */
function isGitHub(repository: string): boolean {
  return /^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/i.test(repository.trim());
}
