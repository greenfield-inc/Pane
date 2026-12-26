import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';
import type { SessionGroup } from './sessionGroups';

/**
 * Pane Cloud (docs/SESSIONS.md, "Pane Cloud"; experimental, off): which Sessions are saved to an
 * organization. Agent Farm sends them; Pane decides which, and says so first.
 */

/** Where a group's Sessions are saved; `to: null` is "Not saved", and so is no rule at all. */
export interface SaveRule {
  to: string | null;
  /** Epoch ms it was set. Synced on its own, as a group's picked icon is, so an older Pane's edit doesn't lose it. */
  at: number;
}

/** An organization's name as the service gives it. Agent Farm ignores a Session with any other. */
const ORGANIZATION = /^[a-z][a-z0-9-]{0,63}$/;
export const organizationSchema = boundary.refine(boundary.string, value => ORGANIZATION.test(value), 'expected an organization');
export const saveRuleSchema: BoundarySchema<SaveRule> = boundary.object({ to: boundary.nullable(organizationSchema), at: boundary.number });

/**
 * The rule for Sessions in no group travels with the groups, as a marker no Pane ever shows: a group
 * that was always deleted.
 */
export const NO_GROUP_ID = 'pane-cloud-no-group';

/** The later rule; at the same moment, the one that saves less. */
export function newerRule(first: SaveRule | undefined, second: SaveRule | undefined): SaveRule | undefined {
  if (!first || !second) return first ?? second;
  if (first.at !== second.at) return first.at > second.at ? first : second;
  if (first.to === null || second.to === null) return first.to === null ? first : second;
  return first.to < second.to ? first : second;
}

/** The organization a Session in `groupId` is saved to by the rules alone. A group that is gone or unknown saves nothing. */
export function ruleOf(groups: ReadonlyArray<Pick<SessionGroup, 'id' | 'deleted' | 'save'>>, groupId: string | null | undefined): string | null {
  const group = groups.find(item => item.id === (groupId ?? NO_GROUP_ID));
  if (!group || (groupId && group.deleted)) return null;
  return group.save?.to ?? null;
}

/** `acme` as people read it. */
export const organizationLabel = (organization: string): string => organization[0].toUpperCase() + organization.slice(1);

/** What a Session's mark says. */
export interface PaneCloudMark {
  organization: string;
  /** `off`: its group saves, but this Session is left out. */
  state: 'sending' | 'saved' | 'waiting' | 'off';
  reason?: string;
  /** Agents and computers whose part isn't saved. */
  missing?: string[];
}

export interface PaneCloudState {
  /** The switch is on and this computer's Agent Farm can save Sessions. */
  on: boolean;
  /** Agent Farm here can save Sessions, so the switch is worth showing. */
  available: boolean;
  signedIn?: { login: string; organizations: string[] };
  signIn?: { url: string; code: string } | { error: string } | { starting: true };
  /** Where Sessions in no group are saved. */
  noGroup: string | null;
  /** Ids of this computer's projects marked "Never save to Pane Cloud". */
  neverProjects: number[];
  /** Sessions here that the rules save and the person hasn't said yes to: none is sent. `fresh`: they were never asked about; otherwise they were told no. */
  ask?: PaneCloudAsk & { fresh: boolean };
  /** Sessions that stopped being saved because a Pane in a never-saved project joined, with what was sent still there. */
  stopped?: Array<{ id: string; name: string; organization: string }>;
}

/** What a Session that moved here brought from the computer it left. `held`: conversations and launches that must not be sent with it. */
export interface CloudArrival { may: 'save' | 'never' | 'unknown'; held?: string[] }
export const cloudArrivalSchema: BoundarySchema<CloudArrival> = boundary.object({ may: boundary.enumeration('save', 'never', 'unknown'), held: boundary.optional(boundary.array(boundary.string)) });

/** One change that can start or stop saving. */
export type PaneCloudChange =
  | { kind: 'rule'; group: string | null; to: string | null }
  | { kind: 'project'; projectId: number; never: boolean }
  /** The person's answer for exactly the Sessions `PaneCloudState.ask` listed. */
  | { kind: 'answer'; organization: string; sessions: string[]; yes: boolean }
  /** What was saved of these `stopped` Sessions stays. */
  | { kind: 'keep'; sessions: string[] };

export const paneCloudChangeSchema: BoundarySchema<PaneCloudChange> = boundary.union(
  boundary.object({ kind: boundary.literal('rule'), group: boundary.nullable(boundary.nonEmptyString), to: boundary.nullable(organizationSchema) }),
  boundary.object({ kind: boundary.literal('project'), projectId: boundary.number, never: boundary.boolean }),
  boundary.object({ kind: boundary.literal('answer'), organization: organizationSchema, sessions: boundary.array(boundary.nonEmptyString), yes: boundary.boolean }),
  boundary.object({ kind: boundary.literal('keep'), sessions: boundary.array(boundary.nonEmptyString) }),
);

/**
 * One question: these Sessions would start being saved there. The host refuses with it, and the
 * person's yes is the same question sent back, so it covers what they saw and nothing else.
 */
export interface PaneCloudAsk { organization: string; sessions: Array<{ id: string; name: string }> }
export const paneCloudAskSchema: BoundarySchema<PaneCloudAsk> = boundary.object({ organization: organizationSchema, sessions: boundary.array(boundary.object({ id: boundary.string, name: boundary.string })) });

export const PANE_CLOUD_CHANNELS = {
  state: 'pane-cloud:state',
  /** `(change, yes)`: refused with a `PaneCloudAsk` until `yes`, a list of them, has that same one. One question per organization. Answers the ids of the Sessions it stopped. */
  change: 'pane-cloud:change',
  signIn: 'pane-cloud:sign-in',
  signOut: 'pane-cloud:sign-out',
  /** `{ sessions, organization }`: deletes what was saved there of Sessions that are no longer saved to it. */
  deleteSaved: 'pane-cloud:delete-saved',
} as const;

export const PANE_CLOUD_CHANGED_EVENT = 'pane-cloud:changed';
