import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';

/**
 * Profile plugins (T-164 rev 2, P-1, P-3, P-15): who manages each installed Agent Farm plugin.
 * `plugin`: someone else's (Greenfield, dcouple, …), read-only, updated only when you press Update.
 * `me`: yours to change, a fork or a plugin made in Pane, with its own Git history under
 * `<PANE_DIR>/agent-farm/forks/<plugin>.git` (P-2). Kept per plugin in sync.json, on its
 * ProfileSyncRecord, behind the Profiles switch.
 */
export type PluginManagedBy = 'plugin' | 'me';

/**
 * Where a plugin comes from: a commit of a Git repository (and the plugin's folder in it, when it
 * isn't the repository's root), or a folder on this computer. Absent: no source (made in Pane).
 */
export type PluginSource =
  | { repository: string; commit: string; path?: string }
  | { path: string };

/** The version a fork started from: the installed version, and its commit when the source names one. */
export interface PluginBase {
  version: string;
  commit?: string;
}

/** A plugin's management state, as main records it and the Profiles screen shows it. */
export interface PluginManagement {
  managedBy: PluginManagedBy;
  source?: PluginSource;
  /** For a fork (`me` with a source): what it was forked from. */
  base?: PluginBase;
  /**
   * The plugin's installed profiles, by name (Q-4: Install and Uninstall work per profile). Absent:
   * every profile in the plugin is installed, as for any plugin from before T-164.
   */
  profiles?: string[];
  /** Versions (or commits) you skipped after a Roll back (P-6), so Update available stays quiet for them. */
  skipped?: string[];
}

/** The repository a source names, when it names one. */
export function sourceRepository(source: PluginSource | undefined): string | undefined {
  return source && 'repository' in source ? source.repository : undefined;
}

/**
 * The repository's owner and name from a GitHub-style URL (`https://github.com/o/r(.git)`,
 * `git@github.com:o/r.git`, `o/r`); undefined for anything else, such as a local path.
 */
export function repositoryName(repository: string): { owner: string; repo: string } | undefined {
  const match = /^(?:https?:\/\/[^/]+\/|git@[^:]+:|ssh:\/\/git@[^/]+\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(repository.trim());
  if (!match || repository.startsWith('/') || repository.startsWith('.')) return undefined;
  return { owner: match[1], repo: match[2] };
}

/** The owner whose name the Profiles screen groups a plugin under: Greenfield for Pane's bundle and greenfield-inc. */
export const GREENFIELD_OWNER = 'Greenfield';

/** How the Profiles screen names a source on this computer: a local repository or folder. */
export const LOCAL_OWNER = 'This computer';

/** A local repository or folder as people read it (QA F2): "a folder on this computer (work/support.git)". */
function folderLabel(location: string): string {
  const parts = location.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
  const tail = parts.slice(-2).join('/');
  return tail ? `a folder on this computer (${tail})` : 'a folder on this computer';
}

/**
 * Who a plugin is from, as the Installed group labels and the opened profile say it (P-9, simplified
 * design): Greenfield for Pane's bundle and greenfield-inc repositories, else the repository's owner,
 * else This computer for a local repository or folder. Undefined when it has no source.
 */
export function pluginOwner(management: Pick<PluginManagement, 'source'>, bundled: boolean): string | undefined {
  if (bundled) return GREENFIELD_OWNER;
  const repository = sourceRepository(management.source);
  if (repository) {
    const name = repositoryName(repository);
    if (!name) return LOCAL_OWNER;
    return name.owner.toLowerCase() === 'greenfield-inc' ? GREENFIELD_OWNER : name.owner;
  }
  return management.source && 'path' in management.source && management.source.path ? LOCAL_OWNER : undefined;
}

/** `owner/repo` for a GitHub-style repository; a local repository or folder says it is on this computer. */
export function sourceLabel(source: PluginSource | undefined): string | undefined {
  const repository = sourceRepository(source);
  if (!repository) return source && 'path' in source && source.path ? folderLabel(source.path) : undefined;
  const name = repositoryName(repository);
  return name ? `${name.owner}/${name.repo}` : folderLabel(repository);
}

// The repository shape first: a source with a repository may name a path too.
export const pluginSourceSchema: BoundarySchema<PluginSource> = boundary.union(
  boundary.object({ repository: boundary.nonEmptyString, commit: boundary.string, path: boundary.optional(boundary.string) }),
  boundary.object({ path: boundary.nonEmptyString }),
);

export const pluginBaseSchema: BoundarySchema<PluginBase> = boundary.object({
  version: boundary.string,
  commit: boundary.optional(boundary.string),
});

export const pluginManagementSchema: BoundarySchema<PluginManagement> = boundary.object({
  managedBy: boundary.enumeration('plugin', 'me'),
  source: boundary.optional(pluginSourceSchema),
  base: boundary.optional(pluginBaseSchema),
  profiles: boundary.optional(boundary.array(boundary.string)),
  skipped: boundary.optional(boundary.array(boundary.string)),
});

/** The one-time "moved to Mine" notice the migration pass leaves (P-15, R19 restyled). */
export interface PluginMigrationNotice {
  /** Plugins the pass made yours, with what it found. */
  moved: PluginMigrationMove[];
}

export interface PluginMigrationMove {
  plugin: string;
  /** Why it became yours: you'd edited it, or it has no source (made in Pane, or a plain folder). */
  reason: 'edited' | 'no-source';
  /** Where it was forked from, as `owner/repo` or a folder; absent for no source. */
  from?: string;
}

export const pluginMigrationNoticeSchema: BoundarySchema<PluginMigrationNotice> = boundary.object({
  moved: boundary.array(boundary.object({
    plugin: boundary.nonEmptyString,
    reason: boundary.enumeration('edited', 'no-source'),
    from: boundary.optional(boundary.string),
  })),
});
