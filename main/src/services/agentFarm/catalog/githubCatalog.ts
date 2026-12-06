import { execFile } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { promisify } from 'util';
import { reasonOf } from '../../../../../shared/paneError';
import type { ProfileCatalogGitHub, ProfileSourceSpec } from '../../../../../shared/types/profileCatalog';
import { boundary, decodeOptionalBoundary, type BoundarySchema, type JsonValue } from '../../../../../shared/validation/boundaryDecoder';
import { windowsProgramToStart } from '../../../utils/windowsProgram';
import { writeAtomic } from '../profileEditor';
import { PHOTO_LIMIT_BYTES } from '../svgPhotoCheck';
import { MAX_SOURCE_YAML_BYTES } from './boundedYaml';
import { SourceReadFailed, readCatalog, type ListedPlugin } from './catalogParse';

/**
 * Lists a GitHub source without cloning it (T-164 P-11): `GET /repos/{o}/{r}` for its default branch,
 * `GET /repos/{o}/{r}/git/trees/{branch}?recursive=1` for every file, then only the blobs the listing
 * reads (`GET /repos/{o}/{r}/git/blobs/{sha}`), each read once. The listing is cached per source under
 * `<PANE_DIR>/agent-farm/catalog/github.com/<owner>/<repo>.json`, keyed by the tree's SHA, with each
 * answer's ETag: a refresh of an unchanged source sends only conditional requests (GitHub doesn't count
 * a 304 to an authorized request) and reads no files. With gh signed in, Pane asks with gh's token
 * (private repositories you can open, 5,000 requests an hour instead of 60). Near the limit it stops
 * refreshing, shows the cached listing and when it refreshes; Install never needs the API.
 */

const execFileAsync = promisify(execFile);
const API = 'https://api.github.com';
const REQUEST_TIMEOUT_MS = 20_000;
const TOKEN_TTL_MS = 10 * 60_000;
/** Requests kept back for Add source's look-up once a refresh would go below them. */
const RESERVE = 2;
/** Files larger than this aren't kept in the blob cache (they are read again when the tree changes). */
const CACHED_BLOB_BYTES = 128 * 1024;
/** The most of one answer Pane reads (#1916 review): GitHub's largest file list, untruncated, is well under it. */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/**
 * A blob's answer is its content in base64 inside JSON: 4/3 of its size, wrapped by GitHub every 60
 * characters with a line break JSON writes as `\\n` (2 more bytes a line), plus the answer's other fields.
 */
export function blobAnswerBytes(size: number): number {
  const encoded = Math.ceil(size / 3) * 4;
  return encoded + 2 * Math.ceil(encoded / 60) + 8192;
}
/** How long a failed look-up of gh's account is remembered before Pane asks again. */
const ACCOUNT_RETRY_MS = 60_000;
/** The cache's format: one written before Install was bound to each plugin's folder tree is read again. */
const CACHE_FORMAT = 3;

/** The headers Pane sends GitHub's REST API. */
// A type, not an interface, so it is a fetch HeadersInit as it stands.
// oxlint-disable-next-line typescript/consistent-type-definitions
type GitHubRequestHeaders = {
  accept: string;
  'x-github-api-version': string;
  'user-agent': string;
  authorization?: string;
  'if-none-match'?: string;
};

/** `body`, when there is one, is read with a byte cap; without it (tests) `json()` is. */
export type GitHubFetch = (url: string, init: { headers: GitHubRequestHeaders; signal?: AbortSignal }) => Promise<Pick<Response, 'status' | 'headers' | 'json'> & { body?: Response['body'] }>;

export interface GitHubCatalogOptions {
  /** `<PANE_DIR>/agent-farm/catalog`. */
  cacheRoot: string;
  fetch?: GitHubFetch;
  /** gh's token, when gh is signed in; tests pass one. */
  token?: () => Promise<string | undefined>;
  now?: () => number;
}

export interface SourceListing {
  plugins: ListedPlugin[];
  branch?: string;
  /** For GitHub, the root tree's SHA. */
  treeSha?: string;
  /** The commit listed, whose tree this is: Install from a preview fetches exactly it. */
  commit?: string;
  refreshedAt?: number;
  /** Set while the listing shown is the cached one because of GitHub's rate limit. */
  refreshesAt?: number;
  error?: string;
  /** GitHub answered 404: the repository is private (to the account asked as) or doesn't exist. */
  notFound?: boolean;
}

interface CacheFile {
  format?: number;
  repoEtag?: string;
  defaultBranch?: string;
  branch?: string;
  treeEtag?: string;
  treeSha?: string;
  /** The branch's commit, read with the tree it names (#1916 review), and the ETag of that read. */
  commit?: string;
  refEtag?: string;
  plugins?: ListedPlugin[];
  refreshedAt?: number;
  /** Small blobs by SHA, base64: a changed tree reads only the files that changed. */
  blobs?: Record<string, string>;
}

const listedProfileSchema = boundary.object({
  name: boundary.string,
  title: boundary.optional(boundary.string),
  description: boundary.optional(boundary.string),
  photo: boundary.optional(boundary.string),
  photoRefused: boundary.optional(boundary.string),
  harness: boundary.optional(boundary.string),
  model: boundary.optional(boundary.string),
  effort: boundary.optional(boundary.string),
  variants: boundary.optional(boundary.array(boundary.string)),
  agents: boundary.array(boundary.object({ alias: boundary.string, agent: boundary.string })),
  skills: boundary.array(boundary.string),
});

export const listedPluginsSchema: BoundarySchema<ListedPlugin[]> = boundary.array(boundary.object({
  name: boundary.string,
  version: boundary.string,
  path: boundary.string,
  tree: boundary.optional(boundary.string),
  profiles: boundary.array(listedProfileSchema),
}));

const cacheSchema: BoundarySchema<CacheFile> = boundary.object({
  format: boundary.optional(boundary.number),
  repoEtag: boundary.optional(boundary.string),
  defaultBranch: boundary.optional(boundary.string),
  branch: boundary.optional(boundary.string),
  treeEtag: boundary.optional(boundary.string),
  treeSha: boundary.optional(boundary.string),
  commit: boundary.optional(boundary.string),
  refEtag: boundary.optional(boundary.string),
  plugins: boundary.optional(listedPluginsSchema),
  refreshedAt: boundary.optional(boundary.number),
  blobs: boundary.optional(boundary.record(boundary.string)),
});

const rateSchema = boundary.object({ remaining: boundary.number, limit: boundary.number, resetAt: boundary.number });
/** GitHub's limit per credential: gh's account (by a hash of its token) or no sign-in. */
const ratesSchema = boundary.record(rateSchema);

interface Rate {
  remaining: number;
  limit: number;
  resetAt: number;
}
const repoSchema = boundary.object({ default_branch: boundary.string });
const treeSchema = boundary.object({
  sha: boundary.string,
  truncated: boundary.optional(boundary.boolean),
  tree: boundary.array(boundary.object({ path: boundary.string, type: boundary.string, sha: boundary.string, size: boundary.optional(boundary.number) })),
});
const blobSchema = boundary.object({ content: boundary.string, encoding: boundary.string });
const userSchema = boundary.object({ login: boundary.string });
const refSchema = boundary.object({ object: boundary.object({ sha: boundary.string, type: boundary.string }) });

interface Answer {
  status: number;
  body?: JsonValue;
  etag?: string;
}

/** An answer's body as JSON, reading at most `cap` bytes; over it, a SourceReadFailed. */
async function boundedJson(response: Awaited<ReturnType<GitHubFetch>>, cap: number): Promise<JsonValue | undefined> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > cap) throw new SourceReadFailed(`GitHub's answer is ${declared} bytes, over Pane's ${cap}-byte limit`);
  const body = response.body;
  if (!body) return decodeOptionalBoundary(await response.json(), boundary.json);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      throw new SourceReadFailed(`GitHub's answer is over Pane's ${cap}-byte limit`);
    }
    chunks.push(value);
  }
  return decodeOptionalBoundary(JSON.parse(Buffer.concat(chunks).toString('utf8')), boundary.json);
}

/** The largest a file the listing reads may be: photos as Agent Farm allows, YAML and Markdown as Pane parses. */
function readBudget(file: string): number {
  return /\.svg$/i.test(file) ? PHOTO_LIMIT_BYTES : MAX_SOURCE_YAML_BYTES;
}

/** gh's token for github.com, or undefined when gh is missing or signed out. */
async function ghToken(): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(windowsProgramToStart('gh'), ['auth', 'token', '--hostname', 'github.com'], { timeout: 10_000, maxBuffer: 65536, windowsHide: true });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export class GitHubCatalog {
  private token: { value?: string; expires: number } | undefined;
  /** GitHub's limit for each credential (#1916 review: signing in after the anonymous limit isn't blocked by it). */
  private rates: Record<string, Rate> = {};
  private rateLoaded = false;
  /** The account gh is signed in as, for the credential it was read with. */
  private account: { credential: string; login?: string; until?: number } | undefined;
  /** The credential of the last request, whose limit a refusal is about. */
  private lastCredential: string | undefined;
  /** Requests sent, for tests and logs. */
  requests = 0;

  constructor(private readonly options: GitHubCatalogOptions) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private ratePath(): string {
    return path.join(this.options.cacheRoot, 'github-rate.json');
  }

  private async loadRate(): Promise<void> {
    if (this.rateLoaded) return;
    this.rateLoaded = true;
    try { this.rates = decodeOptionalBoundary(JSON.parse(await fs.readFile(this.ratePath(), 'utf8')), ratesSchema) ?? {}; }
    catch { this.rates = {}; }
  }

  /** The credential Pane asks with now: a hash of gh's token, or `anonymous`. */
  private async credential(): Promise<string> {
    const token = await this.bearer();
    return token ? `gh-${createHash('sha256').update(token).digest('hex').slice(0, 16)}` : 'anonymous';
  }

  private async rate(): Promise<Rate | undefined> {
    return this.rates[await this.credential()];
  }

  private async bearer(): Promise<string | undefined> {
    if (this.token && this.token.expires > this.now()) return this.token.value;
    const value = await (this.options.token ?? ghToken)().catch(() => undefined);
    this.token = { value, expires: this.now() + TOKEN_TTL_MS };
    return value;
  }

  /** What Browse's footer says about GitHub: signed in, and the requests left. */
  async status(): Promise<ProfileCatalogGitHub> {
    await this.loadRate();
    const status: ProfileCatalogGitHub = { signedIn: !!await this.bearer() };
    const rate = await this.rate();
    if (rate) Object.assign(status, rate);
    return status;
  }

  /** The account gh is signed in as, for "Pane asked as …"; undefined when signed out. */
  async signedInAs(): Promise<string | undefined> {
    const credential = await this.credential();
    // A found account is kept for its credential; a failed look-up only for a minute, then asked again.
    if (this.account?.credential === credential && (this.account.login !== undefined || (this.account.until ?? 0) > this.now())) return this.account.login;
    if (credential === 'anonymous' || await this.limited()) return undefined;
    const answer = await this.get('/user').catch(() => undefined);
    const login = answer?.status === 200 ? decodeOptionalBoundary(answer.body ?? null, userSchema)?.login : undefined;
    this.account = login !== undefined ? { credential, login } : { credential, until: this.now() + ACCOUNT_RETRY_MS };
    return login;
  }

  /** When GitHub's limit lets Pane ask again, while it is (nearly) used up; undefined while it isn't. */
  private async limited(reserve = 0): Promise<number | undefined> {
    let rate = await this.rate();
    // Limited: ask gh for its token again first, so signing in (or switching accounts) counts at once.
    if (rate && rate.resetAt > this.now() && rate.remaining <= reserve) {
      this.token = undefined;
      rate = await this.rate();
    }
    if (!rate || rate.resetAt <= this.now()) return undefined;
    return rate.remaining <= reserve ? rate.resetAt : undefined;
  }

  private async get(route: string, etag?: string, cap = MAX_RESPONSE_BYTES): Promise<Answer> {
    const credential = await this.credential();
    this.lastCredential = credential;
    const headers: GitHubRequestHeaders = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'Pane' };
    const token = await this.bearer();
    if (token) headers.authorization = `Bearer ${token}`;
    if (etag) headers['if-none-match'] = etag;
    this.requests += 1;
    const response = await (this.options.fetch ?? fetch)(`${API}${route}`, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const remaining = Number(response.headers.get('x-ratelimit-remaining'));
    const limit = Number(response.headers.get('x-ratelimit-limit'));
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    if (response.headers.get('x-ratelimit-remaining') !== null && Number.isFinite(remaining) && Number.isFinite(reset)) {
      this.rates[credential] = { remaining, limit: Number.isFinite(limit) ? limit : 0, resetAt: reset * 1000 };
      await fs.mkdir(this.options.cacheRoot, { recursive: true });
      await writeAtomic(this.ratePath(), JSON.stringify(this.rates)).catch(() => undefined);
    }
    const answer: Answer = { status: response.status, etag: response.headers.get('etag') ?? undefined };
    if (response.status === 200) answer.body = await boundedJson(response, cap);
    return answer;
  }

  private cachePath(owner: string, repo: string, spec: ProfileSourceSpec): string {
    const variant = spec.ref || spec.path ? `@${createHash('sha256').update(`${spec.ref ?? ''}\n${spec.path ?? ''}`).digest('hex').slice(0, 10)}` : '';
    return path.join(this.options.cacheRoot, 'github.com', owner.toLowerCase(), `${repo.toLowerCase()}${variant}.json`);
  }

  private async readCache(file: string): Promise<CacheFile> {
    try {
      const cache = decodeOptionalBoundary(JSON.parse(await fs.readFile(file, 'utf8')), cacheSchema);
      return cache?.format === CACHE_FORMAT ? cache : {};
    } catch { return {}; }
  }

  /** The cached listing, as it is, with why it wasn't refreshed. */
  private cached(cache: CacheFile, extra: Partial<SourceListing>): SourceListing {
    const listing: SourceListing = { plugins: cache.plugins ?? [], ...extra };
    if (cache.branch) listing.branch = cache.branch;
    if (cache.treeSha) listing.treeSha = cache.treeSha;
    if (cache.commit) listing.commit = cache.commit;
    if (cache.refreshedAt) listing.refreshedAt = cache.refreshedAt;
    return listing;
  }

  private rateLimitedError(resetAt: number): string {
    return `GitHub's hourly limit is used up, so Pane shows what it listed before; it refreshes at ${new Date(resetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;
  }

  /**
   * Lists a source: from the cache when GitHub says nothing changed (304, or the same tree), or
   * while the rate limit is used up; otherwise from the files that changed. `reserve` keeps a few
   * requests back (a refresh does, Add source's look-up doesn't).
   */
  async list(owner: string, repo: string, spec: ProfileSourceSpec, reserve = RESERVE): Promise<SourceListing> {
    await this.loadRate();
    const file = this.cachePath(owner, repo, spec);
    const cache = await this.readCache(file);
    const limitedUntil = await this.limited(reserve);
    if (limitedUntil) return this.cached(cache, { refreshesAt: limitedUntil, error: this.rateLimitedError(limitedUntil) });
    try {
      const repoAnswer = await this.get(`/repos/${owner}/${repo}`, cache.defaultBranch ? cache.repoEtag : undefined);
      if (repoAnswer.status === 404) return { plugins: [], notFound: true };
      const rateStop = this.rateStop(repoAnswer, cache);
      if (rateStop) return rateStop;
      if (repoAnswer.status === 200) {
        const body = decodeOptionalBoundary(repoAnswer.body ?? null, repoSchema);
        if (!body) throw new Error('GitHub answered without the repository\'s default branch');
        cache.defaultBranch = body.default_branch;
        cache.repoEtag = repoAnswer.etag;
      } else if (repoAnswer.status !== 304) {
        throw new Error(`GitHub answered ${repoAnswer.status}`);
      }
      const branch = spec.ref ?? cache.defaultBranch ?? 'main';
      const sameBranch = cache.branch === branch;
      // The branch's commit first, so the tree read is that commit's and a preview can name the commit it
      // shows (#1916 review). A ref that isn't a branch (a tag) is read by name, as before, with no commit.
      const refAnswer = await this.get(`/repos/${owner}/${repo}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, sameBranch ? cache.refEtag : undefined);
      const refStop = this.rateStop(refAnswer, cache);
      if (refStop) return refStop;
      let commit: string | undefined;
      if (refAnswer.status === 200) {
        const ref = decodeOptionalBoundary(refAnswer.body ?? null, refSchema);
        if (ref?.object.type === 'commit') commit = ref.object.sha;
      } else if (refAnswer.status === 304 && sameBranch) {
        commit = cache.commit;
      } else if (refAnswer.status !== 404) {
        throw new Error(`GitHub answered ${refAnswer.status} for the branch ${branch}`);
      }
      if (commit && sameBranch && commit === cache.commit && cache.plugins) {
        cache.refEtag = refAnswer.etag ?? cache.refEtag;
        cache.refreshedAt = this.now();
        await this.writeCache(file, cache);
        return this.cached(cache, {});
      }
      // A commit's tree never changes, so it is read without an ETag; a tree read by name keeps one.
      const treeAnswer = await this.get(`/repos/${owner}/${repo}/git/trees/${commit ?? encodeURIComponent(branch)}?recursive=1`, !commit && sameBranch ? cache.treeEtag : undefined);
      if (treeAnswer.status === 404) return { plugins: [], branch, error: `GitHub has no branch ${branch} in ${owner}/${repo}.` };
      const treeStop = this.rateStop(treeAnswer, cache);
      if (treeStop) return treeStop;
      if (treeAnswer.status === 304 && !commit && sameBranch && cache.plugins) {
        cache.refreshedAt = this.now();
        await this.writeCache(file, cache);
        return this.cached(cache, {});
      }
      if (treeAnswer.status !== 200) throw new Error(`GitHub answered ${treeAnswer.status} for the file list`);
      const tree = decodeOptionalBoundary(treeAnswer.body ?? null, treeSchema);
      if (!tree) throw new Error('GitHub\'s file list couldn\'t be read');
      // A file list GitHub cut short is an incomplete read (#1916 review): the last complete listing and its
      // validators stay, so no later 304 can keep a partial listing without its warning.
      const truncated = tree.truncated === true;
      const truncatedError = `GitHub listed only part of ${owner}/${repo}'s files, so some plugins may be missing.`;
      if (truncated) {
        const before = await this.readCache(file);
        if (before.plugins) return this.cached(before, { error: `${truncatedError} Pane shows what it listed before.` });
      } else {
        cache.treeEtag = treeAnswer.etag;
        cache.refEtag = refAnswer.etag;
        cache.commit = commit;
      }
      if (!truncated && sameBranch && cache.treeSha === tree.sha && cache.plugins) {
        if (!commit) delete cache.commit;
        cache.refreshedAt = this.now();
        await this.writeCache(file, cache);
        return this.cached(cache, {});
      }
      const folder = (spec.path ?? '').replace(/^\/+|\/+$/g, '');
      const prefix = folder ? `${folder}/` : '';
      const blobs = new Map(tree.tree.filter(entry => entry.type === 'blob' && entry.path.startsWith(prefix)).map(entry => [entry.path.slice(prefix.length), entry]));
      const kept: Record<string, string> = {};
      const plugins = await readCatalog({
        paths: [...blobs.keys()],
        read: async relative => {
          const entry = blobs.get(relative);
          if (!entry) throw new Error(`${relative} isn't in the source`);
          const known = cache.blobs?.[entry.sha] ?? kept[entry.sha];
          if (known !== undefined) { kept[entry.sha] = known; return Buffer.from(known, 'base64'); }
          // Over its budget, a file is skipped without being fetched (#1916 review); the listing reads on.
          const budget = readBudget(relative);
          if (entry.size !== undefined && entry.size > budget) throw new Error(`${relative} is ${entry.size} bytes, over the ${budget}-byte limit`);
          let answer: Answer;
          try { answer = await this.get(`/repos/${owner}/${repo}/git/blobs/${entry.sha}`, undefined, blobAnswerBytes(entry.size ?? budget)); }
          catch (error) { throw error instanceof SourceReadFailed ? error : new SourceReadFailed(`GitHub didn't answer for ${relative} (${reasonOf(error)})`); }
          if (answer.status === 403 || answer.status === 429) throw new SourceReadFailed(`GitHub refused ${relative} for its rate limit`, true);
          const blob = answer.status === 200 ? decodeOptionalBoundary(answer.body ?? null, blobSchema) : undefined;
          if (!blob) throw new SourceReadFailed(`GitHub answered ${answer.status} for ${relative}`);
          const bytes = blob.encoding === 'base64' ? Buffer.from(blob.content.replace(/\s/g, ''), 'base64') : Buffer.from(blob.content, 'utf8');
          if (bytes.length > budget) throw new Error(`${relative} is ${bytes.length} bytes, over the ${budget}-byte limit`);
          if (bytes.length <= CACHED_BLOB_BYTES) kept[entry.sha] = bytes.toString('base64');
          return bytes;
        },
      });
      // Each plugin's folder tree, so Install takes only exactly what this listing shows.
      const folders = new Map(tree.tree.filter(entry => entry.type === 'tree').map(entry => [entry.path, entry.sha]));
      for (const plugin of plugins) {
        const at = [folder, plugin.path].filter(Boolean).join('/');
        const sha = at ? folders.get(at) : tree.sha;
        if (sha) plugin.tree = sha;
      }
      Object.assign(cache, { format: CACHE_FORMAT, branch, treeSha: tree.sha, plugins, refreshedAt: this.now(), blobs: kept });
      if (commit) cache.commit = commit;
      else delete cache.commit;
      // A partial list with nothing before it is shown, with its warning, but never saved.
      if (truncated) return this.cached(cache, { error: truncatedError });
      await this.writeCache(file, cache);
      return this.cached(cache, {});
    } catch (error) {
      // A read that failed part way keeps the last complete listing and its validators: nothing above was
      // written, so the next refresh asks again rather than taking a partial listing for the new tree.
      const before = await this.readCache(file);
      if (error instanceof SourceReadFailed && error.rateLimited) {
        const resetAt = (await this.rate())?.resetAt ?? this.now() + 60 * 60_000;
        return this.cached(before, { refreshesAt: resetAt, error: this.rateLimitedError(resetAt) });
      }
      return this.cached(before, { error: `Pane couldn't list ${owner}/${repo} from GitHub (${reasonOf(error)})${before.plugins ? ', so it shows what it listed before' : ''}.` });
    }
  }

  /** The cached listing when GitHub refused for its rate limit. */
  private rateStop(answer: Answer, cache: CacheFile): SourceListing | undefined {
    if (answer.status !== 403 && answer.status !== 429) return undefined;
    const rate = this.rates[this.lastCredential ?? 'anonymous'];
    const resetAt = rate?.resetAt && rate.resetAt > this.now() ? rate.resetAt : this.now() + 60 * 60_000;
    if (rate && rate.remaining > 0 && answer.status === 403) return undefined;
    return this.cached(cache, { refreshesAt: resetAt, error: this.rateLimitedError(resetAt) });
  }

  private async writeCache(file: string, cache: CacheFile): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, JSON.stringify(cache));
  }
}
