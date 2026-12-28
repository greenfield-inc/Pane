import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';
import { accountChoicesSchema, type AccountChoices } from './agentAccounts';

/**
 * Session Groups (docs/SESSIONS.md, "Session Groups"): named sets of Sessions shown as tiles above the
 * list. A Session belongs to one group at most (its `groupId`). The group list, with icons, order and
 * instructions, is kept on every computer and copied between them; the newest change to a group wins.
 */

export type SessionGroupIcon =
  | { kind: 'letter'; letter: string }
  | { kind: 'emoji'; emoji: string }
  /** A square PNG (at most 256 px) or an SVG, as a data URL. */
  | { kind: 'image'; dataUrl: string };

/**
 * The icons a group can pick, in the picker's order, as lucide names. A client that doesn't know a
 * name shows the group's letter, so names can be added; never rename one.
 */
export const SESSION_GROUP_GLYPHS = [
  'store', 'shopping-bag', 'shopping-cart', 'credit-card', 'tag', 'gift', 'package', 'truck', 'warehouse',
  'building-2', 'layers', 'blocks', 'boxes', 'cpu', 'server', 'database', 'cloud', 'code',
  'terminal', 'git-branch', 'bug', 'wrench', 'hammer', 'settings-2', 'shield', 'lock', 'key',
  'globe', 'map', 'compass', 'rocket', 'plane', 'flag', 'target', 'trophy', 'star',
  'heart', 'sparkles', 'zap', 'flame', 'sun', 'moon', 'leaf', 'sprout', 'mountain',
  'coffee', 'music', 'camera', 'palette', 'pen-tool', 'book', 'bookmark', 'file-text', 'folder',
  'inbox', 'mail', 'message-circle', 'life-buoy', 'phone', 'bell', 'calendar', 'clock', 'chart-column',
] as const;
export type SessionGroupGlyphName = typeof SESSION_GROUP_GLYPHS[number];
export const isSessionGroupGlyph = (name: string): name is SessionGroupGlyphName => SESSION_GROUP_GLYPHS.some(glyph => glyph === name);

/**
 * A picked icon, kept beside `icon` rather than as a kind of it: a Pane from before it refuses a
 * whole group list that holds an icon kind it doesn't know, and drops a field it doesn't know. So
 * `icon` holds the letter that Pane shows, and this says which icon stands for that letter here.
 */
export interface SessionGroupGlyph {
  /** The icon's name; null after the icon was taken off again. */
  name: string | null;
  /** The letter in `icon` it stands for. An older Pane that picks another icon changes `icon`, which ends this one. */
  letter: string;
  /** Epoch ms it was picked. Synced on its own, so an older Pane's edit to the group, which loses this field, doesn't lose the icon. */
  at: number;
}

/** A project a group opens new Panes in. `key` is the same on every computer that has the project; `name` is what it was called where it was ticked. */
export interface GroupProject {
  key: string;
  name: string;
}

/** What a group's Sessions may use, beside its secrets. */
export interface SessionGroupPermissions {
  /** The accounts its agents sign in with; a vendor that isn't named uses the computer's default. */
  accounts?: DatedChoice<AccountChoices>;
  /** The only projects its Sessions open new Panes in; null for any. */
  projects?: DatedChoice<GroupProject[] | null>;
}

/** A choice synced on its own, like `glyph`: neither an older Pane's edit to the group nor another choice made elsewhere loses it. */
interface DatedChoice<Choice> {
  chosen: Choice;
  /** Epoch ms of the last change. */
  at: number;
}

export interface SessionGroup {
  id: string;
  name: string;
  description?: string;
  icon: SessionGroupIcon;
  /** The picked icon, when there is one; read it with `sessionGroupGlyph`. */
  glyph?: SessionGroupGlyph;
  /** The icon's or letter's colour, as #rrggbb. */
  color: string;
  /** Markdown each Session's agent in the group reads when it starts. */
  instructions?: string;
  permissions?: SessionGroupPermissions;
  /** Tile order, lowest first. */
  position: number;
  /** Epoch ms of the last change, on the computer where it happened: the newest wins in sync. */
  updatedAt: number;
  /** A deleted group stays as a marker, so sync deletes it everywhere. */
  deleted?: true;
}

/** An icon as a client sends it: the host stores a picked icon (`glyph`) beside the letter. */
export type SessionGroupIconInput = SessionGroupIcon | { kind: 'glyph'; glyph: string };

export interface SessionGroupInput {
  name?: string;
  description?: string;
  icon?: SessionGroupIconInput;
  color?: string;
  instructions?: string;
  /** Replaces the group's accounts. */
  accounts?: AccountChoices;
  /** Replaces its projects; null for any. */
  projects?: GroupProject[] | null;
}

export const SESSION_GROUP_CHANNELS = {
  /** Live groups in tile order. */
  list: 'session-groups:list',
  /** Whether Settings › Advanced › Experimental › Session Groups is on, for the phone; a Pane without it is off. */
  enabled: 'session-groups:enabled',
  create: 'session-groups:create',
  update: 'session-groups:update',
  delete: 'session-groups:delete',
  /** `{ ids }`: the new tile order. */
  reorder: 'session-groups:reorder',
  /** `{ sessionIds, group }` (an id or name, or null): moves Sessions into a group (out of any other) or out of all. */
  assign: 'session-groups:assign',
  /** This computer's projects, as a group names them (`GroupProject[]`). */
  projects: 'session-groups:projects',
  /** Every group, deleted ones included, for sync between computers. */
  state: 'session-groups:state',
  /** Takes another computer's groups; newer ones replace these. */
  apply: 'session-groups:apply',
} as const;

/** The event a host raises when its groups change. */
export const SESSION_GROUPS_CHANGED_EVENT = 'session-groups:changed';

/** The colours an icon or letter can have, in the picker's order. A group stores `light`; a dark theme shows `dark`. */
export const SESSION_GROUP_COLORS = [
  { name: 'Gray', light: '#73726e', dark: '#a5a5a1' },
  { name: 'Brown', light: '#96674f', dark: '#bd9079' },
  { name: 'Orange', light: '#c2702b', dark: '#d2935e' },
  { name: 'Yellow', light: '#a87f1f', dark: '#c9a863' },
  { name: 'Green', light: '#4b8467', dark: '#74ab90' },
  { name: 'Blue', light: '#3c7aa8', dark: '#74a5cc' },
  { name: 'Purple', light: '#8562a6', dark: '#ab91c9' },
  { name: 'Pink', light: '#b05385', dark: '#cb8aad' },
  { name: 'Red', light: '#bf4f48', dark: '#d3827b' },
] as const;

/** The colours groups were made with before the quieter set, each as the one it is now. */
const FORMER_COLORS = new Map([
  ['#2f7d4f', 'Green'],
  ['#6b4fd8', 'Purple'],
  ['#c2410c', 'Orange'],
  ['#2563eb', 'Blue'],
  ['#b4235f', 'Pink'],
  ['#0f766e', 'Green'],
  ['#a16207', 'Yellow'],
  ['#475569', 'Gray'],
]);

/** A group's colour as this theme shows it; one set with `--color` shows as it is. */
export function shownGroupColor(color: string, light: boolean): string {
  const stored = color.toLowerCase();
  const known = SESSION_GROUP_COLORS.find(item => item.light === stored || item.name === FORMER_COLORS.get(stored));
  return known ? known[light ? 'light' : 'dark'] : color;
}

/** The order new groups take colours in, so the first few are easy to tell apart. */
const NEXT_COLORS = ['Blue', 'Green', 'Brown', 'Orange', 'Purple', 'Pink', 'Yellow', 'Red', 'Gray'];

/** The colour a new group gets when there are already `count`. */
export function nextSessionGroupColor(count: number): string {
  const name = NEXT_COLORS[count % NEXT_COLORS.length];
  return (SESSION_GROUP_COLORS.find(color => color.name === name) ?? SESSION_GROUP_COLORS[0]).light;
}

/** The letter a group shows until it has an icon. */
export function sessionGroupLetter(name: string): string {
  return ([...name.trim()][0] ?? '').toLocaleUpperCase();
}

/** The icon to draw instead of the group's letter, if one was picked and still stands for that letter. */
export function sessionGroupGlyph(group: Pick<SessionGroup, 'icon' | 'glyph'>): string | null {
  const { icon, glyph } = group;
  return glyph && icon.kind === 'letter' && icon.letter === glyph.letter ? glyph.name : null;
}

/** An image icon's largest size once read: a 256 px PNG fits well inside. */
export const SESSION_GROUP_IMAGE_MAX_BYTES = 400 * 1024;
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

const iconSchemas = (maxImageBytes: number) => [
    boundary.object({ kind: boundary.literal('letter'), letter: boundary.refine(boundary.string, value => [...value].length >= 1 && [...value].length <= 2, 'expected one or two letters') }),
    boundary.object({ kind: boundary.literal('emoji'), emoji: boundary.refine(boundary.string, value => value.length >= 1 && value.length <= 16, 'expected an emoji') }),
    boundary.object({ kind: boundary.literal('image'), dataUrl: boundary.refine(boundary.string, value => IMAGE_DATA_URL.test(value) && value.length <= maxImageBytes * 1.4, `expected a PNG, JPG or SVG data URL under ${Math.round(maxImageBytes / 1024)} KB`) }),
] as const;

/** A stored icon: an image is already 256 px. */
const sessionGroupIconSchema: BoundarySchema<SessionGroupIcon> = boundary.union(...iconSchemas(SESSION_GROUP_IMAGE_MAX_BYTES));
/** An icon as sent: the host crops and shrinks an image of up to 8 MB. */
const sessionGroupIconInputSchema: BoundarySchema<SessionGroupIconInput> = boundary.union(
  ...iconSchemas(8 * 1024 * 1024),
  boundary.object({ kind: boundary.literal('glyph'), glyph: boundary.nonEmptyString }),
);

const colorSchema = boundary.refine(boundary.string, value => /^#[0-9a-fA-F]{6}$/.test(value), 'expected a #rrggbb colour');

const groupProjectSchema: BoundarySchema<GroupProject> = boundary.object({ key: boundary.nonEmptyString, name: boundary.nonEmptyString });

/** The only projects a group opens new Panes in, as a Session's computer sends them to the one that makes the Pane. */
export interface ProjectLimit {
  group: string;
  projects: GroupProject[];
  /** The Panes the Session already has, on any computer: new tabs in them stay allowed. */
  panes: string[];
}

export const projectLimitSchema: BoundarySchema<ProjectLimit> = boundary.object({
  group: boundary.nonEmptyString,
  projects: boundary.array(groupProjectSchema),
  panes: boundary.array(boundary.nonEmptyString),
});

export const sessionGroupSchema: BoundarySchema<SessionGroup> = boundary.object({
  id: boundary.nonEmptyString,
  name: boundary.nonEmptyString,
  description: boundary.optional(boundary.string),
  icon: sessionGroupIconSchema,
  glyph: boundary.optional(boundary.object({ name: boundary.nullable(boundary.nonEmptyString), letter: boundary.string, at: boundary.number })),
  color: colorSchema,
  instructions: boundary.optional(boundary.string),
  permissions: boundary.optional(boundary.object({
    accounts: boundary.optional(boundary.object({ chosen: accountChoicesSchema, at: boundary.number })),
    projects: boundary.optional(boundary.object({ chosen: boundary.nullable(boundary.array(groupProjectSchema)), at: boundary.number })),
  })),
  position: boundary.number,
  updatedAt: boundary.number,
  deleted: boundary.optional(boundary.literal(true)),
});

export const sessionGroupInputSchema: BoundarySchema<SessionGroupInput> = boundary.object({
  name: boundary.optional(boundary.string),
  description: boundary.optional(boundary.string),
  icon: boundary.optional(sessionGroupIconInputSchema),
  color: boundary.optional(colorSchema),
  instructions: boundary.optional(boundary.string),
  accounts: boundary.optional(accountChoicesSchema),
  projects: boundary.optional(boundary.nullable(boundary.array(groupProjectSchema))),
});

/**
 * Merges groups from several computers: per id, the newest change wins (equal times: the deleted one,
 * then the larger JSON). The picked icon and each permission are merged by their own times, so a group
 * changed on an older Pane, which drops them, gets them back from any computer that has them.
 */
export function mergeSessionGroups(...lists: ReadonlyArray<readonly SessionGroup[]>): SessionGroup[] {
  const byId = new Map<string, SessionGroup>();
  for (const group of lists.flat()) {
    const current = byId.get(group.id);
    if (!current) { byId.set(group.id, group); continue; }
    const glyph = latest(group.glyph, current.glyph);
    const accounts = latest(group.permissions?.accounts, current.permissions?.accounts);
    const projects = latest(group.permissions?.projects, current.permissions?.projects);
    const permissions = (accounts || projects) && { ...(accounts && { accounts }), ...(projects && { projects }) };
    byId.set(group.id, { ...(newer(group, current) ? group : current), ...(glyph && { glyph }), ...(permissions && { permissions }) });
  }
  return [...byId.values()].sort(byPosition);
}

function latest<Part extends { at: number }>(first: Part | undefined, second: Part | undefined): Part | undefined {
  if (!first || !second) return first ?? second;
  if (first.at !== second.at) return first.at > second.at ? first : second;
  return JSON.stringify(first) > JSON.stringify(second) ? first : second;
}

function newer(candidate: SessionGroup, current: SessionGroup): boolean {
  if (candidate.updatedAt !== current.updatedAt) return candidate.updatedAt > current.updatedAt;
  if (Boolean(candidate.deleted) !== Boolean(current.deleted)) return Boolean(candidate.deleted);
  const rest = (group: SessionGroup) => JSON.stringify({ ...group, glyph: undefined, permissions: undefined });
  return rest(candidate) > rest(current);
}

export function byPosition(first: SessionGroup, second: SessionGroup): number {
  return first.position - second.position || first.name.localeCompare(second.name);
}

/** Finds a live group by id, or else by exact name, then by name ignoring case. */
export function findSessionGroup(groups: readonly SessionGroup[], selector: string): SessionGroup | undefined {
  const live = groups.filter(group => !group.deleted);
  const wanted = selector.trim();
  return live.find(group => group.id === wanted)
    ?? live.find(group => group.name === wanted)
    ?? live.find(group => group.name.toLocaleLowerCase() === wanted.toLocaleLowerCase());
}

/** The group whose tile lists a Session; null (the first tile) also for one whose group is gone. */
export function tileOfSession(session: { groupId?: string }, groups: readonly Pick<SessionGroup, 'id'>[]): string | null {
  return groups.some(group => group.id === session.groupId) ? session.groupId ?? null : null;
}

/** One tile's rows, and the other tiles' that wait under In groups. */
export interface TileList<Row> { own: Row[]; grouped: Row[] }

/**
 * What the chosen tile lists. The first tile (`chosen` null) is All while there are no groups; then
 * it is No group, and `grouped` holds the rest for its "In groups" section, by the tiles' order. Pass
 * no groups with Session Groups off.
 */
export function listForTile<Row>(
  rows: readonly Row[], groups: readonly Pick<SessionGroup, 'id'>[], chosen: string | null | undefined, sessionOf: (row: Row) => { groupId?: string },
): TileList<Row> {
  if (chosen) return { own: rows.filter(row => sessionOf(row).groupId === chosen), grouped: [] };
  return {
    own: rows.filter(row => tileOfSession(sessionOf(row), groups) === null),
    grouped: groups.flatMap(group => rows.filter(row => sessionOf(row).groupId === group.id)),
  };
}

/** What the note says once Sessions have moved, "Moved Loyalty points to Storefront"; `from` is the one group they all left, if it was one. */
export function groupMoveMessage(names: readonly string[], to: { name: string } | undefined, from: { name: string } | undefined): string {
  const what = names.length === 1 ? names[0] || 'Session' : `${names.length} Sessions`;
  return to ? `Moved ${what} to ${to.name}` : `Moved ${what} out of ${from?.name ?? 'their groups'}`;
}
