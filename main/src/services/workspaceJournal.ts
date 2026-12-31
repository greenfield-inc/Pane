import { randomUUID } from 'crypto';
import { blockedPromptKey } from './agentStatus/manifestEngine';
import fs from 'node:fs';
import path from 'node:path';
import { PaneError } from '../../../shared/paneError';
import { fileStamp } from './orchestrationSessionStore';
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
/** Entries the append log holds before the next one is saved by rewriting the snapshot. */
const MAX_LOGGED_ENTRIES = 512;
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
const logHeaderSchema = boundary.object({ snapshotId: boundary.string });
const loggedGenerationSchema = boundary.object({ gen: boundary.number });

function isRetiredEntry(entry: JsonValue): boolean {
  const kind = decodeOptionalBoundary(entry, savedEntryKindSchema)?.kind;
  return kind !== undefined && RETIRED_KINDS.includes(kind);
}

/** An entry as saved: composer text remains ephemeral; durable watches retain only its presence. */
function savedEntry({ heldInput, ...entry }: RunpaneWorkspaceEntry): RunpaneWorkspaceEntry {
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

/**
 * Saved as a complete snapshot (`filePath`) plus an append log beside it, so one entry costs one
 * line. Every snapshot has a new random id. The log's first line names the snapshot it extends, and
 * a log that names any other is ignored. Every MAX_LOGGED_ENTRIES entries, on a GitHub commit and on
 * dispose, a new snapshot takes the log's entries in. Another Pane may have the same files open, so
 * a line counts only while both are as this journal left them; otherwise a new snapshot is saved.
 */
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
  /** The snapshot this journal last loaded or saved, and its `fileStamp`; unset until one has an id. */
  private snapshotId?: string;
  private snapshotStamp?: string;
  /** Size of the log this journal last loaded or wrote; unset while the snapshot has none. */
  private logBytes?: number;
  private loggedEntries = 0;
  /**
   * Set once this journal has added to the current log. Kept open between entries: opening a file to
   * write can cost milliseconds on Windows (virus scans).
   */
  private logFd?: number;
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
        // Read before the snapshot: if another Pane folds in between, the snapshot has these entries.
        const logPath = `${this.filePath}.log`;
        const log = fs.existsSync(logPath) ? fs.readFileSync(logPath) : Buffer.alloc(0);
        // Taken before the read: a save that lands meanwhile then shows as a change.
        const stamp = fileStamp(this.filePath);
        const saved = decodeBoundary(JSON.parse(fs.readFileSync(this.filePath, 'utf8')), boundary.object({
          epoch: boundary.string, generation: boundary.number, githubState: boundary.jsonObject,
          entries: boundary.array(boundary.json), snapshotId: boundary.optional(boundary.string),
        }));
        // An older Pane saves no id. Its snapshot is replaced by the next save, never extended.
        if (saved.snapshotId) {
          this.snapshotId = saved.snapshotId;
          this.snapshotStamp = stamp;
        }
        this.epoch = saved.epoch;
        this.nextGeneration = saved.generation;
        this.githubState = saved.githubState;
        const logged = this.decodeLog(log);
        const entries = decodeBoundary([...saved.entries, ...logged].filter((entry) => !isRetiredEntry(entry)), boundary.array(workspaceEntrySchema));
        this.ring.push(...entries.slice(-this.capacity));
      } catch {
        throw new PaneError('ERR_WATCH_JOURNAL_READ', 'The saved watch journal could not be read. Watching did not start.', 'Restore workspace-journal.json from backup, or move it aside to explicitly reset watch cursors.');
      }
    }
  }

  /** Baseline and emitted transitions share an atomic file replacement, before any waiter wakes. */
  commitGithubState(state: JsonObject, entries: Array<Omit<RunpaneWorkspaceEntry, 'gen' | 'at' | 'paneName'>>): void {
    const full = entries.map((entry, index) => ({
      ...(this.lookupPane(entry.paneId) ?? { paneName: entry.paneId }), ...entry,
      gen: this.nextGeneration + index + 1, at: new Date(this.now()).toISOString(),
    }));
    const ring = [...this.ring, ...full].slice(-this.capacity);
    const generation = this.nextGeneration + full.length;
    this.persist(ring, generation, state);
    this.githubState = state;
    this.ring.splice(0, this.ring.length, ...ring);
    this.nextGeneration = generation;
    this.notify(full);
    if (full.length) this.resolveWaiters(generation);
  }

  /** Entries logged after the loaded snapshot. */
  private decodeLog(bytes: Buffer): JsonValue[] {
    // A last line without its newline was never acknowledged.
    const length = bytes.lastIndexOf('\n') + 1;
    if (!length) return [];
    const [header, ...lines] = bytes.toString('utf8', 0, length).split('\n').slice(0, -1);
    const { snapshotId } = decodeBoundary(JSON.parse(header), logHeaderSchema);
    if (!lines.length || snapshotId !== this.snapshotId) return [];
    const entries = lines.map(line => decodeBoundary(JSON.parse(line), boundary.json));
    this.nextGeneration = decodeBoundary(entries.at(-1), loggedGenerationSchema).gen;
    this.logBytes = bytes.length;
    // Nothing may follow an unfinished line, so the next entry is saved with a new snapshot.
    this.loggedEntries = length < bytes.length ? MAX_LOGGED_ENTRIES : entries.length;
    return entries;
  }

  private logSize(): number | undefined {
    return fs.statSync(`${this.filePath}.log`, { throwIfNoEntry: false })?.size;
  }

  /** True while the snapshot and the log are as this journal last loaded or saved them. */
  private filesUnchanged(filePath: string): boolean {
    return fileStamp(filePath) === this.snapshotStamp && this.logSize() === this.logBytes;
  }

  /**
   * Adds one entry to the log as a line. False when another Pane changed the files meanwhile, so the
   * line may not count. Throws with the saved entries as they were.
   */
  private appendToLog(filePath: string, entry: RunpaneWorkspaceEntry): boolean {
    const before = this.logBytes;
    const header = before === undefined ? `${JSON.stringify({ snapshotId: this.snapshotId })}\n` : '';
    const line = Buffer.from(`${header}${JSON.stringify(savedEntry(entry))}\n`);
    // Exclusive when new, so two Panes never both start the same log.
    this.logFd ??= fs.openSync(`${filePath}.log`, before === undefined ? 'ax' : 'a', 0o600);
    try {
      for (let written = 0; written < line.length;) {
        written += fs.writeSync(this.logFd, line, written, line.length - written);
      }
      this.logBytes = (before ?? 0) + line.length;
      this.loggedEntries += 1;
      return this.filesUnchanged(filePath);
    } catch (error) {
      try {
        fs.truncateSync(`${filePath}.log`, before);
        this.logBytes = before;
      } catch {
        // The line may still be there. A snapshot without it ends this log, now or with the next save.
        this.loggedEntries = MAX_LOGGED_ENTRIES;
        try {
          this.logBytes = this.logSize();
          this.persist(this.ring, this.nextGeneration, this.githubState, true);
        } catch {
          // The next save or dispose tries again.
        }
      }
      throw error;
    }
  }

  private closeLog(): void {
    const fd = this.logFd;
    this.logFd = undefined;
    try {
      if (fd !== undefined) fs.closeSync(fd);
    } catch {
      // Every saved line is already written.
    }
  }

  /** Saves a new snapshot. With `onlyIfUnchanged`, leaves files that another Pane has changed alone. */
  private persist(entries: RunpaneWorkspaceEntry[], generation: number, githubState = this.githubState, onlyIfUnchanged = false): void {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const snapshotId = randomUUID();
    const temporary = `${this.filePath}.tmp-${snapshotId}`;
    let stamp: string;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ snapshotId, epoch: this.epoch, generation, githubState, entries: entries.map(savedEntry) }), { mode: 0o600 });
      stamp = fileStamp(temporary);
      if (onlyIfUnchanged && !this.filesUnchanged(this.filePath)) return;
      fs.renameSync(temporary, this.filePath);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
    this.snapshotId = snapshotId;
    this.snapshotStamp = stamp;
    this.logBytes = undefined;
    this.loggedEntries = 0;
    this.closeLog();
    try {
      fs.rmSync(`${this.filePath}.log`, { force: true });
    } catch {
      // It names another snapshot, so loading ignores it, and the next save tries again.
    }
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
    this.disposed = true;
    if (this.logFd === undefined) return;
    try {
      // An older Pane reads only the snapshot.
      this.persist(this.ring, this.nextGeneration, this.githubState, true);
    } catch (error) {
      console.error('[WorkspaceJournal] Could not fold the append log into the snapshot; the next start reads both:', error);
    }
    this.closeLog();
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
    const canAppend = this.filePath && !this.disposed && this.loggedEntries < MAX_LOGGED_ENTRIES && this.filesUnchanged(this.filePath);
    if (!canAppend || !this.appendToLog(this.filePath, full)) {
      this.persist([...this.ring, full].slice(-this.capacity), full.gen);
    }
    this.nextGeneration = full.gen;
    this.ring.push(full);
    if (this.ring.length > this.capacity) this.ring.shift();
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
