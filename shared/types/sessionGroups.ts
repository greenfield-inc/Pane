import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';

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

export interface SessionGroup {
  id: string;
  name: string;
  description?: string;
  icon: SessionGroupIcon;
  /** The tile's colour, as #rrggbb. */
  color: string;
  /** Markdown each Session's agent in the group reads when it starts. */
  instructions?: string;
  /** Tile order, lowest first. */
  position: number;
  /** Epoch ms of the last change, on the computer where it happened: the newest wins in sync. */
  updatedAt: number;
  /** A deleted group stays as a marker, so sync deletes it everywhere. */
  deleted?: true;
}

export interface SessionGroupInput {
  name?: string;
  description?: string;
  icon?: SessionGroupIcon;
  color?: string;
  instructions?: string;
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
  /** Every group, deleted ones included, for sync between computers. */
  state: 'session-groups:state',
  /** Takes another computer's groups; newer ones replace these. */
  apply: 'session-groups:apply',
} as const;

/** The event a host raises when its groups change. */
export const SESSION_GROUPS_CHANGED_EVENT = 'session-groups:changed';

/** Letter-on-colour tile colours, picked in turn for a new group. */
export const SESSION_GROUP_COLORS = ['#2f7d4f', '#6b4fd8', '#c2410c', '#2563eb', '#b4235f', '#0f766e', '#a16207', '#475569'] as const;

/** An image icon's largest size once read: a 256 px PNG fits well inside. */
export const SESSION_GROUP_IMAGE_MAX_BYTES = 400 * 1024;
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

function iconSchema(maxImageBytes: number): BoundarySchema<SessionGroupIcon> {
  return boundary.union(
    boundary.object({ kind: boundary.literal('letter'), letter: boundary.refine(boundary.string, value => [...value].length >= 1 && [...value].length <= 2, 'expected one or two letters') }),
    boundary.object({ kind: boundary.literal('emoji'), emoji: boundary.refine(boundary.string, value => value.length >= 1 && value.length <= 16, 'expected an emoji') }),
    boundary.object({ kind: boundary.literal('image'), dataUrl: boundary.refine(boundary.string, value => IMAGE_DATA_URL.test(value) && value.length <= maxImageBytes * 1.4, `expected a PNG, JPG or SVG data URL under ${Math.round(maxImageBytes / 1024)} KB`) }),
  );
}

/** A stored icon: an image is already 256 px. */
export const sessionGroupIconSchema = iconSchema(SESSION_GROUP_IMAGE_MAX_BYTES);
/** An icon as sent: the host crops and shrinks an image of up to 8 MB. */
const sessionGroupIconInputSchema = iconSchema(8 * 1024 * 1024);

const colorSchema = boundary.refine(boundary.string, value => /^#[0-9a-fA-F]{6}$/.test(value), 'expected a #rrggbb colour');

export const sessionGroupSchema: BoundarySchema<SessionGroup> = boundary.object({
  id: boundary.nonEmptyString,
  name: boundary.nonEmptyString,
  description: boundary.optional(boundary.string),
  icon: sessionGroupIconSchema,
  color: colorSchema,
  instructions: boundary.optional(boundary.string),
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
});

/** Merges groups from several computers: per id, the newest change wins (equal times: the deleted one, then the larger JSON). */
export function mergeSessionGroups(...lists: ReadonlyArray<readonly SessionGroup[]>): SessionGroup[] {
  const byId = new Map<string, SessionGroup>();
  for (const group of lists.flat()) {
    const current = byId.get(group.id);
    if (!current || newer(group, current)) byId.set(group.id, group);
  }
  return [...byId.values()].sort(byPosition);
}

function newer(candidate: SessionGroup, current: SessionGroup): boolean {
  if (candidate.updatedAt !== current.updatedAt) return candidate.updatedAt > current.updatedAt;
  if (Boolean(candidate.deleted) !== Boolean(current.deleted)) return Boolean(candidate.deleted);
  return JSON.stringify(candidate) > JSON.stringify(current);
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
