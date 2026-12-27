import { boundary, type BoundarySchema } from '../validation/boundaryDecoder';
import type { SessionGroup } from './sessionGroups';

/**
 * Pane Cloud (docs/SESSIONS.md, "Pane Cloud"; off until a group is turned on): which Sessions are saved to an
 * organization. Agent Farm sends them; Pane decides which, and says so first.
 */

/** Where a group's Sessions are saved; `to: null` is "Not saved", and so is no rule at all. */
export interface SaveRule {
  to: string | null;
  /** Epoch ms it was set. Synced on its own, as a group's picked icon is, so an older Pane's edit doesn't lose it. */
  at: number;
}

/** An organization's key as the service gives it, which never changes. Agent Farm ignores a Session with any other. */
const ORGANIZATION = /^[a-z][a-z0-9-]{0,63}$/;
export const organizationSchema = boundary.refine(boundary.string, value => ORGANIZATION.test(value), 'expected an organization');
export const saveRuleSchema: BoundarySchema<SaveRule> = boundary.object({ to: boundary.nullable(organizationSchema), at: boundary.number });

/** The later rule; at the same moment, the one that saves less. */
export function newerRule(first: SaveRule | undefined, second: SaveRule | undefined): SaveRule | undefined {
  if (!first || !second) return first ?? second;
  if (first.at !== second.at) return first.at > second.at ? first : second;
  if (first.to === null || second.to === null) return first.to === null ? first : second;
  return first.to < second.to ? first : second;
}

/** The organization a Session in `groupId` is saved to by the rules alone. No group, or one that is gone or unknown, saves nothing. */
export function ruleOf(groups: ReadonlyArray<Pick<SessionGroup, 'id' | 'deleted' | 'save'>>, groupId: string | null | undefined): string | null {
  return groups.find(group => group.id === groupId && !group.deleted)?.save?.to ?? null;
}

/** An organization's name can change and two can share one, so it is only ever shown. Everything else goes by `key`, which is never shown. */
export interface Organization { key: string; name: string }
export const organizationName = (names: readonly Organization[] | undefined, key: string): string => names?.find(known => known.key === key)?.name ?? 'an organization';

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
  /** Agent Farm here can save Sessions, so Pane Cloud is worth showing. */
  available: boolean;
  /** As the service last said, so also while it can't be reached. `organizations` are keys. */
  signedIn?: { id: string; login: string; organizations: string[] };
  /** `checking`: signed in, and the service hasn't said yet who that is. */
  signIn?: { url: string; code: string } | { error: string } | { starting: true } | { checking: true };
  /** Signed in, and the service didn't answer the last time Pane asked it. */
  unreachable?: true;
  /** Ids of the groups whose rule the person said yes to on this computer: Sessions started there are saved without another question. */
  agreed: string[];
  /** Every organization this computer has heard the name of, also while signed out. */
  names: Organization[];
  /** Ids of this computer's projects marked "Never save to Pane Cloud". */
  neverProjects: number[];
  /** One for each organization: Sessions here that the rules save and the person hasn't said yes to: none is sent. `fresh`: they were never asked about; otherwise they were told no. */
  asks?: Array<PaneCloudAsk & { fresh: boolean }>;
  /** Sessions that stopped being saved because a Pane in a never-saved project joined, with what was sent still there. */
  stopped?: Array<{ id: string; name: string; organization: string }>;
}

/** What a Session that moved here brought from the computer it left. `held`: conversations and launches that must not be sent with it. */
export interface CloudArrival { may: 'save' | 'never' | 'unknown'; held?: string[] }
export const cloudArrivalSchema: BoundarySchema<CloudArrival> = boundary.object({ may: boundary.enumeration('save', 'never', 'unknown'), held: boundary.optional(boundary.array(boundary.string)) });

/** One change that can start or stop saving. */
export type PaneCloudChange =
  | { kind: 'rule'; group: string; to: string | null }
  | { kind: 'project'; projectId: number; never: boolean }
  /** The person's answer for exactly the Sessions `PaneCloudState.asks` listed. */
  | { kind: 'answer'; organization: string; sessions: string[]; yes: boolean }
  /** What was saved of these `stopped` Sessions stays. */
  | { kind: 'keep'; sessions: string[] };

export const paneCloudChangeSchema: BoundarySchema<PaneCloudChange> = boundary.union(
  boundary.object({ kind: boundary.literal('rule'), group: boundary.nonEmptyString, to: boundary.nullable(organizationSchema) }),
  boundary.object({ kind: boundary.literal('project'), projectId: boundary.number, never: boundary.boolean }),
  boundary.object({ kind: boundary.literal('answer'), organization: organizationSchema, sessions: boundary.array(boundary.nonEmptyString), yes: boundary.boolean }),
  boundary.object({ kind: boundary.literal('keep'), sessions: boundary.array(boundary.nonEmptyString) }),
);

/**
 * One question: these Sessions would start being saved there. The host refuses with it, and the
 * person's yes is the same question sent back, so it covers what they saw and nothing else.
 * `out`: for a group's rule, its Sessions that stay out all the same.
 */
export interface PaneCloudAsk { organization: string; sessions: Array<{ id: string; name: string }>; out?: Array<{ name: string; reason: string }> }
export const paneCloudAskSchema: BoundarySchema<PaneCloudAsk> = boundary.object({
  organization: organizationSchema,
  sessions: boundary.array(boundary.object({ id: boundary.string, name: boundary.string })),
  out: boundary.optional(boundary.array(boundary.object({ name: boundary.string, reason: boundary.string }))),
});

export const PANE_CLOUD_CHANNELS = {
  state: 'pane-cloud:state',
  /** `(change, yes)`: refused with a `PaneCloudAsk` until `yes`, a list of them, has that same one. One question per organization. Answers the ids of the Sessions it stopped. */
  change: 'pane-cloud:change',
  signIn: 'pane-cloud:sign-in',
  signOut: 'pane-cloud:sign-out',
  /** `{ sessions, organization }`: deletes what was saved there of Sessions that are no longer saved to it. */
  deleteSaved: 'pane-cloud:delete-saved',
  /** Reading what an organization saved. Each takes one request object below and answers from the service; nothing is kept. */
  sessions: 'pane-cloud:sessions',
  search: 'pane-cloud:search',
  session: 'pane-cloud:session',
  messages: 'pane-cloud:messages',
  file: 'pane-cloud:file',
} as const;

export const PANE_CLOUD_CHANGED_EVENT = 'pane-cloud:changed';

/** What the service gives back about what an organization saved. Names, messages and files are other people's text. */
const savedSessionSchema = boundary.object({
  id: boundary.string,
  name: boundary.string,
  owner: boundary.object({ id: boundary.string, login: boundary.string, name: boundary.nullable(boundary.string) }),
  computer: boundary.string,
  started_at: boundary.string,
  ended_at: boundary.nullable(boundary.string),
});
export type SavedSession = ReturnType<typeof savedSessionSchema.decode>;

/** At most this many words of a snippet matched; the service sends about 30. */
const marksSchema = boundary.refine(boundary.array(boundary.array(boundary.number)), marks => marks.length <= 200, 'expected at most 200 marks');
const savedMatchSchema = boundary.union(
  boundary.object({ kind: boundary.literal('message'), conversation: boundary.string, number: boundary.number, snippet: boundary.string, marks: marksSchema }),
  boundary.object({ kind: boundary.literal('file'), file: boundary.string, path: boundary.string, snippet: boundary.string, marks: marksSchema }),
  boundary.object({ kind: boundary.literal('name'), snippet: boundary.string, marks: marksSchema }),
);
export type SavedMatch = ReturnType<typeof savedMatchSchema.decode>;

/** One page, latest start first; `next` asks for the one after, null at the end. */
export const savedSessionsSchema = boundary.object({ sessions: boundary.array(savedSessionSchema), next: boundary.nullable(boundary.string) });
export type SavedSessions = ReturnType<typeof savedSessionsSchema.decode>;
export const savedSearchSchema = boundary.object({
  results: boundary.array(boundary.object({ session: savedSessionSchema, matches: boundary.array(savedMatchSchema) })),
  next: boundary.nullable(boundary.string),
});
export type SavedSearch = ReturnType<typeof savedSearchSchema.decode>;

const savedFileSchema = boundary.object({ id: boundary.string, path: boundary.string, size: boundary.number });
export type SavedFile = ReturnType<typeof savedFileSchema.decode>;
/** `first` above 0: the messages before it weren't saved. `next` is the number after the last one. */
const savedConversationSchema = boundary.object({ id: boundary.string, kind: boundary.enumeration('orchestrator', 'worker'), name: boundary.string, started_at: boundary.string, first: boundary.number, next: boundary.number });
export type SavedConversation = ReturnType<typeof savedConversationSchema.decode>;
export const savedSessionDetailSchema = boundary.object({
  conversations: boundary.array(savedConversationSchema),
  files: boundary.array(savedFileSchema),
});
export type SavedSessionDetail = ReturnType<typeof savedSessionDetailSchema.decode>;

/** The service keeps 100,000 characters of a message, each at most two units here. */
const savedText = boundary.refine(boundary.string, value => value.length <= 200_000, 'expected at most 200,000 units');
export const savedMessagesSchema = boundary.object({
  messages: boundary.array(boundary.object({ number: boundary.number, role: boundary.enumeration('user', 'assistant', 'tool'), at: boundary.string, text: savedText })),
  next: boundary.number,
});
export type SavedMessages = ReturnType<typeof savedMessagesSchema.decode>;
export type SavedMessage = SavedMessages['messages'][number];

/** A saved file as the file viewer shows it. `file` is a card; `data` (base64) is absent when it is too big to send. */
export type SavedFileContent =
  | { kind: 'text'; text: string }
  | { kind: 'html'; html: string }
  | { kind: 'image'; dataUrl: string }
  | { kind: 'pdf'; size: number; data: string }
  | { kind: 'file'; size: number; data?: string };

/** The service's ids, as they go into an address. */
const savedId = boundary.refine(boundary.string, value => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value), 'expected an id');
export const savedSessionsRequest = boundary.object({ organization: organizationSchema, before: boundary.optional(boundary.nonEmptyString) });
export type SavedSessionsRequest = ReturnType<typeof savedSessionsRequest.decode>;
export const savedSearchRequest = boundary.object({ organization: organizationSchema, q: boundary.nonEmptyString, before: boundary.optional(boundary.nonEmptyString) });
export type SavedSearchRequest = ReturnType<typeof savedSearchRequest.decode>;
export const savedSessionRequest = boundary.object({ organization: organizationSchema, session: savedId });
export type SavedSessionRequest = ReturnType<typeof savedSessionRequest.decode>;
export const savedMessagesRequest = boundary.object({ organization: organizationSchema, session: savedId, conversation: savedId, from: boundary.number, limit: boundary.number });
export type SavedMessagesRequest = ReturnType<typeof savedMessagesRequest.decode>;
export const savedFileRequest = boundary.object({ organization: organizationSchema, session: savedId, file: boundary.object({ id: savedId, path: boundary.string, size: boundary.number }) });
export type SavedFileRequest = ReturnType<typeof savedFileRequest.decode>;

/** Why nothing could be read, as the failed answer's `code`. */
export const SAVED_PROBLEMS = {
  signedOut: 'ERR_PANE_CLOUD_SIGNED_OUT',
  offline: 'ERR_PANE_CLOUD_OFFLINE',
  /** The service can't say right now; nothing is known to be wrong. */
  later: 'ERR_PANE_CLOUD_LATER',
  notMember: 'ERR_PANE_CLOUD_NOT_MEMBER',
  gone: 'ERR_PANE_CLOUD_GONE',
} as const;
