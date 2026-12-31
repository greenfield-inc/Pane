import { PaneError } from '../../../shared/paneError';
import { getAppDirectory } from '../utils/appDirectory';
import { SESSION_INSTRUCTION_MODES } from '../../../shared/types/sessionProfile';
import { customCommandResumeSchema } from '../../../shared/types/customCommandResume';
import { sessionAgentProfileSchema } from '../../../shared/types/agentFarmProfiles';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import {
  boundary,
  BoundaryDecodeError,
  decodeBoundary,
  decodeOptionalBoundary,
  type BoundarySchema,
  type JsonObject,
  type JsonValue,
} from '../../../shared/validation/boundaryDecoder';
import {
  LEGACY_ORCHESTRATION_SESSION_ID,
  ORCHESTRATION_SESSION_STORE_VERSION,
  type OrchestrationActivity,
  type OrchestrationAssociation,
  type OrchestrationLink,
  type OrchestrationReport,
  type OrchestrationSessionRecord,
  type OrchestrationSessionStoreData,
  type SessionLaterMessage,
} from '../../../shared/types/orchestrationSession';
import { accountChoicesSchema } from '../../../shared/types/agentAccounts';
import { triggerNameFrom, type SessionTrigger } from '../../../shared/types/sessionTrigger';
import { getPaneChatPanelId, type PaneChatAgent } from '../../../shared/types/paneChat';
import { CONFIGURED_AGENT_IDS, agentLabel, configuredAgentSchema, type ConfiguredAgentId } from '../../../shared/agents';

const paneChatAgentSchema = configuredAgentSchema;
const usageLimitsSchema = boundary.array(boundary.object({
  agent: paneChatAgentSchema, panelId: boundary.nonEmptyString, detectedAt: boundary.number,
  resetAt: boundary.optional(boundary.number), pending: boundary.optional(boundary.boolean), advisory: boundary.optional(boundary.boolean),
  previous: boundary.optional(boundary.nonEmptyString), fallback: boundary.optional(boundary.nonEmptyString),
}));
const sourceSchema = boundary.enumeration('user', 'agent', 'system');
const activityKindSchema = boundary.enumeration(
  'created',
  'updated',
  'associated',
  'detached',
  'working',
  'blocked',
  'idle',
  'unknown',
  'report',
);
const linkKindSchema = boundary.enumeration('evidence', 'output', 'ticket', 'pull-request', 'other');
const timestampSchema = boundary.refine(boundary.nonEmptyString, value => Number.isFinite(Date.parse(value)), 'expected a timestamp');

const linkSchema: BoundarySchema<OrchestrationLink> = boundary.object({
  label: boundary.nonEmptyString,
  url: boundary.refine(
    boundary.nonEmptyString,
    value => /^(?:https?:\/\/|file:\/\/|grain:\/\/)/i.test(value),
    'URL must use https, file, or grain scheme',
  ),
  kind: boundary.optional(linkKindSchema),
  provenance: boundary.optional(boundary.string),
  addedAt: timestampSchema,
});

const reportSchema: BoundarySchema<OrchestrationReport> = boundary.object({
  summary: boundary.nonEmptyString,
  status: boundary.enumeration('reported', 'verified'),
  evidence: boundary.refine(boundary.array(linkSchema), links => links.length > 0, 'report needs evidence'),
  reportedAt: timestampSchema,
  provenance: boundary.nonEmptyString,
});

const associationSchema: BoundarySchema<OrchestrationAssociation> = boundary.object({
  paneId: boundary.nonEmptyString,
  panelIds: boundary.array(boundary.nonEmptyString),
  attachedAt: timestampSchema,
  machine: boundary.optional(boundary.object({ id: boundary.nonEmptyString, label: boundary.nonEmptyString })),
  name: boundary.optional(boundary.nonEmptyString),
  workerTabs: boundary.optional(boundary.array(boundary.nonEmptyString)),
});

/** Remote members by Session id, in their own file so a Pane from before remote members never reads or rewrites them. */
const remoteCursorSchema = boundary.object({ epoch: boundary.nonEmptyString, gen: boundary.number });
const remoteFileSchema = boundary.object({
  associations: boundary.record(boundary.array(boundary.json)),
  /** Per saved machine: the newest journal entry recorded from it, where its next catch-up starts. */
  cursors: boundary.optional(boundary.record(remoteCursorSchema)),
});

/** Where a machine's next catch-up read starts: its journal epoch and the newest generation recorded from it. */
export interface RemoteJournalCursor {
  epoch: string;
  gen: number;
}

/** A Session member on another saved machine, as the store knows it. */
export interface RemoteMemberRecord {
  sessionId: string;
  archived: boolean;
  paneId: string;
  name: string;
  machine: { id: string; label: string };
}

const activitySchema: BoundarySchema<OrchestrationActivity> = boundary.object({
  id: boundary.nonEmptyString,
  kind: activityKindSchema,
  message: boundary.string,
  at: timestampSchema,
  source: sourceSchema,
  paneId: boundary.optional(boundary.nonEmptyString),
  panelId: boundary.optional(boundary.nonEmptyString),
});

const snoozeSchema = boundary.object({ until: timestampSchema, message: boundary.optional(boundary.string), at: timestampSchema });
const laterSchema = boundary.object({ id: boundary.nonEmptyString, at: timestampSchema, message: boundary.nonEmptyString, due: boundary.optional(boundary.literal(true)) });
const setBySchema = boundary.object({
  by: boundary.enumeration('person', 'agent'),
  at: timestampSchema,
  agent: boundary.optional(boundary.nonEmptyString),
  why: boundary.optional(boundary.string),
  seen: boundary.optional(boundary.literal(true)),
  stops: boundary.optional(boundary.literal(true)),
});
const triggerSchema: BoundarySchema<SessionTrigger> = boundary.object({
  id: boundary.nonEmptyString,
  name: boundary.nonEmptyString,
  prompt: boundary.nonEmptyString,
  cron: boundary.optional(boundary.nonEmptyString),
  at: boundary.optional(timestampSchema),
  compact: boundary.optional(boundary.literal(true)),
  compactMessage: boundary.optional(boundary.string),
  limit: boundary.optional(boundary.number),
  until: boundary.optional(boundary.nonEmptyString),
  sentRuns: boundary.optional(boundary.number),
  stopped: boundary.optional(boundary.object({
    at: timestampSchema, by: boundary.enumeration('limit', 'agent', 'person'), agent: boundary.optional(boundary.nonEmptyString), said: boundary.optional(boundary.nonEmptyString),
  })),
  enabled: boundary.boolean,
  countedTo: timestampSchema,
  waiting: boundary.optional(boundary.object({
    at: timestampSchema,
    manual: boundary.optional(boundary.literal(true)),
    late: boundary.optional(boundary.enumeration('busy', 'away')),
    compactedAt: boundary.optional(timestampSchema),
  })),
  runs: boundary.array(boundary.object({ at: timestampSchema, status: boundary.enumeration('ok', 'waited', 'skipped', 'failed'), detail: boundary.string })),
  setBy: boundary.optional(setBySchema),
});
const triggerSentSchema = boundary.object({
  text: boundary.nonEmptyString,
  at: timestampSchema,
  name: boundary.optional(boundary.nonEmptyString),
  setBy: boundary.enumeration('person', 'agent'),
  agent: boundary.optional(boundary.nonEmptyString),
  setAt: timestampSchema,
});

/** A message that waited under Send a message later, as the stored once trigger that replaced it. */
function laterAsTrigger(item: SessionLaterMessage): JsonObject {
  return {
    id: item.id, name: triggerNameFrom(item.message), prompt: item.message, at: item.at, enabled: true,
    countedTo: new Date(Date.parse(item.at) - 1).toISOString(), runs: [], setBy: { by: 'person', at: item.at },
  };
}

/** A Session's Agent Farm snapshot, relative to its folder (T-110). */
const SNAPSHOT_PATH = boundary.refine(boundary.nonEmptyString, value => /^\.agent-farm\/snapshots\/[^/\\.][^/\\]*$/.test(value), 'expected .agent-farm/snapshots/<digest>');

const sessionSchema = boundary.object({
  runtime: boundary.optional(boundary.enumeration('windows', 'wsl')),
  wslDistribution: boundary.optional(boundary.nonEmptyString),
  promotedFrom: boundary.optional(boundary.object({ paneId: boundary.nonEmptyString, panelId: boundary.nonEmptyString })),
  move: boundary.optional(boundary.object({
    state: boundary.enumeration('arriving', 'moving', 'moved'),
    machine: boundary.nonEmptyString,
    computerId: boundary.optional(boundary.nonEmptyString),
    moveId: boundary.nonEmptyString,
    at: boundary.string,
  })),
  id: boundary.nonEmptyString,
  name: boundary.nonEmptyString,
  nameIsDefault: boundary.optional(boundary.boolean),
  archived: boundary.optional(boundary.boolean),
  archivedAt: boundary.optional(boundary.string),
  isPinned: boundary.optional(boundary.boolean),
  workerNames: boundary.optional(boundary.record(boundary.nonEmptyString)),
  events: boundary.optional(boundary.literal(true)),
  accounts: boundary.optional(accountChoicesSchema),
  snooze: boundary.optional(snoozeSchema),
  triggers: boundary.optional(boundary.array(triggerSchema)),
  triggerSent: boundary.optional(boundary.array(triggerSentSchema)),
  groupId: boundary.optional(boundary.nonEmptyString),
  agentRepliedAt: boundary.optional(boundary.string),
  usageLimits: boundary.optional(usageLimitsSchema),
  latestMessage: boundary.optional(boundary.object({ text: boundary.string, at: boundary.string })),
  readState: boundary.optional(boundary.object({ clock: boundary.number, viewed: boundary.number, replied: boundary.number })),
  replyCursors: boundary.optional(boundary.object({
    panelId: boundary.nonEmptyString,
    cursors: boundary.array(boundary.object({
      file: boundary.nonEmptyString, id: boundary.string, offset: boundary.number, fresh: boundary.optional(boundary.boolean),
    })),
  })),
  todoNumber: boundary.optional(boundary.refine(boundary.number, value => Number.isInteger(value) && value > 0, 'expected a to-do number')),
  agent: paneChatAgentSchema,
  launchCommand: boundary.optional(boundary.string),
  customResume: boundary.optional(boundary.nullable(customCommandResumeSchema)),
  resume: boundary.optional(boundary.nonEmptyString),
  openingPrompt: boundary.optional(boundary.nonEmptyString),
  openingChoices: boundary.optional(boundary.object({ agent: paneChatAgentSchema, model: boundary.optional(boundary.string), effort: boundary.optional(boundary.string) })),
  profile: boundary.optional(boundary.string),
  instructionMode: boundary.optional(boundary.enumeration(...SESSION_INSTRUCTION_MODES)),
  agentProfile: boundary.optional(sessionAgentProfileSchema),
  startedThrough: boundary.optional(boundary.enumeration('agent-farm', 'direct')),
  agentFarmSnapshot: boundary.optional(SNAPSHOT_PATH),
  firstAgentFarmSnapshot: boundary.optional(boundary.nullable(SNAPSHOT_PATH)),
  internalSessionId: boundary.nonEmptyString,
  // One panel id per configured agent, rebuilt in sanitizeSession.
  panelIds: boundary.jsonObject,
  goal: boundary.string,
  context: boundary.string,
  decisions: boundary.array(boundary.string),
  blockers: boundary.array(boundary.string),
  nextAction: boundary.string,
  evidence: boundary.array(linkSchema),
  outputs: boundary.array(linkSchema),
  associations: boundary.array(associationSchema),
  activity: boundary.array(activitySchema),
  report: boundary.optional(reportSchema),
  reportActivityId: boundary.optional(boundary.nonEmptyString),
  reportAcceptedAt: boundary.optional(timestampSchema),
  revision: boundary.refine(boundary.number, value => Number.isInteger(value) && value >= 0, 'expected a non-negative integer'),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

/** Session list fields whose bad entries are dropped one by one. */
const SESSION_LIST_FIELDS: ReadonlyArray<[string, BoundarySchema<unknown>]> = [
  ['decisions', boundary.string],
  ['blockers', boundary.string],
  ['evidence', linkSchema],
  ['outputs', linkSchema],
  ['associations', associationSchema],
  ['activity', activitySchema],
];

/** A Session's identity and membership, without its history (see `memberships`). */
export interface OrchestrationSessionMembership {
  id: string;
  name: string;
  internalSessionId: string;
  archived: boolean;
  agent: PaneChatAgent;
  /** The tab of the Session's own agent (its orchestrator), if it has one. */
  agentPanelId: string | null;
  panelIds: string[];
  /** It gets events (`runpane next`), while the switch is on. */
  events: boolean;
  associations: Array<{ paneId: string; panelIds: string[]; machine?: OrchestrationAssociation['machine'] }>;
}

const appStorePath = () => path.join(getAppDirectory(), 'orchestration-sessions.json');
/** The store the Session manager reads and writes, once it has one. */
let appStore: OrchestrationSessionStore | undefined;

/** The app's one lasting store: `savedSessions` finds what it holds. */
export function openAppStore(): OrchestrationSessionStore {
  appStore = new OrchestrationSessionStore(appStorePath());
  return appStore;
}

/**
 * Every Session as saved, only to look at, for a tab that opens or starts without the Session
 * manager. The app's store already holds what it last loaded or saved, so the file, which for a
 * heavy user is megabytes to read and check, is read only when it is not that.
 */
export function savedSessions(): readonly OrchestrationSessionRecord[] {
  const filePath = appStorePath();
  const store = appStore?.holdsFile(filePath) ? appStore : new OrchestrationSessionStore(filePath);
  return store === appStore ? store.look().sessions : store.read().sessions;
}

// Both terminal and chat restarts can bypass the Session manager's open path.
export function readSessionForLaunch(id: string): OrchestrationSessionRecord | undefined {
  return savedSessions().find(session => session.id === id);
}

export class OrchestrationSessionStore {
  private loaded = false;
  private data: OrchestrationSessionStoreData = emptyStore();
  private cursors: Record<string, RemoteJournalCursor> = {};
  /**
   * The store's own Sessions and each one's text in the file. They are valid and frozen, so `write`
   * neither checks, copies nor turns into text the ones it gets back unchanged.
   */
  private readonly texts = new WeakMap<OrchestrationSessionRecord, Buffer>();
  private pending?: OrchestrationSessionStoreData;
  private saving?: Promise<void>;
  /** The store's file, and the remote members' file, as this store last loaded or saved them (`fileStamp`). */
  private stamps = { sessions: '', remote: '' };

  constructor(
    private readonly filePath: string,
  ) {}

  /** True while this store has loaded `filePath` and nothing else has written it since. */
  holdsFile(filePath: string): boolean {
    return this.loaded && path.resolve(filePath) === path.resolve(this.filePath)
      && this.stamps.sessions === fileStamp(this.filePath) && this.stamps.remote === fileStamp(this.remoteFilePath);
  }

  /** A copy of everything, for callers that change it in place. It costs a full copy: to only look, use `look`. */
  read(): OrchestrationSessionStoreData {
    this.ensureLoaded();
    return cloneStore(this.data);
  }

  /**
   * The stored data itself, for callers that only read it or build new records from it. It is
   * frozen all the way down: changing it throws. Agents change state many times a minute, and each
   * change reads the store several times, so those reads must not copy every Session's history.
   */
  look(): Readonly<OrchestrationSessionStoreData> {
    this.ensureLoaded();
    if (!Object.isFrozen(this.data)) this.data = this.own(this.data);
    return this.data;
  }

  /** `data` as the store keeps it: Sessions it already owns as they are, the others copied, frozen and turned into text. */
  private own(data: OrchestrationSessionStoreData): OrchestrationSessionStoreData {
    return deepFreeze({
      ...data,
      sessions: data.sessions.map(session => {
        if (this.texts.has(session)) return session;
        const owned = deepFreeze(cloneJson(session));
        this.texts.set(owned, Buffer.from(sessionText(owned)));
        return owned;
      }),
    });
  }

  /**
   * Who each Session is and which Panes it owns, copied without its history: Approvals looks
   * Sessions up on hot paths, where cloning every Session's activity would cost far more.
   */
  memberships(only?: ReadonlySet<string>): OrchestrationSessionMembership[] {
    this.ensureLoaded();
    return (only ? this.data.sessions.filter(session => only.has(session.id)) : this.data.sessions).map(membershipOf);
  }

  /** One Session's `memberships` entry, copying nothing of the others: to-dos ask on every status tick. */
  membership(sessionId: string): OrchestrationSessionMembership | undefined {
    this.ensureLoaded();
    const session = this.data.sessions.find(candidate => candidate.id === sessionId);
    return session && membershipOf(session);
  }

  private validated(next: OrchestrationSessionStoreData): OrchestrationSessionStoreData {
    this.ensureLoaded();
    const problems: string[] = [];
    const { sessions, ...envelope } = next;
    const validated = assembleStore(envelope, sessions, problems, (session, index) =>
      this.texts.has(session) ? session : sanitizeSession(session, index, problems));
    if (problems.length > 0) throw new Error(`Invalid orchestration Session store write: ${problems.join('; ')}`);
    return this.own(validated);
  }

  /** A standalone writer that needs the file before returning. The Session manager uses save. */
  write(next: OrchestrationSessionStoreData): void {
    if (this.saving) throw new PaneError('SESSION_SAVE_BUSY', 'A Session save is in progress.', 'Wait for it to finish, then try again.');
    const stored = this.validated(next);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const remote = this.writeRemote(stored);
    this.stamps = { sessions: writeAtomically(this.filePath, Buffer.concat(this.fileParts(stored))), remote };
    this.data = stored;
  }

  /**
   * The manager serializes read/modify/save under its Session lock. Complete snapshots
   * queued together share a write. Only a successful rename publishes the new records.
   */
  save(next: OrchestrationSessionStoreData): Promise<void> {
    this.pending = this.validated(next);
    this.saving ??= this.drain();
    return this.saving;
  }

  async flush(): Promise<void> {
    await this.saving;
  }

  private async drain(): Promise<void> {
    try {
      await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      while (this.pending) {
        const stored = this.pending;
        this.pending = undefined;
        const temporary = `${this.filePath}.tmp-${process.pid}-${randomUUID()}`;
        try {
          const file = await fs.promises.open(temporary, 'wx', 0o600);
          try {
            const parts = this.fileParts(stored);
            const { bytesWritten } = await file.writev(parts);
            if (bytesWritten !== parts.reduce((size, part) => size + part.length, 0)) throw new PaneError('SESSION_SAVE_INCOMPLETE', 'Pane could only write part of the Session file.', 'Check free disk space and try again.');
          } finally {
            await file.close();
          }
          const stamp = fileStamp(temporary);
          // A cursor can advance while the large file is being written. Publish the
          // small sidecar with the current cursors and the new associations together.
          const remote = this.writeRemote(stored);
          if (remote === NO_FILE) await fs.promises.rename(temporary, this.filePath);
          else fs.renameSync(temporary, this.filePath);
          this.stamps = { sessions: stamp, remote: remote === NO_FILE ? this.stamps.remote : remote };
          this.data = stored;
        } catch (error) {
          await fs.promises.rm(temporary, { force: true });
          throw error;
        }
      }
    } finally {
      this.pending = undefined;
      this.saving = undefined;
    }
  }

  private writeRemote(stored: OrchestrationSessionStoreData): string {
    const remote = remoteMembersOf(stored);
    return Object.keys(remote).length > 0 || fs.existsSync(this.remoteFilePath)
      ? writeAtomically(this.remoteFilePath, jsonText({ associations: remote, cursors: this.cursors })) : NO_FILE;
  }

  /** Reuse the UTF-8 bytes of unchanged Sessions. Never join or encode the whole history on a click. */
  private fileParts(stored: OrchestrationSessionStoreData): Buffer[] {
    const envelope = jsonText({ ...stored, sessions: [] });
    if (!stored.sessions.length) return [Buffer.from(envelope)];
    const at = envelope.indexOf('"sessions": []') + '"sessions": '.length;
    const parts: Buffer[] = [Buffer.from(envelope.slice(0, at) + '[\n')];
    const separator = Buffer.from(',\n');
    for (const session of stored.sessions) {
      if (parts.length > 1) parts.push(separator);
      parts.push(this.texts.get(session) ?? Buffer.from(sessionText(session)));
    }
    parts.push(Buffer.from('\n  ]' + envelope.slice(at + 2)));
    return parts;
  }

  /**
   * The remote member with this Pane id. Reads the in-memory snapshot without cloning it: Approvals
   * asks once per waiting card on every sweep, and most Panes are not remote.
   */
  remoteMember(paneId: string): RemoteMemberRecord | undefined {
    this.ensureLoaded();
    for (const session of this.data.sessions) {
      const association = session.associations.find(item => item.paneId === paneId && item.machine);
      if (association?.machine) {
        return { sessionId: session.id, archived: session.archived === true, paneId, name: association.name ?? paneId, machine: { ...association.machine } };
      }
    }
    return undefined;
  }

  /** Every remote member's Pane id on this saved machine, in Sessions that are not archived. */
  remoteMemberPaneIds(machineId: string): string[] {
    this.ensureLoaded();
    return this.data.sessions.filter(session => session.archived !== true)
      .flatMap(session => session.associations.filter(item => item.machine?.id === machineId).map(item => item.paneId));
  }

  remoteCursor(machineId: string): RemoteJournalCursor | undefined {
    this.ensureLoaded();
    const cursor = this.cursors[machineId];
    return cursor ? { ...cursor } : undefined;
  }

  /** Saves where a machine's next catch-up starts, in the remote members' file. */
  saveRemoteCursor(machineId: string, cursor: RemoteJournalCursor): void {
    this.ensureLoaded();
    this.cursors = { ...this.cursors, [machineId]: { ...cursor } };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    this.stamps.remote = writeAtomically(this.remoteFilePath, jsonText({ associations: remoteMembersOf(this.data), cursors: this.cursors }));
  }

  forgetRemoteCursor(machineId: string): void {
    this.ensureLoaded();
    if (!Object.hasOwn(this.cursors, machineId)) return;
    const { [machineId]: _removed, ...cursors } = this.cursors;
    this.stamps.remote = writeAtomically(this.remoteFilePath, jsonText({ associations: remoteMembersOf(this.data), cursors }));
    this.cursors = cursors;
  }

  /** The remote members' file beside the store. */
  private get remoteFilePath(): string {
    return this.filePath.replace(/(\.json)?$/, '-remote.json');
  }

  /**
   * Loads fail open: every Session that decodes is kept and bad entries are dropped. Only a file
   * that is not JSON starts empty. Either way the original is copied aside first and stays in
   * place until the next write.
   */
  private ensureLoaded(): void {
    if (this.loaded) return;
    // Taken first: a write that lands while the file is read then shows as a change.
    this.stamps = { sessions: fileStamp(this.filePath), remote: fileStamp(this.remoteFilePath) };
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch (error) {
      if (!(error instanceof Error && isFileMissing(error))) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Unable to read orchestration Session store ${this.filePath}: ${message}`);
      }
      this.data = emptyStore();
      this.loaded = true;
      return;
    }
    const problems: string[] = [];
    try {
      this.data = sanitizeStore(decodeBoundary(JSON.parse(raw), boundary.json), problems);
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof BoundaryDecodeError)) throw error;
      problems.push(`the file is not JSON (${error.message}); starting with no Sessions`);
      this.data = emptyStore();
    }
    this.data = withRemoteMembers(this.data, this.readRemoteMembers(problems));
    if (problems.length > 0) {
      const backupPath = `${this.filePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      fs.copyFileSync(this.filePath, backupPath);
      console.warn(`[OrchestrationSessionStore] Loaded ${this.filePath} with problems; the original is saved as ${backupPath}: ${problems.join('; ')}`);
    }
    this.loaded = true;
  }

  private readRemoteMembers(problems: string[]): Map<string, OrchestrationAssociation[]> {
    const members = new Map<string, OrchestrationAssociation[]>();
    let raw: string;
    try {
      raw = fs.readFileSync(this.remoteFilePath, 'utf8');
    } catch (error) {
      if (error instanceof Error && isFileMissing(error)) return members;
      throw error;
    }
    const file = decodeOptionalBoundary(safeJson(raw), remoteFileSchema);
    if (!file) {
      problems.push(`${this.remoteFilePath} is not a remote members file; its members are left out`);
      return members;
    }
    this.cursors = file.cursors ?? {};
    for (const [sessionId, entries] of Object.entries(file.associations)) {
      const valid = keepValidEntries(entries, associationSchema, `Session ${sessionId} remote members`, problems)
        .map(entry => decodeBoundary(entry, associationSchema))
        .filter(association => association.machine);
      members.set(sessionId, valid);
    }
    return members;
  }
}

function withRemoteMembers(data: OrchestrationSessionStoreData, members: Map<string, OrchestrationAssociation[]>): OrchestrationSessionStoreData {
  if (members.size === 0) return data;
  return {
    ...data,
    sessions: data.sessions.map(session => {
      const remote = (members.get(session.id) ?? []).filter(member => !session.associations.some(association => association.paneId === member.paneId));
      return remote.length > 0 ? { ...session, associations: [...session.associations, ...remote] } : session;
    }),
  };
}

function safeJson(raw: string): JsonValue | undefined {
  try {
    return decodeBoundary(JSON.parse(raw), boundary.json);
  } catch {
    return undefined;
  }
}

/** Each Session's members on other machines, which are saved in their own file. */
function remoteMembersOf(data: OrchestrationSessionStoreData) {
  const remote: Record<string, OrchestrationAssociation[]> = {};
  for (const session of data.sessions) {
    const members = session.associations.filter(association => association.machine);
    if (members.length > 0) remote[session.id] = members;
  }
  return remote;
}

function jsonText(value: OrchestrationSessionStoreData | { associations: Record<string, OrchestrationAssociation[]>; cursors: Record<string, RemoteJournalCursor> }): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** One Session as it stands in the file's list, without its members on other machines. */
function sessionText(session: OrchestrationSessionRecord): string {
  const local = { ...session, associations: session.associations.filter(association => !association.machine) };
  // Every line break in the text is JSON's own layout: one inside a string is written as \n.
  // Joined, not `replaceAll`: that leaves V8 a string of thousands of pieces, which takes far more memory while kept.
  return `    ${JSON.stringify(local, null, 2).split('\n').join('\n    ')}`;
}

const NO_FILE = 'none';

/** What tells one saved version of a file from the next: each save is a new file, renamed into place. */
function fileStamp(filePath: string): string {
  const stat = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.ino}:${stat.mtimeNs}:${stat.size}` : NO_FILE;
}

/**
 * Returns the `fileStamp` of what it saved, which a rename leaves as it is. Taken before the rename:
 * nothing can fail once the file has landed, and another process's file is never taken for this one.
 */
function writeAtomically(filePath: string, text: string | Buffer): string {
  const temporaryPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    fs.writeFileSync(temporaryPath, text, { mode: 0o600 });
    const stamp = fileStamp(temporaryPath);
    fs.renameSync(temporaryPath, filePath);
    return stamp;
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
}

/**
 * Decodes a store, dropping or repairing each bad entry and describing it in `problems`. The
 * sessions array is taken whatever the version or other envelope fields say.
 */
function sanitizeStore(value: JsonValue, problems: string[]): OrchestrationSessionStoreData {
  const envelope = decodeOptionalBoundary(value, boundary.jsonObject) ?? {};
  const entries = decodeOptionalBoundary(envelope.sessions, boundary.array(boundary.json));
  if (!entries) problems.push('found no sessions array');
  return assembleStore(envelope, entries ?? [], problems, (entry, index) => sanitizeSession(entry, index, problems));
}

/** A store from its envelope fields and its Sessions, each checked by `sanitize`; what is wrong with the whole goes in `problems`. */
function assembleStore<Entry>(
  envelope: { version?: JsonValue; selectedSessionId?: JsonValue; order?: JsonValue },
  entries: readonly Entry[],
  problems: string[],
  sanitize: (entry: Entry, index: number) => OrchestrationSessionRecord | undefined,
): OrchestrationSessionStoreData {
  if (envelope.version !== ORCHESTRATION_SESSION_STORE_VERSION) {
    problems.push(`read a store marked version ${JSON.stringify(envelope.version) ?? 'missing'} as version ${ORCHESTRATION_SESSION_STORE_VERSION}`);
  }
  const selectedSessionId = optionalField(envelope.selectedSessionId, boundary.nonEmptyString, 'selectedSessionId', problems);
  const order = optionalField(envelope.order, boundary.array(boundary.nonEmptyString), 'order', problems);
  const sessions: OrchestrationSessionRecord[] = [];
  const ids = new Set<string>();
  entries.forEach((entry, index) => {
    const session = sanitize(entry, index);
    if (!session) return;
    if (ids.has(session.id)) {
      problems.push(`dropped a duplicate of Session ${session.id}`);
      return;
    }
    ids.add(session.id);
    sessions.push(session);
  });
  const data: OrchestrationSessionStoreData = { version: ORCHESTRATION_SESSION_STORE_VERSION, sessions };
  if (selectedSessionId !== undefined) {
    if (ids.has(selectedSessionId)) data.selectedSessionId = selectedSessionId;
    else problems.push(`cleared the selection of missing Session ${selectedSessionId}`);
  }
  // The order is a preference, not a record: forget ids of Sessions that no longer exist.
  if (order) data.order = [...new Set(order)].filter(id => ids.has(id));
  return data;
}

/** An optional envelope field; a present value that fails `schema` is dropped. */
function optionalField<Value>(value: JsonValue | undefined, schema: BoundarySchema<Value>, label: string, problems: string[]): Value | undefined {
  if (value === undefined) return undefined;
  const decoded = decodeOptionalBoundary(value, schema);
  if (decoded === undefined) problems.push(`dropped an invalid ${label}`);
  return decoded;
}

function sanitizeSession(value: JsonValue | OrchestrationSessionRecord, index: number, problems: string[]): OrchestrationSessionRecord | undefined {
  const entry = decodeOptionalBoundary(value, boundary.jsonObject);
  if (!entry) {
    problems.push(`dropped Session entry ${index}: expected an object`);
    return undefined;
  }
  const label = `Session ${decodeOptionalBoundary(entry.id, boundary.nonEmptyString) ?? `entry ${index}`}`;
  const fields: JsonObject = { ...entry };
  for (const [key, schema] of SESSION_LIST_FIELDS) {
    fields[key] = keepValidEntries(entry[key], schema, `${label} ${key}`, problems);
  }
  if (fields.report !== undefined && !decodes(fields.report, reportSchema, `${label} report`, problems)) delete fields.report;
  if (fields.report === undefined) {
    if (fields.reportActivityId !== undefined) problems.push(`${label}: dropped a report activity marker without a report`);
    if (fields.reportAcceptedAt !== undefined) problems.push(`${label}: dropped a report acceptance timestamp without a report`);
    delete fields.reportActivityId;
    delete fields.reportAcceptedAt;
  }
  if (fields.runtime === 'wsl' && decodeOptionalBoundary(fields.wslDistribution, boundary.nonEmptyString) === undefined) {
    problems.push(`dropped ${label}: a WSL Session requires a distribution`);
    return undefined;
  }
  // Omitted runtime means the native host; 'windows' is a legacy alias for it.
  if (fields.runtime === 'windows') delete fields.runtime;
  if (fields.runtime !== 'wsl' && fields.wslDistribution !== undefined) {
    problems.push(`${label}: dropped the WSL distribution of a native Session`);
    delete fields.wslDistribution;
  }
  if (fields.instructionMode !== undefined && !decodes(fields.instructionMode, boundary.enumeration(...SESSION_INSTRUCTION_MODES), `${label} instruction mode`, problems)) delete fields.instructionMode;
  // A Session whose profile can't be read starts its agent directly, as before T-63, rather than being dropped.
  if (fields.usageLimits !== undefined && !decodes(fields.usageLimits, usageLimitsSchema, `${label} usage limits`, problems)) delete fields.usageLimits;
  if (fields.agentProfile !== undefined && !decodes(fields.agentProfile, sessionAgentProfileSchema, `${label} agent profile`, problems)) delete fields.agentProfile;
  // A snooze, a later message, a trigger or a group that can't be read is dropped: the Session shows in the list as before.
  if (fields.snooze !== undefined && !decodes(fields.snooze, snoozeSchema, `${label} snooze`, problems)) delete fields.snooze;
  if (fields.triggers !== undefined) fields.triggers = keepValidEntries(fields.triggers, triggerSchema, `${label} triggers`, problems);
  if (fields.triggerSent !== undefined) fields.triggerSent = keepValidEntries(fields.triggerSent, triggerSentSchema, `${label} sent trigger messages`, problems);
  // Messages from Send a message later carry over as once triggers, and are saved that way with the next write.
  if (fields.later !== undefined) {
    const later = keepValidEntries(fields.later, laterSchema, `${label} later messages`, problems);
    delete fields.later;
    const carried = later.map(item => laterAsTrigger(decodeBoundary(item, laterSchema)));
    if (carried.length > 0) fields.triggers = [...(Array.isArray(fields.triggers) ? fields.triggers : []), ...carried];
  }
  if (fields.accounts !== undefined && !decodes(fields.accounts, accountChoicesSchema, `${label} accounts`, problems)) delete fields.accounts;
  if (fields.groupId !== undefined && !decodes(fields.groupId, boundary.nonEmptyString, `${label} group`, problems)) delete fields.groupId;
  // A snapshot path that can't be read is dropped: the Session runs as one from before T-110 until its next Reload.
  if (fields.agentFarmSnapshot !== undefined && !decodes(fields.agentFarmSnapshot, SNAPSHOT_PATH, `${label} Agent Farm snapshot`, problems)) delete fields.agentFarmSnapshot;
  try {
    const session = decodeBoundary(fields, sessionSchema);
    // Each agent keeps its saved panel id. A Session saved before an agent joined gets that
    // agent's derived id, and an invalid saved id is replaced by it rather than dropping the Session.
    const panelIds = Object.fromEntries(CONFIGURED_AGENT_IDS.map(agent => {
      const saved = Object.hasOwn(session.panelIds, agent) ? session.panelIds[agent] : undefined;
      const id = decodeOptionalBoundary(saved, boundary.nonEmptyString);
      if (saved !== undefined && id === undefined) problems.push(`${label}: replaced an invalid ${agentLabel(agent)} panel id`);
      return [agent, id ?? (session.id === LEGACY_ORCHESTRATION_SESSION_ID ? getPaneChatPanelId(agent) : `__orchestration_panel_${session.id}_${agent}`)];
    }));
    // SAFETY: the map above gives every configured agent an id.
    return { ...session, panelIds: panelIds as Record<ConfiguredAgentId, string> };
  } catch (error) {
    if (!(error instanceof BoundaryDecodeError)) throw error;
    problems.push(`dropped ${label}: ${error.message}`);
    return undefined;
  }
}

/** A missing or non-array list becomes empty; entries that fail `schema` are dropped. */
function keepValidEntries(value: JsonValue | undefined, schema: BoundarySchema<unknown>, label: string, problems: string[]): JsonValue[] {
  if (!Array.isArray(value)) {
    problems.push(`${label}: replaced a missing or non-list value with an empty list`);
    return [];
  }
  return value.filter((item, index) => decodes(item, schema, `${label}[${index}]`, problems));
}

function decodes(value: JsonValue, schema: BoundarySchema<unknown>, label: string, problems: string[]): boolean {
  try {
    decodeBoundary(value, schema);
    return true;
  } catch (error) {
    if (!(error instanceof BoundaryDecodeError)) throw error;
    problems.push(`dropped ${label}: ${error.message}`);
    return false;
  }
}

function emptyStore(): OrchestrationSessionStoreData {
  return { version: ORCHESTRATION_SESSION_STORE_VERSION, sessions: [] };
}

function membershipOf(session: OrchestrationSessionRecord): OrchestrationSessionMembership {
  return {
    id: session.id,
    name: session.name,
    internalSessionId: session.internalSessionId,
    archived: session.archived === true,
    agent: session.agent,
    agentPanelId: session.panelIds[session.agent] ?? null,
    panelIds: Object.values(session.panelIds),
    events: session.events === true,
    associations: session.associations.map(association => {
      const member: OrchestrationSessionMembership['associations'][number] = { paneId: association.paneId, panelIds: [...association.panelIds] };
      if (association.machine) member.machine = { ...association.machine };
      return member;
    }),
  };
}

function cloneStore(value: OrchestrationSessionStoreData): OrchestrationSessionStoreData {
  return cloneJson(value);
}

function cloneJson<Value extends OrchestrationSessionStoreData | OrchestrationSessionRecord>(value: Value): Value {
  // SAFETY: Store values have just passed the versioned boundary schema and contain JSON data only.
  return JSON.parse(JSON.stringify(value)) as Value;
}

/** Freezes JSON data and everything in it. What counts as frozen already needs nothing: text and numbers, and parts frozen here before. */
function deepFreeze<Value extends object>(value: Value): Value {
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

interface FileSystemError extends Error {
  code?: string;
}

function isFileMissing(error: Error): error is FileSystemError {
  // SAFETY: Node filesystem errors expose an optional string `code` property.
  return (error as FileSystemError).code === 'ENOENT';
}
