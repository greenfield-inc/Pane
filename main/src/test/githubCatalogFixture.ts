import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { runGit, type GitRunner } from '../services/agentFarm/pluginManagement';
import type { GitHubFetch } from '../services/agentFarm/catalog/githubCatalog';
import type { JsonValue } from '../../../shared/validation/boundaryDecoder';

/**
 * A GitHub repository for Browse profiles tests (T-164 Phase 4), with no network: a real Git
 * repository made from a fixture folder (a bare copy stands in for the GitHub remote, for installs),
 * and a `fetch` that answers the REST calls Pane's catalog makes in GitHub's own shapes and headers
 * (`/repos/{o}/{r}`, `/git/trees/{branch}?recursive=1`, `/git/blobs/{sha}`, `/user`), from that
 * repository: ETags, 304 for a matching If-None-Match, 404 for a private one, and an hourly rate limit
 * that answers 403 once used up. Every request is recorded so tests can count and inspect them.
 */

export interface RecordedRequest {
  route: string;
  conditional: boolean;
  authorized: boolean;
  status: number;
}

export interface GitHubCatalogFixture {
  owner: string;
  repo: string;
  /** `https://github.com/<owner>/<repo>`, the source's URL in Pane. */
  url: string;
  /** The bare repository installs fetch from in place of GitHub. */
  bare: string;
  fetch: GitHubFetch;
  requests: RecordedRequest[];
  /** A git runner that fetches from the bare repository where Pane asks for the GitHub URL. */
  git: GitRunner;
  /** Requests left this hour; 0 makes GitHub refuse with 403 until `resetAt`. */
  remaining: number;
  resetAt: number;
  /** Answer 404 for the repository, as GitHub does for a private one you can't open. */
  hidden: boolean;
  /** Answer the file list cut short (`truncated: true`, the acme-eng plugin left out), as GitHub does for a large repository. */
  truncated: boolean;
  /** Commits `files` (relative path → content; null removes) on main, in the repository and its bare copy. */
  commit(files: Record<string, string | null>, message?: string): Promise<string>;
  dispose(): void;
}

function etagOf(text: string): string {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) | 0;
  return `"${(hash >>> 0).toString(16)}"`;
}

export async function githubCatalogFixture(options: { owner: string; repo: string; folder: string; login?: string }): Promise<GitHubCatalogFixture> {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'pane-github-fixture-')));
  const work = path.join(root, 'work');
  const bare = path.join(root, `${options.repo}.git`);
  cpSync(options.folder, work, { recursive: true });
  const git = (args: string[], cwd?: string) => runGit(args, { cwd, isolated: true });
  await git(['init', '-q', '--initial-branch=main'], work);
  await git(['add', '-A'], work);
  await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', 'Plugins'], work);
  await git(['clone', '-q', '--bare', work, bare], root);
  const url = `https://github.com/${options.owner}/${options.repo}`;
  const requests: RecordedRequest[] = [];
  const fixture: GitHubCatalogFixture = {
    owner: options.owner,
    repo: options.repo,
    url,
    bare,
    requests,
    remaining: 5000,
    resetAt: Date.now() + 60 * 60_000,
    hidden: false,
    truncated: false,
    git: (args, runOptions) => runGit(args.map(arg => (arg === url || arg === `${url}.git` ? bare : arg)), runOptions),
    fetch: async (address, init) => {
      const route = address.replace('https://api.github.com', '');
      const authorized = !!init.headers.authorization;
      const conditional = !!init.headers['if-none-match'];
      const answer = (status: number, body?: JsonValue, etag?: string) => {
        requests.push({ route, conditional, authorized, status });
        const headers = new Headers({
          'x-ratelimit-limit': authorized ? '5000' : '60',
          'x-ratelimit-remaining': String(fixture.remaining),
          'x-ratelimit-reset': String(Math.floor(fixture.resetAt / 1000)),
        });
        if (etag) headers.set('etag', etag);
        // As GitHub sends it, so Pane's byte cap on an answer is checked against real sizes.
        if (body !== undefined) headers.set('content-length', String(Buffer.byteLength(JSON.stringify(body))));
        return { status, headers, json: async () => body };
      };
      if (fixture.remaining <= 0) return answer(403, { message: 'API rate limit exceeded' });
      const respond = (body: JsonValue) => {
        const etag = etagOf(JSON.stringify(body));
        if (init.headers['if-none-match'] === etag) return answer(304, undefined, etag);
        fixture.remaining -= 1;
        return answer(200, body, etag);
      };
      const base = `/repos/${options.owner}/${options.repo}`;
      if (route === '/user') return authorized && options.login ? respond({ login: options.login }) : answer(401, { message: 'Requires authentication' });
      if (!route.startsWith(base) || fixture.hidden) { fixture.remaining -= 1; return answer(404, { message: 'Not Found' }); }
      const rest = route.slice(base.length);
      if (rest === '') return respond({ full_name: `${options.owner}/${options.repo}`, default_branch: 'main', private: false });
      const head = /^\/git\/ref\/heads\/(.+)$/.exec(rest);
      if (head) {
        const branch = head[1].split('/').map(decodeURIComponent).join('/');
        const sha = (await git(['--git-dir', bare, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`]).catch(() => '')).trim();
        if (!sha) { fixture.remaining -= 1; return answer(404, { message: 'Not Found' }); }
        return respond({ ref: `refs/heads/${branch}`, object: { sha, type: 'commit' } });
      }
      const tree = /^\/git\/trees\/([^?]+)\?recursive=1$/.exec(rest);
      if (tree) {
        const ref = decodeURIComponent(tree[1]);
        const sha = (await git(['--git-dir', bare, 'rev-parse', `${ref}^{tree}`]).catch(() => '')).trim();
        if (!sha) { fixture.remaining -= 1; return answer(404, { message: 'Not Found' }); }
        // As GitHub answers: every file and every folder (`-t`), folders without a size.
        const lines = (await git(['--git-dir', bare, 'ls-tree', '-r', '-t', '-l', sha])).split('\n').filter(Boolean);
        const entries = lines.map(line => {
          const [meta, file] = line.split('\t');
          const [mode, type, blob, size] = meta.trim().split(/\s+/);
          return type === 'tree' ? { path: file, mode, type, sha: blob } : { path: file, mode, type, sha: blob, size: Number(size) };
        });
        if (fixture.truncated) return respond({ sha, truncated: true, tree: entries.filter(entry => !entry.path.includes('acme-eng')) });
        return respond({ sha, truncated: false, tree: entries });
      }
      const blob = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(rest);
      if (blob) {
        const content = await runGit(['--git-dir', bare, 'cat-file', 'blob', blob[1]], { isolated: true });
        // GitHub wraps a blob's base64 every 60 characters.
        const encoded = Buffer.from(content, 'utf8').toString('base64').replace(/.{60}/g, '$&\n');
        return respond({ sha: blob[1], encoding: 'base64', content: encoded, size: Buffer.byteLength(content) });
      }
      fixture.remaining -= 1;
      return answer(404, { message: 'Not Found' });
    },
    commit: async (files, message = 'Change') => {
      for (const [file, content] of Object.entries(files)) {
        const target = path.join(work, ...file.split('/'));
        if (content === null) rmSync(target, { force: true });
        else { mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, content); }
      }
      await git(['add', '-A'], work);
      await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', message], work);
      await git(['push', '-q', bare, 'main'], work);
      return (await git(['rev-parse', 'HEAD'], work)).trim();
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
  return fixture;
}
