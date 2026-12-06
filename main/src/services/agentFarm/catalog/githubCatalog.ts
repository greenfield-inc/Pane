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
import { readCatalog, type ListedPlugin } from './catalogParse';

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

/** The headers Pane sends GitHub's REST API. */
// A type, not an interface, so it is a fetch HeadersInit as it stands.
// oxlint-disable-next-line typescript/consistent-type-definitions
export type GitHubRequestHeaders = {
  accept: string;
  'x-github-api-version': string;
  'user-agent': string;
  authorization?: string;
  'if-none-match'?: string;
};

export type GitHubFetch = (url: string, init: { headers: GitHubRequestHeaders; signal?: AbortSignal }) => Promise<Pick<Response, 'status' | 'headers' | 'json'>>;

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
  /** For GitHub, the tree's SHA (the commit is resolved at install). */
  treeSha?: string;
  commit?: string;
  refreshedAt?: number;
  /** Set while the listing shown is the cached one because of GitHub's rate limit. */
  refreshesAt?: number;
  error?: string;
  /** GitHub answered 404: the repository is private (to the account asked as) or doesn't exist. */
  notFound?: boolean;
}

interface CacheFile {
  repoEtag?: string;
  defaultBranch?: string;
  branch?: string;
  treeEtag?: string;
  treeSha?: string;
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
  profiles: boundary.array(listedProfileSchema),
}));

const cacheSchema: BoundarySchema<CacheFile> = boundary.object({
  repoEtag: boundary.optional(boundary.string),
  defaultBranch: boundary.optional(boundary.string),
  branch: boundary.optional(boundary.string),
  treeEtag: boundary.optional(boundary.string),
  treeSha: boundary.optional(boundary.string),
  plugins: boundary.optional(listedPluginsSchema),
  refreshedAt: boundary.optional(boundary.number),
  blobs: boundary.optional(boundary.record(boundary.string)),
});

const rateSchema = boundary.object({ remaining: boundary.number, limit: boundary.number, resetAt: boundary.number });
const repoSchema = boundary.object({ default_branch: boundary.string });
const treeSchema = boundary.object({
  sha: boundary.string,
  truncated: boundary.optional(boundary.boolean),
  tree: boundary.array(boundary.object({ path: boundary.string, type: boundary.string, sha: boundary.string, size: boundary.optional(boundary.number) })),
});
const blobSchema = boundary.object({ content: boundary.string, encoding: boundary.string });
const userSchema = boundary.object({ login: boundary.string });

interface Answer {
  status: number;
  body?: JsonValue;
  etag?: string;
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
  private rate: { remaining: number; limit: number; resetAt: number } | undefined;
  private rateLoaded = false;
  private account: string | undefined;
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
    try { this.rate = decodeOptionalBoundary(JSON.parse(await fs.readFile(this.ratePath(), 'utf8')), rateSchema); }
    catch { this.rate = undefined; }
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
    if (this.rate) Object.assign(status, this.rate);
    return status;
  }

  /** The account gh is signed in as, for "Pane asked as …"; undefined when signed out. */
  async signedInAs(): Promise<string | undefined> {
    if (this.account) return this.account;
    if (!await this.bearer() || this.limited()) return undefined;
    const answer = await this.get('/user').catch(() => undefined);
    this.account = answer?.status === 200 ? decodeOptionalBoundary(answer.body ?? null, userSchema)?.login : undefined;
    return this.account;
  }

  /** When GitHub's limit lets Pane ask again, while it is (nearly) used up; undefined while it isn't. */
  private limited(reserve = 0): number | undefined {
    if (!this.rate || this.rate.resetAt <= this.now()) return undefined;
    return this.rate.remaining <= reserve ? this.rate.resetAt : undefined;
  }

  private async get(route: string, etag?: string): Promise<Answer> {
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
      this.rate = { remaining, limit: Number.isFinite(limit) ? limit : 0, resetAt: reset * 1000 };
      await fs.mkdir(this.options.cacheRoot, { recursive: true });
      await writeAtomic(this.ratePath(), JSON.stringify(this.rate)).catch(() => undefined);
    }
    const answer: Answer = { status: response.status, etag: response.headers.get('etag') ?? undefined };
    if (response.status === 200) answer.body = decodeOptionalBoundary(await response.json(), boundary.json);
    return answer;
  }

  private cachePath(owner: string, repo: string, spec: ProfileSourceSpec): string {
    const variant = spec.ref || spec.path ? `@${createHash('sha256').update(`${spec.ref ?? ''}\n${spec.path ?? ''}`).digest('hex').slice(0, 10)}` : '';
    return path.join(this.options.cacheRoot, 'github.com', owner.toLowerCase(), `${repo.toLowerCase()}${variant}.json`);
  }

  private async readCache(file: string): Promise<CacheFile> {
    try { return decodeOptionalBoundary(JSON.parse(await fs.readFile(file, 'utf8')), cacheSchema) ?? {}; }
    catch { return {}; }
  }

  /** The cached listing, as it is, with why it wasn't refreshed. */
  private cached(cache: CacheFile, extra: Partial<SourceListing>): SourceListing {
    const listing: SourceListing = { plugins: cache.plugins ?? [], ...extra };
    if (cache.branch) listing.branch = cache.branch;
    if (cache.treeSha) listing.treeSha = cache.treeSha;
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
    const limitedUntil = this.limited(reserve);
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
      const treeAnswer = await this.get(`/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, sameBranch ? cache.treeEtag : undefined);
      if (treeAnswer.status === 404) return { plugins: [], branch, error: `GitHub has no branch ${branch} in ${owner}/${repo}.` };
      const treeStop = this.rateStop(treeAnswer, cache);
      if (treeStop) return treeStop;
      if (treeAnswer.status === 304 && sameBranch && cache.plugins) {
        cache.refreshedAt = this.now();
        await this.writeCache(file, cache);
        return this.cached(cache, {});
      }
      if (treeAnswer.status !== 200) throw new Error(`GitHub answered ${treeAnswer.status} for the file list`);
      const tree = decodeOptionalBoundary(treeAnswer.body ?? null, treeSchema);
      if (!tree) throw new Error('GitHub\'s file list couldn\'t be read');
      cache.treeEtag = treeAnswer.etag;
      if (sameBranch && cache.treeSha === tree.sha && cache.plugins) {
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
          const answer = await this.get(`/repos/${owner}/${repo}/git/blobs/${entry.sha}`);
          const blob = answer.status === 200 ? decodeOptionalBoundary(answer.body ?? null, blobSchema) : undefined;
          if (!blob) throw new Error(`GitHub answered ${answer.status} for ${relative}`);
          const bytes = blob.encoding === 'base64' ? Buffer.from(blob.content.replace(/\s/g, ''), 'base64') : Buffer.from(blob.content, 'utf8');
          if (bytes.length <= CACHED_BLOB_BYTES) kept[entry.sha] = bytes.toString('base64');
          return bytes;
        },
      });
      Object.assign(cache, { branch, treeSha: tree.sha, plugins, refreshedAt: this.now(), blobs: kept });
      await this.writeCache(file, cache);
      return this.cached(cache, tree.truncated ? { error: `GitHub listed only part of ${owner}/${repo}'s files, so some plugins may be missing.` } : {});
    } catch (error) {
      return this.cached(cache, { error: `Pane couldn't list ${owner}/${repo} from GitHub (${reasonOf(error)})${cache.plugins ? ', so it shows what it listed before' : ''}.` });
    }
  }

  /** The cached listing when GitHub refused for its rate limit. */
  private rateStop(answer: Answer, cache: CacheFile): SourceListing | undefined {
    if (answer.status !== 403 && answer.status !== 429) return undefined;
    const resetAt = this.rate?.resetAt && this.rate.resetAt > this.now() ? this.rate.resetAt : this.now() + 60 * 60_000;
    if (this.rate && this.rate.remaining > 0 && answer.status === 403) return undefined;
    return this.cached(cache, { refreshesAt: resetAt, error: this.rateLimitedError(resetAt) });
  }

  private async writeCache(file: string, cache: CacheFile): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, JSON.stringify(cache));
  }
}
