import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';

/**
 * The profile gallery: profiles other people published in the registry named by `registry.url` in
 * `<PANE_DIR>/agent-farm/settings.json`. Agent Farm installs, updates and checks them; what it can do and
 * what waits is said in its words (`--preview --json`, `installed --json`). All text in here is a
 * stranger's, with hidden characters already written out: show it as text only.
 */

/** `@publisher/name`. */
export const GALLERY_PROFILE = /^@[a-z][a-z0-9_-]{0,63}\/([a-z][a-z0-9_-]{0,63})$/;

const optionalString = boundary.optional(boundary.string);
const strings = boundary.array(boundary.string);

/** Agent Farm's words, with the profile's own marked. */
const wordsSchema = boundary.array(boundary.union(boundary.string, boundary.object({ theirs: boundary.string })));
export type GalleryWords = ReturnType<typeof wordsSchema.decode>;

const powerSchema = boundary.object({
  kind: boundary.string,
  title: wordsSchema,
  /** The exact command, address or tool. */
  code: optionalString,
  more: boundary.optional(wordsSchema),
  file: optionalString,
});
export type GalleryPower = ReturnType<typeof powerSchema.decode>;

/** What installing a version would do; `from` is the version here now. */
export const galleryPreviewSchema = boundary.object({
  schema: boundary.literal(1),
  profile: boundary.string,
  version: boundary.string,
  fingerprint: boundary.string,
  from: optionalString,
  fresh: boundary.array(powerSchema),
  kept: boundary.array(powerSchema),
  flags: boundary.array(boundary.object({ file: boundary.string, line: boundary.number, kind: boundary.string })),
  clashes: strings,
  changes: boundary.array(boundary.object({ file: boundary.string, change: boundary.enumeration('new', 'changed', 'removed'), before: optionalString, after: optionalString })),
});
export type GalleryPreview = ReturnType<typeof galleryPreviewSchema.decode>;

const installedSchema = boundary.object({
  /** The plugin's name here. */
  name: boundary.string,
  profile: boundary.string,
  version: boundary.string,
  follows: boundary.boolean,
  pinned: boundary.boolean,
  /** Files changed here since the install. */
  edited: strings,
  /** Why its version was pulled, which switched it off. */
  off: optionalString,
  /** An update that waits for the person. `merged`: the clash is merged and only its powers are left to accept. */
  waiting: boundary.optional(boundary.object({
    version: boundary.string,
    fingerprint: boundary.string,
    fresh: boundary.array(powerSchema),
    clashes: strings,
    merged: boundary.optional(boundary.boolean),
    /** The guide an agent follows to merge the clashing files. */
    merge: boundary.string,
  })),
});
export type GalleryInstalled = ReturnType<typeof installedSchema.decode>;
export const galleryInstalledSchema = boundary.object({ schema: boundary.literal(1), profiles: boundary.array(installedSchema) });

/** Whether a registry is set, and what is installed from it. */
export interface GalleryState { on: boolean; installed: GalleryInstalled[]; error?: string }
export const galleryStateSchema: BoundarySchema<GalleryState> = boundary.object({ on: boundary.boolean, installed: boundary.array(installedSchema), error: optionalString });

export const galleryListedSchema = boundary.object({
  profile: boundary.string,
  title: boundary.string,
  description: boundary.string,
  version: boundary.string,
  featured: boundary.boolean,
  verified: boundary.boolean,
});
export type GalleryListed = ReturnType<typeof galleryListedSchema.decode>;
export const gallerySearchSchema = boundary.object({ profiles: boundary.array(galleryListedSchema) });

export const galleryPageSchema = boundary.object({
  profile: boundary.string,
  title: boundary.nullable(boundary.string),
  description: boundary.nullable(boundary.string),
  publisher: boundary.object({ name: boundary.string, verified: boundary.boolean }),
  featured: boundary.boolean,
  current_version: boundary.nullable(boundary.string),
  versions: boundary.array(boundary.object({
    version: boundary.string,
    status: boundary.string,
    notes: boundary.string,
    live_at: boundary.nullable(boundary.string),
    pull_reason: boundary.optional(boundary.nullable(boundary.string)),
  })),
});
export type GalleryPage = ReturnType<typeof galleryPageSchema.decode>;

/** "Night shift" for `@night-owls/night-shift`: a gallery profile goes by its name, not its title. */
export function galleryName(profile: string): string {
  const name = (GALLERY_PROFILE.exec(profile)?.[1] ?? profile).replace(/[-_]+/g, ' ');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** How many profiles one search answer holds; a full one may have more after it. */
export const GALLERY_PAGE_SIZE = 50;

const wordsText = (words: GalleryWords): string => words.map(word => (word instanceof Object ? `“${word.theirs.replace(/"/g, "'")}”` : word)).join('');
/** One power on one line. */
export const galleryPowerText = ({ title, code, more, file }: GalleryPower): string =>
  `${wordsText(title)}${code ? `: ${code}` : ''}${more ? `, ${wordsText(more)}` : ''}${file ? ` (${file})` : ''}`;
