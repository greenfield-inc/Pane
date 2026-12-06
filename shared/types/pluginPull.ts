import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';
import { profilePluginSchema, type ProfilePlugin } from './profileEditor';

/**
 * Pull from source and Propose changes for a plugin you manage (T-164 rev 2, P-14; sheets R9 and R10;
 * simplified design state 7). Both run only when you press them: Pane reads the source to say how
 * many new changes it has, and nothing merges until Pull; Propose changes opens a pull request (or
 * saves a patch) and never changes your copy.
 */

/** Where a fork's newer version comes from: a Git repository's default branch, or for greenfield, Pane's bundle (Q-2). */
export type PluginUpstreamKind = 'repository' | 'bundle';

/** What the opened fork's card says about its source. */
export interface PluginUpstream {
  plugin: string;
  kind: PluginUpstreamKind;
  /** The source as people read it: `owner/repo`, or "Pane" for the bundle. */
  source: string;
  /** What your copy started from (a short commit, or a version for the bundle). */
  from: string;
  /** The source's newest (a short commit, or the bundle's version). */
  to: string;
  /** The source's full head commit, which Pull merges (absent for the bundle). */
  head?: string;
  /** New changes since your copy's base: commits touching the plugin, or changed files for the bundle. 0: none. */
  changes: number;
  /** Your copy holds exactly the source's files: nothing of yours is left, so Go back to the original loses nothing. */
  matches: boolean;
  /** The last pull, while Undo pull can still put everything back (nothing saved since). */
  lastPull?: PluginLastPull;
  /** When Pane read the source (ms since the epoch). */
  checkedAt: number;
}

export interface PluginLastPull {
  /** How many of the source's changes it brought in. */
  changes: number;
  at: number;
}

/** How one file comes in, as the pull sheet lists it. */
export type PluginPullFileStatus =
  /** Only the source changed it. */
  | 'clean'
  /** You both changed it, in different places: Git merges it. */
  | 'merged'
  /** New in the source. */
  | 'added'
  /** The source removed it. */
  | 'removed'
  /** You both changed the same lines (or one changed it and the other removed it): it needs you. */
  | 'conflict';

/** The two sides of a conflict and Git's merged result with conflict markers. Null: that side removed the file. */
export interface PluginPullConflict {
  mine: string | null;
  source: string | null;
  /** Git's result with <<<<<<< ======= >>>>>>> markers, which Edit result starts from. */
  merged: string;
  /** The union of both sides, which Keep both takes. */
  both: string;
  /** A file Git can't merge as text: only Keep mine and Take source. */
  binary: boolean;
}

export interface PluginPullFile {
  path: string;
  status: PluginPullFileStatus;
  /** The source's change to the file, as a unified diff ('' for a binary file). */
  diff: string;
  conflict?: PluginPullConflict;
}

/** What Review changes shows (R9): every file the source changed, and how each merges. */
export interface PluginPullPreview {
  plugin: string;
  kind: PluginUpstreamKind;
  source: string;
  from: string;
  to: string;
  /** What Pull merges: the head commit, or the bundle's version. Pull refuses when the source moved since. */
  target: string;
  changes: number;
  /** Files you changed since your copy's base. */
  yours: number;
  files: PluginPullFile[];
}

/** What you chose for one conflicted file: Keep mine, Take source, Keep both, or Edit result with its text. */
export type PluginPullChoice = 'mine' | 'source' | 'both' | 'edit';

export interface PluginPullResolution {
  path: string;
  choice: PluginPullChoice;
  /** The edited result, for 'edit'. */
  content?: string;
}

export interface PluginPullResult {
  plugin: ProfilePlugin;
  upstream: PluginUpstream;
}

/** One file Propose changes can send, with its line counts against your copy's base. */
export interface PluginProposalFile {
  path: string;
  added: number;
  removed: number;
  /** 'added' and 'removed' are whole files. */
  status: 'modified' | 'added' | 'removed';
}

/** What the Propose changes sheet (R10) is prefilled with. */
export interface PluginProposal {
  plugin: string;
  /** The repository the pull request goes to, `owner/repo`. */
  repository: string;
  /** The plugin's folder in it ('' at the top). */
  path: string;
  files: PluginProposalFile[];
  /** gh is installed and signed in to github.com. */
  signedIn: boolean;
  /** The GitHub account gh is signed in as. */
  account?: string;
  title: string;
  body: string;
}

export interface PluginProposeRequest {
  title: string;
  body: string;
  /** The files to send, a subset of the proposal's. */
  files: string[];
}

/** A pull request opened, or (signed out) a patch saved and GitHub's compare page opened. */
export type PluginProposeResult =
  | { kind: 'pull-request'; url: string; branch: string }
  | { kind: 'patch'; file: string; compareUrl: string };

const lastPullSchema = boundary.object({ changes: boundary.number, at: boundary.number });

export const pluginUpstreamSchema: BoundarySchema<PluginUpstream> = boundary.object({
  plugin: boundary.string,
  kind: boundary.enumeration('repository', 'bundle'),
  source: boundary.string,
  from: boundary.string,
  to: boundary.string,
  head: boundary.optional(boundary.string),
  changes: boundary.number,
  matches: boundary.boolean,
  lastPull: boundary.optional(lastPullSchema),
  checkedAt: boundary.number,
});

const conflictSchema: BoundarySchema<PluginPullConflict> = boundary.object({
  mine: boundary.nullable(boundary.string),
  source: boundary.nullable(boundary.string),
  merged: boundary.string,
  both: boundary.string,
  binary: boundary.boolean,
});

export const pluginPullPreviewSchema: BoundarySchema<PluginPullPreview> = boundary.object({
  plugin: boundary.string,
  kind: boundary.enumeration('repository', 'bundle'),
  source: boundary.string,
  from: boundary.string,
  to: boundary.string,
  target: boundary.string,
  changes: boundary.number,
  yours: boundary.number,
  files: boundary.array(boundary.object({
    path: boundary.string,
    status: boundary.enumeration('clean', 'merged', 'added', 'removed', 'conflict'),
    diff: boundary.string,
    conflict: boundary.optional(conflictSchema),
  })),
});

export const pluginPullResolutionsSchema: BoundarySchema<PluginPullResolution[]> = boundary.array(boundary.object({
  path: boundary.nonEmptyString,
  choice: boundary.enumeration('mine', 'source', 'both', 'edit'),
  content: boundary.optional(boundary.string),
}));

export const pluginPullResultSchema: BoundarySchema<PluginPullResult> = boundary.object({
  plugin: profilePluginSchema,
  upstream: pluginUpstreamSchema,
});

export const pluginProposalSchema: BoundarySchema<PluginProposal> = boundary.object({
  plugin: boundary.string,
  repository: boundary.string,
  path: boundary.string,
  files: boundary.array(boundary.object({
    path: boundary.string,
    added: boundary.number,
    removed: boundary.number,
    status: boundary.enumeration('modified', 'added', 'removed'),
  })),
  signedIn: boundary.boolean,
  account: boundary.optional(boundary.string),
  title: boundary.string,
  body: boundary.string,
});

export const pluginProposeRequestSchema: BoundarySchema<PluginProposeRequest> = boundary.object({
  title: boundary.nonEmptyString,
  body: boundary.string,
  files: boundary.array(boundary.nonEmptyString),
});

export const pluginProposeResultSchema: BoundarySchema<PluginProposeResult> = boundary.union(
  boundary.object({ kind: boundary.literal('pull-request'), url: boundary.string, branch: boundary.string }),
  boundary.object({ kind: boundary.literal('patch'), file: boundary.string, compareUrl: boundary.string }),
);

/** Whether a text still holds a conflict marker line, so Pull stays off until it's resolved. */
export function hasConflictMarkers(text: string): boolean {
  return /^(<{7}|={7}|>{7})(?: |$)/m.test(text);
}

/** A proposal's title and description: the commit message and the pull request's text. */
export interface PluginProposalText {
  title: string;
  body: string;
}

/**
 * The Propose changes sheet's default title and description for the files being sent (R10). Main
 * prefills it from every changed file; the sheet makes it again from the files still chosen, so an
 * unchecked file is never named in what goes out (review 6209439263).
 */
export function proposalText(plugin: string, files: PluginProposalFile[]): PluginProposalText {
  const title = files.length === 1 ? `${plugin}: update ${files[0].path}` : `${plugin}: update ${files.length} files`;
  const body = [
    `Changes to ${plugin} made in Pane.`,
    '',
    ...files.map(file => `- ${file.path} (${file.status === 'added' ? 'new, ' : file.status === 'removed' ? 'removed, ' : ''}+${file.added} −${file.removed})`),
  ].join('\n');
  return { title, body };
}
