import { createHash } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { reasonOf } from '../../../../../shared/paneError';
import type { ProfileSourceSpec } from '../../../../../shared/types/profileCatalog';
import { boundary, decodeOptionalBoundary, type BoundarySchema } from '../../../../../shared/validation/boundaryDecoder';
import { runGit, type GitRunner } from '../pluginManagement';
import { writeAtomic } from '../profileEditor';
import { SourceReadFailed, readCatalog, type ListedPlugin } from './catalogParse';
import { listedPluginsSchema, type SourceListing } from './githubCatalog';

/**
 * Lists a source on a Git host other than GitHub (T-164 P-11) through a partial clone: `git clone
 * --depth 1 --filter=blob:none --no-checkout` into `<PANE_DIR>/agent-farm/catalog/git/<id>/`, so only
 * the commit and its trees arrive, then `git cat-file` reads just the files the listing needs (each
 * fetched on demand). A refresh first asks `git ls-remote` for the branch's head and reads nothing when
 * it hasn't moved. Uses git's own credentials and never waits on a prompt.
 */

const CLONE_TIMEOUT_MS = 120_000;
/** The cache's format: one written before each plugin carried its folder tree is listed again. */
const CACHE_FORMAT = 2;

interface GitCacheFile {
  format?: number;
  branch: string;
  commit: string;
  plugins: ListedPlugin[];
  refreshedAt: number;
}

const cacheSchema: BoundarySchema<GitCacheFile> = boundary.object({
  format: boundary.optional(boundary.number),
  branch: boundary.string,
  commit: boundary.string,
  plugins: listedPluginsSchema,
  refreshedAt: boundary.number,
});

export interface GitCatalogOptions {
  cacheRoot: string;
  git?: GitRunner;
  now?: () => number;
}

/** The source's branch and its head: `ref`, else the remote's HEAD. */
async function remoteHead(git: GitRunner, spec: ProfileSourceSpec): Promise<{ branch: string; commit: string }> {
  const out = await git(['ls-remote', '--symref', spec.repository, spec.ref ? spec.ref : 'HEAD'], { isolated: false, timeoutMs: CLONE_TIMEOUT_MS });
  const lines = out.split('\n').map(line => line.trim()).filter(Boolean);
  const symref = lines.find(line => line.startsWith('ref: '));
  const branch = spec.ref ?? (symref ? symref.slice('ref: '.length).split(/\s+/)[0].replace(/^refs\/heads\//, '') : 'HEAD');
  const head = lines.find(line => !line.startsWith('ref: '));
  const commit = head?.split(/\s+/)[0];
  if (!commit) throw new Error(spec.ref ? `it has no branch ${spec.ref}` : 'it has no commits');
  return { branch, commit };
}

export class GitCatalog {
  constructor(private readonly options: GitCatalogOptions) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private folder(spec: ProfileSourceSpec): string {
    const id = createHash('sha256').update(`${spec.repository}\n${spec.ref ?? ''}\n${spec.path ?? ''}`).digest('hex').slice(0, 16);
    return path.join(this.options.cacheRoot, 'git', id);
  }

  async list(spec: ProfileSourceSpec): Promise<SourceListing> {
    const git = this.options.git ?? runGit;
    const folder = this.folder(spec);
    const cacheFile = path.join(folder, 'listing.json');
    let cache: GitCacheFile | undefined;
    try { cache = decodeOptionalBoundary(JSON.parse(await fs.readFile(cacheFile, 'utf8')), cacheSchema); }
    catch { cache = undefined; }
    if (cache?.format !== CACHE_FORMAT) cache = undefined;
    const fromCache = (error?: string): SourceListing => {
      const listing: SourceListing = cache ? { plugins: cache.plugins, branch: cache.branch, commit: cache.commit, refreshedAt: cache.refreshedAt } : { plugins: [] };
      if (error) listing.error = error;
      return listing;
    };
    let head: { branch: string; commit: string };
    try { head = await remoteHead(git, spec); }
    catch (error) {
      if (!cache) return { plugins: [], notFound: true, error: `Pane couldn't reach ${spec.repository} (${reasonOf(error)}).` };
      return fromCache(`Pane couldn't reach ${spec.repository} (${reasonOf(error)}), so it shows what it listed before.`);
    }
    if (cache && cache.commit === head.commit && cache.branch === head.branch) {
      cache.refreshedAt = this.now();
      await writeAtomic(cacheFile, JSON.stringify(cache)).catch(() => undefined);
      return fromCache();
    }
    const clone = path.join(folder, 'clone.git');
    try {
      await fs.rm(clone, { recursive: true, force: true });
      await fs.mkdir(folder, { recursive: true });
      const branchArgs = head.branch !== 'HEAD' ? ['--branch', head.branch] : [];
      await git(['clone', '-q', '--bare', '--depth', '1', '--filter=blob:none', '--no-tags', ...branchArgs, spec.repository, clone], { isolated: false, timeoutMs: CLONE_TIMEOUT_MS });
      const commit = (await git(['--git-dir', clone, 'rev-parse', 'HEAD'], { isolated: true })).trim();
      const prefix = (spec.path ?? '').replace(/^\/+|\/+$/g, '');
      const listed = (await git(['--git-dir', clone, 'ls-tree', '-r', '--name-only', '-z', 'HEAD', ...(prefix ? ['--', prefix] : [])], { isolated: true })).split('\0').filter(Boolean);
      const paths = listed.map(file => (prefix ? file.slice(prefix.length + 1) : file)).filter(Boolean);
      const plugins = await readCatalog({
        paths,
        // A blob the partial clone doesn't have yet is fetched from the remote here, with your credentials.
        // A read that fails (the remote went away) stops the listing, which keeps the one before (#1916 review).
        read: async relative => {
          try { return Buffer.from(await git(['--git-dir', clone, 'cat-file', 'blob', `HEAD:${prefix ? `${prefix}/` : ''}${relative}`], { isolated: false, timeoutMs: CLONE_TIMEOUT_MS }), 'utf8'); }
          catch (error) { throw new SourceReadFailed(`git couldn't read ${relative} from ${spec.repository} (${reasonOf(error)})`); }
        },
      });
      // Each plugin's folder tree at this commit, so Install takes only exactly what this listing shows.
      for (const plugin of plugins) {
        const at = [prefix, plugin.path].filter(Boolean).join('/');
        plugin.tree = (await git(['--git-dir', clone, 'rev-parse', at ? `HEAD:${at}` : 'HEAD^{tree}'], { isolated: true })).trim();
      }
      cache = { format: CACHE_FORMAT, branch: head.branch, commit, plugins, refreshedAt: this.now() };
      await writeAtomic(cacheFile, JSON.stringify(cache));
      return fromCache();
    } catch (error) {
      return fromCache(`Pane couldn't list ${spec.repository} (${reasonOf(error)})${cache ? ', so it shows what it listed before' : ''}.`);
    }
  }
}
