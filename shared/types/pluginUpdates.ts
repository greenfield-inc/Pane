import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';
import type { ProfileSyncRecord } from './profileSync';

/**
 * Profile plugin updates (T-164 rev 2 P-4, P-5, P-6, P-8; simplified concept C states 2–4). Pane
 * checks each plugin's source at start, every 6 hours and when asked, and never installs on its own:
 * an update installs when the person presses Update (or Update all, or asks an agent to run
 * `runpane profiles update`). Kept per computer in `<PANE_DIR>/agent-farm/updates.json`. Updates and
 * Roll backs never sync (P-3, D-517): the plugin's sync record keeps its save, so the version, its
 * source commit and the versions skipped are each computer's own (see `versionStaysLocal`).
 */

/** One commit an update brings, newest first: what the opened profile's "what's new" lists. */
export interface PluginUpdateChange {
  commit: string;
  /** The commit's first line. */
  message: string;
  /** ISO time it was committed, when the source says. */
  date?: string;
}

/** A version of a plugin: its plugin.yaml version and the commit (or Pane bundle key) it came from. */
export interface PluginVersionRef {
  version?: string;
  commit?: string;
}

/** Why an update didn't install: the check that failed, and the file it names when it names one. */
export interface PluginUpdateFailure {
  /** The commit (or bundle key) that failed; Pane doesn't try it again until the source changes. */
  commit: string;
  reason: string;
  file?: string;
  at: number;
}

/** A newer version of a plugin managed by its source. */
export interface PluginUpdate {
  plugin: string;
  from: PluginVersionRef;
  /** What Update installs; `commit` is always set (a Pane bundle key for greenfield). */
  to: PluginVersionRef & { commit: string };
  /** What's new, newest first (at most 20). Empty for greenfield, which comes with Pane. */
  changes: PluginUpdateChange[];
  /** The plugin's installed profiles, which all update together (P-1). */
  profiles: string[];
  /** Pane's own bundle (greenfield, Q-2): its new version came with this Pane. */
  bundled: boolean;
  /** Where the update comes from, as people read it ("greenfield-inc/orchestra", "a folder on this computer (…)"), and the plugin's folder in it. Absent for Pane's bundle. */
  source?: string;
  /** The plugin's files the update changes, relative to the plugin's folder, when the source says (the Update sheet's Show files). */
  files?: string[];
  /** You rolled back from this version (P-6): no dot or banner, only "Update anyway" in the opened profile. */
  skipped: boolean;
  /** The last try at this version didn't pass its checks: the dot stays, with this warning. */
  failed?: PluginUpdateFailure;
}

/** A version kept on this computer for Roll back (P-6: the last 3). */
export interface PluginKeptVersion {
  version: string;
  /** The commit it was packed from, or Pane's bundle key for greenfield. */
  commit: string;
  installedAt: number;
  inUse: boolean;
  skipped: boolean;
}

/** One plugin's outcome in an Update or Roll back. */
export interface PluginUpdateResult {
  plugin: string;
  ok: boolean;
  from: PluginVersionRef;
  to: PluginVersionRef;
  /** The profiles that changed with it. */
  profiles: string[];
  /** Why it didn't install (it failed its checks, or couldn't be fetched); nothing changed. */
  reason?: string;
  file?: string;
}

/** What the last Update or Update all did, for the banner's result line (state 3). */
export interface PluginUpdateRun {
  kind: 'update' | 'rollback';
  results: PluginUpdateResult[];
  at: number;
}

/** A step of one plugin's update, for the progress line: fetch → pack → validate → install (P-5). */
export type PluginUpdateStep = 'fetch' | 'pack' | 'validate' | 'install';

export interface PluginUpdateProgress {
  plugin: string;
  step: PluginUpdateStep;
  /** Its place in an Update all, counted from 1, and how many there are. */
  index: number;
  total: number;
}

/** Pane reinstalled greenfield at start because the copy here no longer passed its checks (P-8). */
export interface PluginReinstallNotice {
  plugin: string;
  reason: string;
  from?: string;
  to?: string;
  at: number;
}

/** Everything the Profiles screen and `runpane profiles updates` show about updates. */
export interface PluginUpdatesState {
  /** Epoch ms of the last check that reached a source; absent before the first. */
  checkedAt?: number;
  checking: boolean;
  /** Every plugin with a newer version, skipped ones included. */
  updates: PluginUpdate[];
  /** Plugins with an update that counts (not skipped): the dots, the banner and the sidebar dot. */
  pending: string[];
  /** Installed profiles of those plugins, as the banner counts them ("Updates for N profiles"). */
  profiles: number;
  /** Kept versions per plugin, newest first. */
  versions: Record<string, PluginKeptVersion[]>;
  /**
   * Plugins you manage (forks) whose source has new commits since their base: information for the
   * opened fork, never counted in the banner or the sidebar dot.
   */
  upstream: Record<string, { commit: string; changes: number }>;
  /** The update in progress, if any. */
  running?: PluginUpdateProgress;
  lastRun?: PluginUpdateRun;
  notice?: PluginReinstallNotice;
}

/** One reviewed update (the Update sheet, review): the plugin and the commit (or bundle key) the person confirmed. */
export interface PluginUpdateTarget {
  plugin: string;
  commit: string;
}

export const pluginUpdateTargetSchema: BoundarySchema<PluginUpdateTarget> = boundary.object({ plugin: boundary.nonEmptyString, commit: boundary.nonEmptyString });

/** The renderer event main sends whenever the state changes. */
export const PLUGIN_UPDATES_CHANGED_EVENT = 'profiles:updates-changed';

/** How often Pane checks for updates while it runs (P-4). */
export const PLUGIN_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** How many installed versions of each plugin Pane keeps for Roll back (P-6). */
export const PLUGIN_VERSIONS_KEPT = 3;

const refSchema: BoundarySchema<PluginVersionRef> = boundary.object({
  version: boundary.optional(boundary.string),
  commit: boundary.optional(boundary.string),
});

const failureSchema: BoundarySchema<PluginUpdateFailure> = boundary.object({
  commit: boundary.string,
  reason: boundary.string,
  file: boundary.optional(boundary.string),
  at: boundary.number,
});

export const pluginUpdateSchema: BoundarySchema<PluginUpdate> = boundary.object({
  plugin: boundary.nonEmptyString,
  from: refSchema,
  to: boundary.object({ version: boundary.optional(boundary.string), commit: boundary.string }),
  changes: boundary.array(boundary.object({ commit: boundary.string, message: boundary.string, date: boundary.optional(boundary.string) })),
  profiles: boundary.array(boundary.string),
  bundled: boundary.boolean,
  source: boundary.optional(boundary.string),
  files: boundary.optional(boundary.array(boundary.string)),
  skipped: boundary.boolean,
  failed: boundary.optional(failureSchema),
});

export const pluginUpdateResultSchema: BoundarySchema<PluginUpdateResult> = boundary.object({
  plugin: boundary.nonEmptyString,
  ok: boundary.boolean,
  from: refSchema,
  to: refSchema,
  profiles: boundary.array(boundary.string),
  reason: boundary.optional(boundary.string),
  file: boundary.optional(boundary.string),
});

export const pluginUpdateRunSchema: BoundarySchema<PluginUpdateRun> = boundary.object({
  kind: boundary.enumeration('update', 'rollback'),
  results: boundary.array(pluginUpdateResultSchema),
  at: boundary.number,
});

const keptVersionSchema: BoundarySchema<PluginKeptVersion> = boundary.object({
  version: boundary.string,
  commit: boundary.string,
  installedAt: boundary.number,
  inUse: boundary.boolean,
  skipped: boundary.boolean,
});

export const pluginReinstallNoticeSchema: BoundarySchema<PluginReinstallNotice> = boundary.object({
  plugin: boundary.nonEmptyString,
  reason: boundary.string,
  from: boundary.optional(boundary.string),
  to: boundary.optional(boundary.string),
  at: boundary.number,
});

export const pluginUpdatesStateSchema: BoundarySchema<PluginUpdatesState> = boundary.object({
  checkedAt: boundary.optional(boundary.number),
  checking: boundary.boolean,
  updates: boundary.array(pluginUpdateSchema),
  pending: boundary.array(boundary.string),
  profiles: boundary.number,
  versions: boundary.record(boundary.array(keptVersionSchema)),
  upstream: boundary.record(boundary.object({ commit: boundary.string, changes: boundary.number })),
  running: boundary.optional(boundary.object({
    plugin: boundary.string,
    step: boundary.enumeration('fetch', 'pack', 'validate', 'install'),
    index: boundary.number,
    total: boundary.number,
  })),
  lastRun: boundary.optional(pluginUpdateRunSchema),
  notice: boundary.optional(pluginReinstallNoticeSchema),
});

/** Whether an update counts toward the dots and the banner: not skipped (P-6). Failed ones still count, with a warning. */
export function updateCounts(update: Pick<PluginUpdate, 'skipped'>): boolean {
  return !update.skipped;
}

/** A version as people read it: `0.1.12`, else the commit's first 7 characters. */
export function versionLabel(ref: PluginVersionRef | undefined): string {
  if (ref?.version) return ref.version;
  if (ref?.commit) return ref.commit.startsWith('bundle-') ? 'the bundled version' : ref.commit.slice(0, 7);
  return 'unknown';
}

/**
 * P-3, D-517: a plugin managed by its source that isn't Pane's own (a `saved` record managed by its
 * plugin) has each computer's own version, as an Update or Roll back there keeps its save. A same
 * save of it is therefore never sent again to make another computer's files match it (Sync now).
 */
export function versionStaysLocal(record: Pick<ProfileSyncRecord, 'state' | 'managedBy'> | undefined): boolean {
  return record?.state === 'saved' && record.managedBy === 'plugin';
}
