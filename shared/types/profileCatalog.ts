import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';
import { GREENFIELD_OWNER, repositoryName } from './pluginManagement';

/**
 * Browse profiles (T-164 rev 2, P-11, P-12, P-13; simplified design state 5): the profiles in your
 * sources, listed without installing them, with a preview, Install and Uninstall per profile (Q-4),
 * and Add source. Main reads GitHub sources through its API without cloning (cached per tree SHA,
 * with ETags) and other Git hosts through a partial clone. Behind the Profiles switch.
 */

/** A source as you name it: a Git repository, on its default branch unless `ref` names one, at its root unless `path` names a folder. */
export interface ProfileSourceSpec {
  /** `https://github.com/<owner>/<repo>` for GitHub; any Git URL (or a local repository) otherwise. */
  repository: string;
  ref?: string;
  path?: string;
}

/**
 * Where a source in Browse comes from: Pane's own bundle source, a source Pane ships in its list of
 * known ones, the source of a plugin you installed, or one you added (the only kind you can remove).
 */
export type ProfileSourceKind = 'pane' | 'known' | 'installed' | 'added';

export interface ProfileCatalogSource extends ProfileSourceSpec {
  /** A stable id: `github.com/<owner>/<repo>`, plus `/<path>` and `@<ref>` when it names them. */
  key: string;
  /** `owner/repo` (and its folder), as the All sources menu says it. */
  label: string;
  /** Who it is from, as cards say it: Greenfield for greenfield-inc, else the repository's owner. */
  owner: string;
  kind: ProfileSourceKind;
  /** The branch it was listed on, and the commit when Pane knows it. */
  branch?: string;
  commit?: string;
  /** Epoch ms of the listing shown. */
  refreshedAt?: number;
  /** When GitHub's rate limit lets Pane refresh it again, while the listing shown is the cached one. */
  refreshesAt?: number;
  /** Why it couldn't be listed (or refreshed) this time, in a sentence. */
  error?: string;
  /** Its page, for Open on GitHub and View files; absent for a host Pane has no page for. */
  webUrl?: string;
}

/** One agent a profile's main agent links to (a subagent), by the name its parent calls it. */
export interface ProfileCatalogAgent {
  alias: string;
  agent: string;
}

export interface ProfileCatalogProfile {
  /** `plugin/profile`. */
  ref: string;
  plugin: string;
  name: string;
  /** The key of the source it is listed from. */
  source: string;
  title?: string;
  description?: string;
  /** Its photo's SVG text, only when it passed the photo allowlist; absent shows initials. */
  photo?: string;
  /** Why its photo was refused, when it has one that was. */
  photoRefused?: string;
  /** The default variant's main agent. */
  harness?: string;
  model?: string;
  effort?: string;
  variants?: string[];
  agents: ProfileCatalogAgent[];
  skills: string[];
  /** Pane's list of known sources recommends it. */
  recommended: boolean;
  /** It shows in Profiles on this computer. */
  installed: boolean;
  /** Its folder on the source's page, for View files. */
  filesUrl?: string;
}

export interface ProfileCatalogPlugin {
  name: string;
  version: string;
  /** Its folder in the repository; empty at the root. */
  path: string;
  source: string;
  profiles: string[];
  /** The version on this computer, when the plugin is installed here. */
  installedVersion?: string;
  /** The Git tree SHA of its folder in this listing: what a preview shows, and what Install from it installs. */
  tree?: string;
}

/**
 * What a preview showed, which Install takes exactly (#1916 review): the source, the plugin's folder in
 * it and that folder's tree, and the source's commit when Pane knew it. A different tree is refused.
 */
export interface ProfileInstallExpect {
  source: string;
  path: string;
  tree: string;
  commit?: string;
}

export interface ProfileInstallOptions {
  /** Bring back your edits from the plugin's kept fork history. */
  restore?: boolean;
  /** The preview's plugin; without it (the CLI), Install takes the plugin as Pane lists it now. */
  expect?: ProfileInstallExpect;
}

/** What Browse shows. */
export interface ProfileCatalog {
  sources: ProfileCatalogSource[];
  plugins: ProfileCatalogPlugin[];
  profiles: ProfileCatalogProfile[];
  github: ProfileCatalogGitHub;
  /** Plugins you managed and uninstalled whose edits Pane keeps for 30 days, which Install offers back. */
  removedForks: ProfileRemovedFork[];
}

export interface ProfileCatalogGitHub {
  /** Pane asks GitHub with gh's token. */
  signedIn: boolean;
  /** GitHub's requests left this hour, and when the count resets (epoch ms), from its last answer. */
  remaining?: number;
  limit?: number;
  resetAt?: number;
}

export interface ProfileRemovedFork {
  plugin: string;
  removedAt: number;
  /** When Pane deletes it. */
  expiresAt: number;
  /** A restore began and hasn't finished: Install with your edits picks it up again. */
  restoring?: boolean;
}

/** Add source's look-up, before anything is saved (P-13, R17). */
export type ProfileSourceLookup =
  | { kind: 'found'; source: ProfileSourceSpec; key: string; label: string; branch: string; commit?: string; plugins: { name: string; profiles: string[] }[] }
  | { kind: 'not-found'; label: string; signedIn: boolean; account?: string }
  | { kind: 'no-plugins'; label: string; branch: string; commit?: string }
  | { kind: 'already-added'; label: string; key: string };

export interface ProfileInstallResult {
  plugin: string;
  /** The profile you installed, `plugin/profile`. */
  profile: string;
  version: string;
  /** The plugin's profiles that show in Profiles now. */
  profiles: string[];
  /** The plugin was fetched (it wasn't here yet); installing another of its profiles needs no download. */
  downloaded: boolean;
  /** Your edits from the plugin's kept fork history came back. */
  restored: boolean;
}

export interface ProfileUninstallResult {
  plugin: string;
  /** The profiles that left Profiles, `plugin/profile`. */
  removed: string[];
  /** The plugin's files went too (its last profile, or the whole plugin). */
  pluginRemoved: boolean;
  /** Where your fork's history is kept for 30 days, for a plugin you managed. */
  keptFork?: string;
}

/** The added sources that sync to your other computers (P-3, P-13): newest save wins, like a plugin's record. */
export interface ProfileSourcesRecord {
  sources: ProfileSourceSpec[];
  savedAt: number;
  machine: string;
}

/** Install and uninstall by name: `plugin/profile`, or a plugin's name for the whole plugin. */
export const PROFILE_REF_PATTERN = /^[a-z][a-z0-9_-]*(?:\/[a-z][a-z0-9_-]*)?$/;

export const profileSourceSpecSchema: BoundarySchema<ProfileSourceSpec> = boundary.object({
  repository: boundary.nonEmptyString,
  ref: boundary.optional(boundary.string),
  path: boundary.optional(boundary.string),
});

export const profileSourcesRecordSchema: BoundarySchema<ProfileSourcesRecord> = boundary.object({
  sources: boundary.array(profileSourceSpecSchema),
  savedAt: boundary.refine(boundary.number, value => Number.isFinite(value) && value >= 0, 'expected a time in ms'),
  machine: boundary.string,
});

const sourceSchema: BoundarySchema<ProfileCatalogSource> = boundary.object({
  repository: boundary.nonEmptyString,
  ref: boundary.optional(boundary.string),
  path: boundary.optional(boundary.string),
  key: boundary.nonEmptyString,
  label: boundary.string,
  owner: boundary.string,
  kind: boundary.enumeration('pane', 'known', 'installed', 'added'),
  branch: boundary.optional(boundary.string),
  commit: boundary.optional(boundary.string),
  refreshedAt: boundary.optional(boundary.number),
  refreshesAt: boundary.optional(boundary.number),
  error: boundary.optional(boundary.string),
  webUrl: boundary.optional(boundary.string),
});

const profileSchema: BoundarySchema<ProfileCatalogProfile> = boundary.object({
  ref: boundary.nonEmptyString,
  plugin: boundary.nonEmptyString,
  name: boundary.nonEmptyString,
  source: boundary.string,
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
  recommended: boundary.boolean,
  installed: boundary.boolean,
  filesUrl: boundary.optional(boundary.string),
});

export const profileCatalogSchema: BoundarySchema<ProfileCatalog> = boundary.object({
  sources: boundary.array(sourceSchema),
  plugins: boundary.array(boundary.object({
    name: boundary.nonEmptyString,
    version: boundary.string,
    path: boundary.string,
    source: boundary.string,
    profiles: boundary.array(boundary.string),
    installedVersion: boundary.optional(boundary.string),
    tree: boundary.optional(boundary.string),
  })),
  profiles: boundary.array(profileSchema),
  github: boundary.object({
    signedIn: boundary.boolean,
    remaining: boundary.optional(boundary.number),
    limit: boundary.optional(boundary.number),
    resetAt: boundary.optional(boundary.number),
  }),
  removedForks: boundary.array(boundary.object({ plugin: boundary.string, removedAt: boundary.number, expiresAt: boundary.number, restoring: boundary.optional(boundary.boolean) })),
});

/** Install's options as the renderer sends them. */
export const profileInstallOptionsSchema: BoundarySchema<ProfileInstallOptions> = boundary.object({
  restore: boundary.optional(boundary.boolean),
  expect: boundary.optional(boundary.object({
    source: boundary.string,
    path: boundary.string,
    tree: boundary.nonEmptyString,
    commit: boundary.optional(boundary.string),
  })),
});

export const profileSourceLookupSchema: BoundarySchema<ProfileSourceLookup> = boundary.union(
  boundary.object({
    kind: boundary.literal('found'),
    source: profileSourceSpecSchema,
    key: boundary.string,
    label: boundary.string,
    branch: boundary.string,
    commit: boundary.optional(boundary.string),
    plugins: boundary.array(boundary.object({ name: boundary.string, profiles: boundary.array(boundary.string) })),
  }),
  boundary.object({ kind: boundary.literal('not-found'), label: boundary.string, signedIn: boundary.boolean, account: boundary.optional(boundary.string) }),
  boundary.object({ kind: boundary.literal('no-plugins'), label: boundary.string, branch: boundary.string, commit: boundary.optional(boundary.string) }),
  boundary.object({ kind: boundary.literal('already-added'), label: boundary.string, key: boundary.string }),
);

export const profileInstallResultSchema: BoundarySchema<ProfileInstallResult> = boundary.object({
  plugin: boundary.string,
  profile: boundary.string,
  version: boundary.string,
  profiles: boundary.array(boundary.string),
  downloaded: boundary.boolean,
  restored: boundary.boolean,
});

export const profileUninstallResultSchema: BoundarySchema<ProfileUninstallResult> = boundary.object({
  plugin: boundary.string,
  removed: boundary.array(boundary.string),
  pluginRemoved: boundary.boolean,
  keptFork: boundary.optional(boundary.string),
});

/** A GitHub repository's owner and name, when `repository` is on github.com (an https, ssh or owner/repo form). */
export function githubRepository(repository: string): { owner: string; repo: string } | undefined {
  const trimmed = repository.trim();
  if (/^(?:https?:\/\/|ssh:\/\/|git@)/.test(trimmed) && !/^(?:https?:\/\/(?:www\.)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)/i.test(trimmed)) return undefined;
  return repositoryName(trimmed);
}

/** A source's stable key: `github.com/<owner>/<repo>` (lowercased) or the repository, plus `/<path>` and `@<ref>`. */
export function sourceKey(spec: ProfileSourceSpec): string {
  const github = githubRepository(spec.repository);
  const base = github ? `github.com/${github.owner}/${github.repo}`.toLowerCase() : spec.repository.trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const folder = spec.path ? `/${spec.path.replace(/^\/+|\/+$/g, '')}` : '';
  return `${base}${folder}${spec.ref ? `@${spec.ref}` : ''}`;
}

/** `owner/repo` (and its folder) for GitHub, else the repository as given. */
export function sourceSpecLabel(spec: ProfileSourceSpec): string {
  const github = githubRepository(spec.repository);
  const base = github ? `${github.owner}/${github.repo}` : spec.repository;
  return spec.path ? `${base}/${spec.path.replace(/^\/+|\/+$/g, '')}` : base;
}

/** Who a source is from: Greenfield for greenfield-inc, else its GitHub owner, else its host and path. */
export function sourceSpecOwner(spec: ProfileSourceSpec): string {
  const github = githubRepository(spec.repository);
  if (!github) return spec.repository.replace(/^[a-z]+:\/\//i, '').replace(/^git@/, '').split(/[/:]/)[0] || spec.repository;
  return github.owner.toLowerCase() === 'greenfield-inc' ? GREENFIELD_OWNER : github.owner;
}

/**
 * What you typed into Add source, as a source (P-13): a GitHub URL, `owner/repo`, or a `/tree/<branch>/<path>`
 * link; another host's Git URL; or a local repository's absolute path. Undefined for anything else.
 */
export function parseSourceInput(input: string): ProfileSourceSpec | undefined {
  const text = input.trim();
  if (!text) return undefined;
  const tree = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/tree\/([^/?#]+)(?:\/([^?#]*?))?)?\/?(?:[?#].*)?$/i.exec(text);
  if (tree) {
    const spec: ProfileSourceSpec = { repository: `https://github.com/${tree[1]}/${tree[2]}` };
    if (tree[3]) spec.ref = decodeURIComponent(tree[3]);
    const folder = tree[4]?.replace(/^\/+|\/+$/g, '');
    if (folder) spec.path = decodeURIComponent(folder);
    return spec;
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(text) && !text.startsWith('.')) {
    const [owner, repo] = text.split('/');
    return { repository: `https://github.com/${owner}/${repo.replace(/\.git$/, '')}` };
  }
  if (/^git@github\.com:/i.test(text) || /^ssh:\/\/git@github\.com\//i.test(text)) {
    const name = repositoryName(text);
    return name ? { repository: `https://github.com/${name.owner}/${name.repo}` } : undefined;
  }
  if (/^(?:https?|ssh|git|file):\/\/\S+$/i.test(text) || /^[\w.-]+@[\w.-]+:\S+$/.test(text) || /^\/\S*$/.test(text)) return { repository: text };
  return undefined;
}
