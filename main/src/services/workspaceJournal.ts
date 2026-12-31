import { randomUUID } from 'crypto';
import { blockedPromptKey } from './agentStatus/manifestEngine';
import fs from 'node:fs';
import path from 'node:path';
import { PaneError } from '../../../shared/paneError';
import { workspaceEntrySchema, type JournalEntry } from './workspaceJournalSchema';
import type { PaneEventArgument, PaneEventSink } from '../core/eventSink';
import type { AgentState } from '../../../shared/types/agentStatus';
import { boundary, decodeBoundary, decodeOptionalBoundary, type JsonObject, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import { extractWorkspaceHeldInput, type WorkspaceHeldInputScreen } from './workspaceHeldInput';
import type {
  RunpaneWorkspaceEntry,
  RunpaneWorkspaceEntryKind,
} from '../../../shared/types/runpaneOrchestration';

export interface WorkspacePaneMetadata {
  paneId: string;
  paneName: string;
  repoId?: number;
  repoName?: string;
  worktreePath?: string;
}

interface WorkspacePanelMetadata {
  panelId: string;
  paneId: string;
  isCliPanel?: boolean;
  agentType?: string;
  panelTitle?: string;
  lastActivityAt?: string;
  /** Pause stopped this panel: its exit is journalled as `panel.paused`, not `panel.exited`. */
  paused?: boolean;
  /** The live viewport and its typed layer; held input is read from the typed layer only. */
  screen?: WorkspaceHeldInputScreen;
}

export interface WorkspaceJournalFilter {
  kinds?: readonly RunpaneWorkspaceEntryKind[];
  paneIds?: readonly string[];
  /** Named Session id; membership is resolved on every read, so associate and detach apply at once. */
  sessionId?: string;
  excludePaneIds?: readonly string[];
  repoId?: number;
  nameContains?: string;
  agentsOnly?: boolean;
  includeHeldInput?: boolean;
  includeHeldInputPresence?: boolean;
}

export interface WorkspaceJournalReadResult {
  entries: RunpaneWorkspaceEntry[];
  generation: number;
  dropped?: number;
}

export interface WorkspaceJournalDelivery {
  entry: RunpaneWorkspaceEntry;
  /** Watches that were waiting when the entry was appended and received it. */
  liveWatchers: number;
}

interface WorkspaceWaiter {
  cursor: number;
  filter: WorkspaceJournalFilter;
  limit: number;
  key: string;
  timer: ReturnType<typeof setTimeout>;
  resolve(result: WorkspaceJournalReadResult & { timedOut: boolean }): void;
  cancel(): void;
}

/** A named Session's current members, as a Session-scoped filter sees them. */
export interface WorkspaceSessionMembership {
  /** Associated Pane id to the panel ids its association is limited to (empty: every panel). */
  panes: ReadonlyMap<string, readonly string[]>;
  /** The Session's own hidden owner Pane and orchestrator panels, never reported. */
  ownPaneIds: ReadonlySet<string>;
  ownPanelIds: ReadonlySet<string>;
}

interface WorkspaceJournalOptions {
  filePath?: string;
  capacity?: number;
  now?: () => number;
  resolvePane?: (paneId: string) => WorkspacePaneMetadata | undefined;
  resolvePanel?: (panelId: string) => WorkspacePanelMetadata | undefined;
  /** Current members of a named Session; undefined when the Session no longer exists. */
  resolveSessionMembership?: (sessionId: string) => WorkspaceSessionMembership | undefined;
  /** A panel must stay blocked this long before `agent.blocked` is journalled; 0 journals at once. */
  blockedDebounceMs?: number;
}

/** Called with every entry the journal appends. */
export type WorkspaceJournalListener = (entry: RunpaneWorkspaceEntry) => void;

/** One `panel:agentStatus` event as the journal receives it, from a terminal or a chat tab. */
export interface WorkspaceAgentStatus {
  panelId: string;
  /** The Pane the panel is in. */
  paneId: string;
  state: AgentState;
  reason?: string | null;
}

/** Called with every agent status the journal receives, journalled or not (chat tabs are not). */
export type WorkspaceAgentStatusListener = (status: WorkspaceAgentStatus) => void;

const DEFAULT_CAPACITY = 4096;
/**
 * Long enough that a prompt-like line flashing past in normal output never becomes
 * `agent.blocked`, short enough that a real question surfaces within seconds.
 */
export const BLOCKED_DEBOUNCE_MS = 2_000;
const MAX_WAITERS = 64;
const MAX_WAITERS_PER_KEY = 8;
const agentStateSchema = boundary.enumeration('blocked', 'working', 'idle', 'unknown');
const sessionEventSchema = boundary.object({
  id: boundary.string,
  name: boundary.optional(boundary.string),
  projectId: boundary.optional(boundary.number),
  worktreePath: boundary.optional(boundary.string),
});
const agentStatusEventSchema = boundary.object({
  panelId: boundary.string,
  sessionId: boundary.string,
  state: agentStateSchema,
  reason: boundary.optional(boundary.nullable(boundary.string)),
  screenLines: boundary.optional(boundary.array(boundary.string)),
});
const sessionMembershipEventSchema = boundary.object({
  sessionId: boundary.string,
  kind: boundary.string,
  sessionName: boundary.optional(boundary.string),
  paneIds: boundary.optional(boundary.array(boundary.string)),
});
/** Kinds only a consumer that lists them in `kinds` receives; a Session scope alone does not. */
const EXPLICIT_ONLY_KINDS: readonly RunpaneWorkspaceEntryKind[] = [
  'agent.progress',
  'agent.report.missing',
];
/** Kinds an older build wrote and this one no longer emits; a saved journal skips them instead of failing to load. */
const RETIRED_KINDS: readonly string[] = ['panel.resumed', 'item.created', 'item.answered', 'session.created', 'session.archived', 'orchestrator.turn_ended'];
const savedEntryKindSchema = boundary.object({ kind: boundary.string });
/** A log this full is folded into a new snapshot. The bytes bound disk use and load time, the lines what an older build misses. */
const MAX_LOG_BYTES = 4 * 1024 * 1024;
const MAX_LOG_LINES = 500;
const savedJournalSchema = boundary.object({
  epoch: boundary.string, generation: boundary.number, githubState: boundary.jsonObject,
  entries: boundary.array(boundary.json),
  log: boundary.optional(boundary.string),
});
const savedLogLineSchema = boundary.object({
  generation: boundary.number, githubState: boundary.optional(boundary.jsonObject),
  entries: boundary.array(boundary.json),
});

function isRetiredEntry(entry: JsonValue): boolean {
  const kind = decodeOptionalBoundary(entry, savedEntryKindSchema)?.kind;
  return kind !== undefined && RETIRED_KINDS.includes(kind);
}

function decodeSavedEntries(entries: JsonValue[]): JournalEntry[] {
  return decodeBoundary(entries.filter(entry => !isRetiredEntry(entry)), boundary.array(workspaceEntrySchema));
}

function truncateLog(file: string, bytes: number): void {
  try {
    // Unlike truncateSync, this asks for no read access, which a program holding the file open may refuse.
    const opened = fs.openSync(file, fs.constants.O_WRONLY);
    try { fs.ftruncateSync(opened, bytes); } finally { fs.closeSync(opened); }
  } catch { /* Another Pane deleted it, or nothing was appended. */ }
}

/** What a snapshot naming this log starts with. No two snapshots share an id, so this tells them apart. */
const snapshotStart = (logId: string) => `{"log":"${logId}"`;
/** Matches only names Pane generated, so clean-up leaves a person's own copies alone. */
const LOG_NAME_END = /^\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.log$/;

function readSnapshotStart(filePath: string): string {
  const file = fs.openSync(filePath, 'r');
  try {
    const start = Buffer.alloc(snapshotStart(randomUUID()).length);
    return start.toString('utf8', 0, fs.readSync(file, start, 0, start.length, 0));
  } finally {
    fs.closeSync(file);
  }
}

/** A log no snapshot names is only litter, so one that is locked waits for the next start. */
function deleteLog(file: string): void {
  try { fs.rmSync(file, { force: true }); } catch { /* Deleted by the next load. */ }
}

/** Composer text remains ephemeral; durable watches retain only its presence. */
function withoutHeldInput({ heldInput, ...entry }: JournalEntry): JournalEntry {
  if (heldInput) entry.heldInputPresent = true;
  return entry;
}

/** Kinds only a consumer that asks for them (by `kinds`, or a Session scope) receives, so older clients never see them. */
const OPT_IN_KINDS: readonly RunpaneWorkspaceEntryKind[] = [
  'panel.stopped',
  'panel.paused',
  'panel.unpaused',
  'pane.associated',
  'pane.detached',
  'pr.conflicted',
  'pr.checks',
  'pr.merged',
  'pr.closed',
  'pr.head',
  'pr.base_changed',
  'pr.base_deleted',
  'pr.review',
  'pr.comment',
  'pr.stopped',
  'github.unavailable',
  'github.recovered',
];
/**
 * Kinds that still pass `agentsOnly` without an agent type: Pane-level kinds and reports,
 * including an expected report missing from a wrapper launch not yet detected.
 */
const AGENTS_ONLY_EXEMPT_KINDS: readonly RunpaneWorkspaceEntryKind[] = ['pane.created', 'pane.gone', 'agent.report', ...EXPLICIT_ONLY_KINDS, ...OPT_IN_KINDS];
/**
 * Agent-state kinds are only journalled for agent panels, so they pass `agentsOnly` without an
 * agent type: a wrapper launch (`agent-farm run`) whose agent Pane has not identified yet.
 */
const AGENT_PANEL_KINDS: readonly RunpaneWorkspaceEntryKind[] = ['agent.busy', 'agent.ready', 'agent.blocked', 'agent.unknown', 'agent.idle'];
const panelExitEventSchema = boundary.object({
  type: boundary.string,
  source: boundary.object({
    panelId: boundary.string,
    sessionId: boundary.string,
  }),
  data: boundary.object({
    exitCode: boundary.optional(boundary.number),
    signal: boundary.optional(boundary.number),
    by: boundary.optional(boundary.string),
  }),
});

export class WorkspaceJournal implements PaneEventSink {
  epoch: string = randomUUID();
  githubState: JsonObject = {};
  private readonly filePath?: string;
  private readonly ring: JournalEntry[] = [];
  private readonly paneById = new Map<string, WorkspacePaneMetadata>();
  private readonly stateByPanel = new Map<string, AgentState>();
  private readonly readySinceByPanel = new Map<string, number>();
  private readonly reportedTurn = new Set<string>();
  private readonly exitedPanels = new Set<string>();
  private readonly waiters = new Set<WorkspaceWaiter>();
  private readonly listeners = new Set<WorkspaceJournalListener>();
  private readonly agentStatusListeners = new Set<WorkspaceAgentStatusListener>();
  /** Blocked statuses waiting out the debounce before they are journalled. */
  private readonly pendingBlocked = new Map<string, ReturnType<typeof setTimeout>>();
  /** The rule behind each journalled block, so a different prompt while blocked is journalled too. */
  private readonly blockedPromptByPanel = new Map<string, string>();
  private readonly blockedDebounceMs: number;
  private readonly capacity: number;
  private readonly now: () => number;
  private readonly resolvePane?: WorkspaceJournalOptions['resolvePane'];
  private readonly resolvePanel?: WorkspaceJournalOptions['resolvePanel'];
  private readonly resolveSessionMembership?: WorkspaceJournalOptions['resolveSessionMembership'];
  private nextGeneration = 0;
  /**
   * The snapshot at `filePath` names the log that continues it. An instance only ever appends to a log
   * named by a snapshot it wrote itself, so two Panes on one journal never share a log, and the last
   * snapshot written wins. This is that log, once this instance has written a snapshot.
   */
  private log?: { id: string; bytes: number; lines: number };
  private disposed = false;

  constructor(options: WorkspaceJournalOptions = {}) {
    this.filePath = options.filePath;
    this.capacity = options.capacity ?? DEFAULT_CAPACITY;
    this.now = options.now ?? Date.now;
    this.resolvePane = options.resolvePane;
    this.resolvePanel = options.resolvePanel;
    this.resolveSessionMembership = options.resolveSessionMembership;
    this.blockedDebounceMs = options.blockedDebounceMs ?? BLOCKED_DEBOUNCE_MS;
    if (this.filePath && fs.existsSync(this.filePath)) {
      try {
        this.load(this.filePath);
      } catch {
        throw new PaneError('ERR_WATCH_JOURNAL_READ', 'The saved watch journal could not be read. Watching did not start.', 'Quit Pane, then restore workspace-journal.json together with its workspace-journal.json.<id>.log from the same backup, or move both aside to explicitly reset watch cursors.');
      }
    }
  }

  /** Baseline and emitted transitions share one log line or snapshot, on disk before any waiter wakes. */
  commitGithubState(state: JsonObject, entries: Array<Omit<RunpaneWorkspaceEntry, 'gen' | 'at' | 'paneName'>>): void {
    const full = entries.map((entry, index) => ({
      ...(this.lookupPane(entry.paneId) ?? { paneName: entry.paneId }), ...entry,
      gen: this.nextGeneration + index + 1, at: new Date(this.now()).toISOString(),
    }));
    const generation = this.nextGeneration + full.length;
    this.persist(full, generation, state);
    this.githubState = state;
    this.remember(full);
    this.nextGeneration = generation;
    this.notify(full);
    if (full.length) this.resolveWaiters(generation);
  }

  private logPath(id: string): string {
    return `${this.filePath}.${id}.log`;
  }

  private load(filePath: string): void {
    // Listed first: a log is created only after a snapshot names it, so one the snapshot read next does not name is dead.
    const directory = path.dirname(filePath);
    const base = path.basename(filePath);
    const logs = fs.readdirSync(directory).filter(name => name.startsWith(base) && LOG_NAME_END.test(name.slice(base.length)));
    const snapshot = fs.readFileSync(filePath, 'utf8');
    const saved = decodeBoundary(JSON.parse(snapshot), savedJournalSchema);
    const log = saved.log && this.logPath(saved.log);
    let text = '';
    let failure: unknown;
    try {
      if (log) text = fs.readFileSync(log, 'utf8');
    } catch (error) {
      // A snapshot has no log until its first append.
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) failure = error;
    }
    // Another Pane replaced the snapshot meanwhile, so this log may be deleted or incomplete.
    if (!snapshot.startsWith(readSnapshotStart(filePath))) return this.load(filePath);
    if (failure) throw failure;
    // Without its newline the last line is torn: its append never returned, so nobody saw the entry.
    const lines = text.split('\n').slice(0, -1).map(line => decodeBoundary(JSON.parse(line), savedLogLineSchema));
    this.epoch = saved.epoch;
    this.githubState = saved.githubState;
    this.nextGeneration = saved.generation;
    this.remember(decodeSavedEntries(saved.entries));
    for (const line of lines) {
      this.githubState = line.githubState ?? this.githubState;
      this.nextGeneration = line.generation;
      this.remember(decodeSavedEntries(line.entries));
    }
    for (const name of logs) if (path.join(directory, name) !== log) deleteLog(path.join(directory, name));
  }

  private remember(entries: JournalEntry[]): void {
    this.ring.push(...entries);
    if (this.ring.length > this.capacity) this.ring.splice(0, this.ring.length - this.capacity);
  }

  private persist(added: JournalEntry[], generation: number, githubState?: JsonObject): void {
    if (!this.filePath) return;
    if (this.appendToLog(this.filePath, { generation, githubState, entries: added.map(withoutHeldInput) })) return;
    try {
      this.writeSnapshot(this.filePath, [...this.ring, ...added].slice(-this.capacity), generation, githubState ?? this.githubState);
    } catch (error) {
      // The event failed, so its line must not stay readable. This log is not used again.
      if (this.log) truncateLog(this.logPath(this.log.id), this.log.bytes);
      this.log = undefined;
      throw error;
    }
  }

  /** False when the event still needs a snapshot: the log is full or cannot be written, or either file is not the one this instance wrote. */
  private appendToLog(filePath: string, line: { generation: number; githubState?: JsonObject; entries: JournalEntry[] }): boolean {
    const log = this.log;
    if (!log || this.disposed || log.bytes >= MAX_LOG_BYTES || log.lines >= MAX_LOG_LINES) return false;
    const file = this.logPath(log.id);
    const text = `${JSON.stringify(line)}\n`;
    try {
      if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) !== log.bytes) return false;
      // Only the first line may create the log, so a moved one fails. Write-only: on Windows, read access made this about 50 times slower.
      const opened = fs.openSync(file, log.bytes ? fs.constants.O_WRONLY | fs.constants.O_APPEND : 'a', 0o600);
      try { fs.writeFileSync(opened, text); } finally { fs.closeSync(opened); }
      // Checked after the append: if another Pane replaced the snapshot by now, nobody will read this line.
      if (readSnapshotStart(filePath) !== snapshotStart(log.id)) return false;
    } catch {
      return false;
    }
    this.log = { id: log.id, bytes: log.bytes + Buffer.byteLength(text), lines: log.lines + 1 };
    return true;
  }

  private writeSnapshot(filePath: string, entries: JournalEntry[], generation: number, githubState: JsonObject, closing = false): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temporary = `${filePath}.tmp-${randomUUID()}`;
    const id = randomUUID();
    const previous = this.log;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ log: id, epoch: this.epoch, generation, githubState, entries: entries.map(withoutHeldInput) }), { mode: 0o600 });
      // Closing adds no event, so it must not replace what another Pane wrote. Last thing before the rename.
      if (closing && previous && readSnapshotStart(filePath) !== snapshotStart(previous.id)) return;
      fs.renameSync(temporary, filePath);
      this.log = { id, bytes: 0, lines: 0 };
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
    if (previous) deleteLog(this.logPath(previous.id));
  }

  /** Calls `listener` with every appended entry; returns the unsubscribe function. */
  subscribe(listener: WorkspaceJournalListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Calls `listener` with every agent status event; returns the unsubscribe function. */
  onAgentStatus(listener: WorkspaceAgentStatusListener): () => void {
    this.agentStatusListeners.add(listener);
    return () => this.agentStatusListeners.delete(listener);
  }

  get generation(): number {
    return this.nextGeneration;
  }

  get oldestGeneration(): number {
    return this.ring[0]?.gen ?? this.nextGeneration + 1;
  }

  readySince(panelId: string): number | undefined {
    return this.readySinceByPanel.get(panelId);
  }

  rememberPane(metadata: WorkspacePaneMetadata): void {
    this.paneById.set(metadata.paneId, metadata);
  }

  append(entry: Omit<RunpaneWorkspaceEntry, 'gen' | 'at'>): RunpaneWorkspaceEntry {
    return this.deliver(entry).entry;
  }

  /**
   * Appends a Pane-level entry raised by a daemon service (the Session PR monitor), filling in the
   * Pane's name and repo (the id stands in for an unknown Pane's name, as for membership entries).
   */
  appendPaneEntry(
    paneId: string,
    entry: Omit<RunpaneWorkspaceEntry, 'gen' | 'at' | keyof WorkspacePaneMetadata>,
  ): RunpaneWorkspaceEntry {
    return this.deliverPaneEntry(paneId, entry).entry;
  }

  /**
   * Like `appendPaneEntry`, and also says how many watches were waiting for this entry right now
   * and received it. A snapshot: a named cursor that re-arms later still reads the entry.
   */
  deliverPaneEntry(
    paneId: string,
    entry: Omit<RunpaneWorkspaceEntry, 'gen' | 'at' | keyof WorkspacePaneMetadata>,
  ): WorkspaceJournalDelivery {
    const pane = this.lookupPane(paneId) ?? { paneId, paneName: paneId };
    return this.deliver({ ...pane, ...entry });
  }

  /** Activity includes events held by cadence or hidden by the output-kind filter. */
  activityGeneration(filter: WorkspaceJournalFilter): number {
    const matches = this.matcher({ ...filter, kinds: [...new Set(this.ring.map(entry => entry.kind))] });
    for (let index = this.ring.length - 1; index >= 0; index--) {
      const entry = this.ring[index];
      if (entry.kind !== 'agent.idle' && !entry.replay && !entry.baseline && matches(entry)) return entry.gen;
    }
    return 0;
  }

  readAfter(cursor: number, filter: WorkspaceJournalFilter = {}, limit = 256): WorkspaceJournalReadResult {
    const firstAvailableCursor = this.oldestGeneration - 1;
    const dropped = cursor < firstAvailableCursor ? firstAvailableCursor - cursor : undefined;
    const effectiveCursor = Math.max(cursor, firstAvailableCursor);
    const matches = this.matcher(filter);
    const matchingEntries = this.ring
      .filter(entry => entry.gen > effectiveCursor && matches(entry));
    const entries = matchingEntries
      .slice(0, Math.max(1, limit))
      .map(entry => projectWorkspaceEntry(entry, filter));
    const generation = matchingEntries.length > entries.length
      ? entries.at(-1)?.gen ?? effectiveCursor
      : this.nextGeneration;
    return { entries, generation, dropped };
  }

  /**
   * Returns a predicate for `filter`. A Session scope is resolved once, now, so each read sees the
   * Session's current members: a Pane associated after the watch started is included, and a
   * detached Pane drops out without the consumer re-arming.
   */
  matcher(filter: WorkspaceJournalFilter): (entry: RunpaneWorkspaceEntry) => boolean {
    const membership = filter.sessionId === undefined ? undefined : this.resolveSessionMembership?.(filter.sessionId);
    return entry => matchesFilter(entry, filter, membership);
  }

  waitAfter(
    cursor: number,
    filter: WorkspaceJournalFilter,
    timeoutMs: number,
    limit = 256,
    key = 'anonymous',
    signal?: AbortSignal,
  ): Promise<WorkspaceJournalReadResult & { timedOut: boolean }> {
    signal?.throwIfAborted();
    const existing = this.readAfter(cursor, filter, limit);
    if (existing.entries.length > 0 || existing.dropped || timeoutMs === 0) {
      return Promise.resolve({ ...existing, timedOut: existing.entries.length === 0 });
    }

    if (this.waiters.size >= MAX_WAITERS) {
      return Promise.reject(new Error(`Workspace watch limit reached (${MAX_WAITERS})`));
    }
    const keyCount = [...this.waiters].filter(waiter => waiter.key === key).length;
    if (keyCount >= MAX_WAITERS_PER_KEY) {
      return Promise.reject(new Error(`Workspace watch limit reached for ${key} (${MAX_WAITERS_PER_KEY})`));
    }

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(waiter.timer);
        this.waiters.delete(waiter);
        signal?.removeEventListener('abort', waiter.cancel);
      };
      const waiter: WorkspaceWaiter = {
        cursor,
        filter,
        limit,
        key,
        timer: setTimeout(() => {
          waiter.resolve({ ...this.readAfter(cursor, filter, limit), timedOut: true });
        }, timeoutMs),
        resolve: result => { cleanup(); resolve(result); },
        cancel: () => { cleanup(); reject(signal?.reason ?? new Error('Workspace watch cancelled')); },
      };
      this.waiters.add(waiter);
      signal?.addEventListener('abort', waiter.cancel, { once: true });
    });
  }

  /** A follow-up can reach a working tab before it ever shows idle. */
  inputSubmitted(panelId: string): void {
    this.reportedTurn.delete(panelId);
  }

  send(channel: string, ...args: PaneEventArgument[]): void {
    if (channel === 'session:created' || channel === 'session:updated') {
      const payload = decodeOptionalBoundary(args[0], sessionEventSchema);
      if (!payload) return;
      const pane = paneMetadataFromEvent(payload, this.resolvePane);
      if (!pane) return;
      this.rememberPane(pane);
      if (channel === 'session:created') {
        this.append({ ...pane, kind: 'pane.created', source: 'session' });
      }
      return;
    }

    if (channel === 'session:deleted') {
      const payload = decodeOptionalBoundary(args[0], boundary.object({ id: boundary.string }));
      if (!payload) return;
      const paneId = payload.id;
      const pane = this.lookupPane(paneId);
      if (!pane) return;
      this.append({ ...pane, kind: 'pane.gone', source: 'session' });
      this.paneById.delete(paneId);
      return;
    }

    if (channel === 'orchestration-sessions:changed') {
      const payload = decodeOptionalBoundary(args[0], sessionMembershipEventSchema);
      if (!payload || (payload.kind !== 'associated' && payload.kind !== 'detached')) return;
      const kind = payload.kind === 'associated' ? 'pane.associated' : 'pane.detached';
      for (const paneId of payload.paneIds ?? []) {
        const pane = this.lookupPane(paneId) ?? { paneId, paneName: paneId };
        this.append({ ...pane, kind, source: 'session', sessionId: payload.sessionId, sessionName: payload.sessionName });
      }
      return;
    }

    if (channel === 'panel:agentStatus') {
      const payload = decodeOptionalBoundary(args[0], agentStatusEventSchema);
      if (!payload) return;
      this.consumeAgentStatus(payload);
      for (const listener of [...this.agentStatusListeners]) {
        try {
          listener({ panelId: payload.panelId, paneId: payload.sessionId, state: payload.state, reason: payload.reason });
        } catch (error) {
          console.warn('[WorkspaceJournal] An agent status listener failed:', error);
        }
      }
      return;
    }

    if (channel === 'panel:event') {
      const payload = decodeOptionalBoundary(args[0], panelExitEventSchema);
      if (payload && (payload.type === 'terminal:paused' || payload.type === 'terminal:resumed')) {
        const pane = this.lookupPane(payload.source.sessionId);
        if (!pane) return;
        const panel = this.resolvePanel?.(payload.source.panelId);
        this.append({
          ...pane,
          kind: payload.type === 'terminal:paused' ? 'panel.paused' : 'panel.unpaused',
          panelId: payload.source.panelId,
          panelTitle: panel?.panelTitle,
          agentType: panel?.agentType,
          source: 'session',
          reason: payload.data.by,
        });
        return;
      }
      if (!payload || payload.type !== 'terminal:exit') return;
      const { panelId, sessionId: paneId } = payload.source;
      this.reportedTurn.delete(panelId);
      if (this.exitedPanels.has(panelId)) return;
      const pane = this.lookupPane(paneId);
      if (!pane) return;
      const panel = this.resolvePanel?.(panelId);
      if (panel?.paused) {
        this.stateByPanel.delete(panelId);
        this.readySinceByPanel.delete(panelId);
        return;
      }
      this.append({
        ...pane,
        kind: 'panel.exited',
        panelId,
        panelTitle: panel?.panelTitle,
        agentType: panel?.agentType,
        source: 'exit',
        exitCode: payload.data.exitCode,
        reason: payload.data.signal === undefined ? 'terminal:exit' : `signal:${payload.data.signal}`,
      });
      this.exitedPanels.add(panelId);
      this.stateByPanel.delete(panelId);
      this.readySinceByPanel.delete(panelId);
    }
  }

  dispose(): void {
    for (const timer of this.pendingBlocked.values()) clearTimeout(timer);
    this.pendingBlocked.clear();
    this.listeners.clear();
    this.agentStatusListeners.clear();
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve({ ...this.readAfter(waiter.cursor, waiter.filter, waiter.limit), timedOut: true });
    }
    this.waiters.clear();
    if (this.filePath && this.log?.lines) {
      try {
        this.writeSnapshot(this.filePath, this.ring, this.nextGeneration, this.githubState, true);
      } catch (error) {
        console.warn('[WorkspaceJournal] Could not fold the log on close; the next start reads it:', error);
      }
    }
    // A late event writes a snapshot, which an older build can read.
    this.disposed = true;
  }

  private consumeAgentStatus(payload: AgentStatusPayload): void {
    const { panelId, state } = payload;
    // Any newer status settles a blocked one still waiting out its debounce.
    const pending = this.pendingBlocked.get(panelId);
    if (pending) {
      clearTimeout(pending);
      this.pendingBlocked.delete(panelId);
    }
    if (payload.reason === 'terminal_start') {
      this.reportedTurn.delete(panelId);
      this.exitedPanels.delete(panelId);
      this.stateByPanel.delete(panelId);
      this.readySinceByPanel.delete(panelId);
      this.blockedPromptByPanel.delete(panelId);
      return;
    }
    // Ending the process is not a completed agent turn. terminal:exit records
    // the lifecycle event separately, including user destruction and archive.
    if (payload.reason === 'exit' || payload.reason === 'destroyed') {
      this.reportedTurn.delete(panelId);
      this.stateByPanel.delete(panelId);
      this.readySinceByPanel.delete(panelId);
      this.blockedPromptByPanel.delete(panelId);
      return;
    }
    if (!this.resolvePanel?.(panelId)?.isCliPanel) return;

    if (state === 'blocked' && this.isNewBlock(payload) && this.blockedDebounceMs > 0) {
      const timer = setTimeout(() => {
        this.pendingBlocked.delete(panelId);
        this.publishAgentState(payload);
      }, this.blockedDebounceMs);
      timer.unref?.();
      this.pendingBlocked.set(panelId, timer);
      return;
    }
    this.publishAgentState(payload);
  }

  /** A blocked status for a panel not yet journalled as blocked, or blocked on a different prompt. */
  private isNewBlock(payload: AgentStatusPayload): boolean {
    return this.stateByPanel.get(payload.panelId) !== 'blocked'
      || this.blockedPromptByPanel.get(payload.panelId) !== blockedPromptKey(payload.reason, payload.screenLines);
  }

  /**
   * Journals a CLI panel's settled agent state when it differs from the last one journalled, and a
   * blocked panel again when a different prompt replaced the one it was blocked on.
   */
  private publishAgentState(payload: AgentStatusPayload): void {
    const { panelId, sessionId: paneId, state } = payload;
    const panel = this.resolvePanel?.(panelId);
    if (!panel?.isCliPanel) return;

    const previous = this.stateByPanel.get(panelId);
    const newPrompt = state === 'blocked' && previous === 'blocked' && this.isNewBlock(payload);
    if (previous === state && !newPrompt) return;

    const kind = agentEntryKind(state, previous);
    const reported = this.reportedTurn.delete(panelId);
    if (!kind) { this.rememberState(payload); return; }
    const pane = this.lookupPane(paneId);
    if (!pane) return;
    const now = this.now();
    const lastActivityMs = panel?.lastActivityAt ? Date.parse(panel.lastActivityAt) : Number.NaN;
    const settledMs = kind === 'agent.ready' && Number.isFinite(lastActivityMs)
      ? Math.max(0, now - lastActivityMs)
      : undefined;
    const heldInput = kind === 'agent.ready' ? extractWorkspaceHeldInput(panel.agentType, panel.screen) : undefined;
    const entry: Omit<JournalEntry, 'gen' | 'at'> = {
      ...pane,
      kind,
      panelId,
      panelTitle: panel?.panelTitle,
      agentType: panel?.agentType,
      from: previous,
      to: state,
      source: 'agent',
      reason: payload.reason ?? null,
      settledMs,
    };
    if (heldInput) entry.heldInput = heldInput;
    if (kind === 'agent.blocked' && payload.screenLines?.length) entry.screenLines = payload.screenLines;
    if (kind === 'agent.ready' && reported && !heldInput) entry.reportedTurn = true;
    this.append(entry);
    this.exitedPanels.delete(panelId);
    this.rememberState(payload);
    if (state !== 'idle') this.readySinceByPanel.delete(panelId);
    if (kind === 'agent.ready') this.readySinceByPanel.set(panelId, now);
  }

  /** The last journalled state, and for a blocked panel the prompt it was blocked on. */
  private rememberState(payload: AgentStatusPayload): void {
    this.stateByPanel.set(payload.panelId, payload.state);
    if (payload.state === 'blocked') this.blockedPromptByPanel.set(payload.panelId, blockedPromptKey(payload.reason, payload.screenLines));
    else this.blockedPromptByPanel.delete(payload.panelId);
  }

  private lookupPane(paneId: string): WorkspacePaneMetadata | undefined {
    const existing = this.paneById.get(paneId);
    if (existing) return existing;
    const resolved = this.resolvePane?.(paneId);
    if (resolved) this.rememberPane(resolved);
    return resolved;
  }

  private deliver(entry: Omit<RunpaneWorkspaceEntry, 'gen' | 'at'>): WorkspaceJournalDelivery {
    const full: RunpaneWorkspaceEntry = {
      ...entry,
      gen: this.nextGeneration + 1,
      at: new Date(this.now()).toISOString(),
    };
    this.persist([full], full.gen);
    this.nextGeneration = full.gen;
    this.remember([full]);
    if (full.kind === 'agent.report' && full.panelId && !full.machine) {
      const state = this.stateByPanel.get(full.panelId);
      if (state === 'working' || state === 'blocked') this.reportedTurn.add(full.panelId);
    }
    this.notify([full]);
    return { entry: full, liveWatchers: this.resolveWaiters(full.gen) };
  }

  private notify(entries: RunpaneWorkspaceEntry[]): void {
    for (const entry of entries) {
      for (const listener of [...this.listeners]) {
        try {
          listener(entry);
        } catch (error) {
          console.error('[WorkspaceJournal] listener failed:', error);
        }
      }
    }
  }

  /** Resolves every waiter with something to read; returns how many of them received entry `gen`. */
  private resolveWaiters(gen: number): number {
    let received = 0;
    for (const waiter of [...this.waiters]) {
      const result = this.readAfter(waiter.cursor, waiter.filter, waiter.limit);
      if (result.entries.length === 0 && !result.dropped) continue;
      clearTimeout(waiter.timer);
      this.waiters.delete(waiter);
      if (result.entries.some(entry => entry.gen === gen)) received += 1;
      waiter.resolve({ ...result, timedOut: false });
    }
    return received;
  }
}

interface AgentStatusPayload {
  panelId: string;
  sessionId: string;
  state: AgentState;
  reason?: string | null;
  screenLines?: string[];
}

function agentEntryKind(state: AgentState, previous: AgentState | undefined): RunpaneWorkspaceEntryKind | undefined {
  if (state === 'idle') {
    return previous === 'working' || previous === 'blocked' ? 'agent.ready' : undefined;
  }
  if (state === 'working') return 'agent.busy';
  if (state === 'blocked') return 'agent.blocked';
  return 'agent.unknown';
}

/** Stable identity of a filter, for keying per-consumer state. */
export function workspaceFilterKey(filter: WorkspaceJournalFilter): string {
  return JSON.stringify({
    kinds: [...filter.kinds ?? []].sort(),
    paneIds: [...filter.paneIds ?? []].sort(),
    // A Session scope keys on the Session, never its current Panes, so membership changes keep held state.
    sessionId: filter.sessionId ?? null,
    excludePaneIds: [...filter.excludePaneIds ?? []].sort(),
    repoId: filter.repoId ?? null,
    nameContains: filter.nameContains ?? null,
    agentsOnly: filter.agentsOnly ?? null,
    includeHeldInput: filter.includeHeldInput ?? null,
    includeHeldInputPresence: filter.includeHeldInputPresence ?? null,
  });
}

function matchesFilter(
  entry: JournalEntry,
  filter: WorkspaceJournalFilter,
  membership?: WorkspaceSessionMembership,
): boolean {
  if (filter.kinds && !filter.kinds.includes(entry.kind)) return false;
  if (!filter.kinds && EXPLICIT_ONLY_KINDS.includes(entry.kind)) return false;
  if (!filter.kinds && filter.sessionId === undefined && entry.kind === 'agent.report') return false;
  // A ready-only watch still needs completion. Report subscribers already got this turn.
  if (entry.reportedTurn && (filter.kinds?.includes('agent.report') ?? filter.sessionId !== undefined)) return false;
  if (!filter.kinds && filter.sessionId === undefined && OPT_IN_KINDS.includes(entry.kind)) return false;
  if (filter.sessionId !== undefined && !matchesSession(entry, filter.sessionId, membership)) return false;
  if (filter.paneIds && !filter.paneIds.includes(entry.paneId)) return false;
  if (filter.excludePaneIds && filter.excludePaneIds.includes(entry.paneId)) return false;
  if (filter.repoId !== undefined && entry.repoId !== filter.repoId) return false;
  if (filter.nameContains && !entry.paneName.toLocaleLowerCase().includes(filter.nameContains.toLocaleLowerCase())) return false;
  if (
    filter.agentsOnly
    && !entry.agentType
    && !AGENTS_ONLY_EXEMPT_KINDS.includes(entry.kind)
    && !AGENT_PANEL_KINDS.includes(entry.kind)
  ) return false;
  return true;
}

function matchesSession(
  entry: RunpaneWorkspaceEntry,
  sessionId: string,
  membership: WorkspaceSessionMembership | undefined,
): boolean {
  // Joining and leaving are about the Session itself, so they match even after the Pane left.
  if (entry.kind === 'pane.associated' || entry.kind === 'pane.detached') return entry.sessionId === sessionId;
  if (!membership) return false;
  if (membership.ownPaneIds.has(entry.paneId)) return false;
  if (entry.panelId && membership.ownPanelIds.has(entry.panelId)) return false;
  const panelIds = membership.panes.get(entry.paneId);
  if (!panelIds) return false;
  return !entry.panelId || panelIds.length === 0 || panelIds.includes(entry.panelId);
}

/**
 * Older runpane clients reject kinds they do not know, and a stopped panel reaches every
 * consumer in the baseline after each restart. So it reads as `agent.unknown` (still
 * `running: false`, never `agent.ready`) unless the consumer lists `panel.stopped` in its kinds.
 */
export function presentStoppedPanel(
  entry: RunpaneWorkspaceEntry,
  filter: Pick<WorkspaceJournalFilter, 'kinds'>,
): RunpaneWorkspaceEntry {
  if (entry.kind !== 'panel.stopped') return entry;
  return filter.kinds?.includes('panel.stopped') ? entry : { ...entry, kind: 'agent.unknown' };
}

export function projectWorkspaceEntry(
  entry: JournalEntry,
  filter: WorkspaceJournalFilter,
): RunpaneWorkspaceEntry {
  const projected = { ...entry };
  delete projected.reportedTurn;
  if (!filter.includeHeldInput) delete projected.heldInput;
  if (filter.includeHeldInputPresence && (entry.heldInputPresent || entry.heldInput !== undefined)) {
    projected.heldInputPresent = true;
  } else {
    delete projected.heldInputPresent;
  }
  return projected;
}

function paneMetadataFromEvent(
  payload: {
    id: string;
    name?: string;
    projectId?: number;
    worktreePath?: string;
  },
  resolvePane: WorkspaceJournalOptions['resolvePane'],
): WorkspacePaneMetadata | undefined {
  const paneId = payload.id;
  const resolved = resolvePane?.(paneId);
  return {
    paneId,
    paneName: payload.name ?? resolved?.paneName ?? paneId,
    repoId: payload.projectId ?? resolved?.repoId,
    repoName: resolved?.repoName,
    worktreePath: payload.worktreePath ?? resolved?.worktreePath,
  };
}
