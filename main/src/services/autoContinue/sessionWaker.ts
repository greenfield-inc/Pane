import { sessionWatchCursorName } from '../../../../packages/runpane/src/watchCursor';
import type { RunpaneInboxItemKind, RunpaneWorkspaceEntry, RunpaneWorkspaceEntryKind } from '../../../../shared/types/runpaneOrchestration';
import type { MessageTypeResult } from '../agentMessages/agentMessageService';
import type { SessionInbox } from '../sessionInbox';
import type { SessionPlaceOwner, WorkspaceCursorStore } from '../workspaceCursorStore';
import type { WorkspaceAgentStatus, WorkspaceJournal } from '../workspaceJournal';
import { WatchCadence } from '../workspaceWatchCadence';
import type { WorkspaceWatchLeases } from '../workspaceWatchLeases';
import { stopWatchingMessage, updatesMessage, watchAgainMessage } from './wakeMessage';

/**
 * What starts an orchestrator's next turn. A turn that ended normally (`agent.ready`), a paused
 * worker and a worker's own push (`pr.head`; its checks and reviews follow) don't.
 */
const WAKE_KINDS: readonly RunpaneWorkspaceEntryKind[] = [
  'agent.report', 'agent.report.missing', 'agent.blocked', 'panel.exited', 'panel.stopped',
  'pr.checks', 'pr.conflicted', 'pr.review', 'pr.comment', 'pr.merged', 'pr.closed', 'pr.base_changed', 'pr.base_deleted', 'pr.stopped',
];

/** The grouping `runpane watch --follow` uses: a question on screen must last this long, */
const BLOCKED_SETTLE_MS = 30_000;
/** and reviews, comments and passing checks start at most one turn in this long. */
const MIN_INTERVAL_MS = 10 * 60_000;
const GROUPED_KINDS: readonly RunpaneWorkspaceEntryKind[] = ['pr.review', 'pr.comment', 'pr.checks'];
/** Events this close together are read once. */
const COALESCE_MS = 250;
/** Tabs an app restart brings back settle first. */
const STARTUP_MS = 15_000;
/** A worker still down this long after a start didn't come back. */
const STRANDED_MS = 60_000;
/** A watch that ended this recently may be between two reads. */
const WATCH_GRACE_MS = 5_000;
/** How soon an orchestrator that wasn't at its prompt is looked at again; only while an update waits for it. */
const RETRY_MS = 3_000;
const MAX_RETRY_MS = 30_000;
const MAX_TRIES = 3;
/** Turning the switch on never starts a turn for news older than this. */
const ADOPT_MS = 24 * 60 * 60_000;

type WakerTypeResult = MessageTypeResult | 'typing';

export interface WakerSession {
  id: string;
  name: string;
  /** Its worker Panes. */
  paneIds: readonly string[];
  /** The person paused it (or it is moving): nothing is typed until it resumes. */
  paused: boolean;
}

/** What the waker needs from the running Pane; tests pass a fake. */
export interface SessionWakerHost {
  enabled(): boolean;
  /** Whether Pane can type into this orchestrator tab at all (not a Windows or WSL terminal today). */
  canType(panelId: string): boolean;
  /** Sessions that are not archived. */
  sessions(): WakerSession[];
  orchestratorPanel(sessionId: string): string | null;
  isPanelDown(panelId: string): Promise<boolean>;
  resumePanel(panelId: string): Promise<boolean>;
  /** At its prompt: idle, with no turn running and no unsent text. */
  isAtPrompt(panelId: string): Promise<boolean>;
  /** `typing`: the person began to type there, so nothing was typed. */
  typeIntoTab(panelId: string, text: string): Promise<WakerTypeResult>;
  /** Whether a worker whose process ended, or never came back, still needs its orchestrator. */
  needsLook(entry: RunpaneWorkspaceEntry): boolean;
  /** Workers that owe a report and aren't running. */
  strandedWorkers(): Promise<Array<{ since: string; entry: Pick<RunpaneWorkspaceEntry, 'paneId' | 'panelId' | 'panelTitle' | 'agentType'> }>>;
  /** Asks the person about an orchestrator Pane can't reach; true means try again. */
  askToRetry(session: WakerSession, why: 'restart' | 'type', signal: AbortSignal): Promise<boolean>;
  log(message: string, error?: Error): void;
}

export interface SessionWakerOptions {
  journal: WorkspaceJournal;
  cursors: WorkspaceCursorStore;
  leases: WorkspaceWatchLeases;
  inbox: Pick<SessionInbox, 'list' | 'markTold'>;
  host: SessionWakerHost;
  now?: () => number;
}

interface SessionState {
  running: boolean;
  again: boolean;
  timer?: ReturnType<typeof setTimeout>;
  /** The first unread event of a Session that has no saved place yet. */
  firstGen?: number;
  /** Reads past the saved place; undefined until Pane starts reading for this Session. */
  reading?: { cadence: WatchCadence; gen: number };
  /** Updates ready to type. */
  due: RunpaneWorkspaceEntry[];
  /** The orchestrator tab something waits for. */
  waitsFor?: string;
  retryMs: number;
  restarts: number;
  typingFailures: number;
  /** Set once Pane gave up on this tab and asked the person. */
  gaveUp?: { panelId: string; why: 'restart' | 'type'; card: AbortController };
  /** A tab that turned out to take no typed text. */
  untypable?: string;
}

/**
 * Auto-continue Sessions: starts an orchestrator's next turn when a worker reports, asks or stops, or
 * its PR needs a look. It reads the same journal from the same saved place as the orchestrator's own
 * watch, so each event reaches the Session through one of them, and it types one message only at the
 * orchestrator's prompt. A live watch always wins.
 *
 * Nothing polls. Journal entries, an orchestrator going idle and a watch starting or ending start a look; a timer
 * runs only while an update waits for something. With the switch off it only hands the saved place
 * back and tells each orchestrator it had taken over from, once.
 */
export class SessionWaker {
  private readonly states = new Map<string, SessionState>();
  private readonly fresh = new Map<string, number>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly subscriptions: Array<() => void> = [];
  private readonly now: () => number;
  private coalescing = false;
  private lookAtAll = false;
  private started = false;
  private disposed = false;
  private wasOn = false;

  constructor(private readonly options: SessionWakerOptions) {
    this.now = options.now ?? Date.now;
  }

  start(): void {
    const { journal, leases } = this.options;
    this.wasOn = this.options.host.enabled();
    this.subscriptions.push(
      journal.subscribe(entry => this.onEntry(entry)),
      journal.onAgentStatus(status => this.onStatus(status)),
    );
    leases.onAcquired = name => this.onWatchStarted(name);
    leases.onReleased = name => this.onWatchEnded(name);
    this.subscriptions.push(() => { leases.onAcquired = undefined; leases.onReleased = undefined; });
    this.after(STARTUP_MS, () => { this.started = true; this.lookAtAll = true; this.look(); });
    this.after(STRANDED_MS, () => { void this.journalStranded().catch(error => this.options.host.log('[AutoContinue] Could not look for stopped workers', error instanceof Error ? error : undefined)); });
  }

  /** The switch may have changed. */
  sync(): void {
    const on = this.options.host.enabled();
    if (on === this.wasOn) return;
    this.wasOn = on;
    // Every Session with workers gets a place, so going on tells its orchestrator to stop watching and
    // going off tells it to start, also when nothing has happened in it yet.
    for (const session of this.options.host.sessions()) {
      if (session.paneIds.length > 0 && !this.options.cursors.forSession(session.id)) this.createPlace(session.id, this.options.journal.generation, on ? undefined : 'pane');
    }
    this.lookAtAll = true;
    if (this.started) this.look();
  }

  dispose(): void {
    this.disposed = true;
    for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe();
    for (const timer of this.timers) clearTimeout(timer);
    for (const [sessionId, state] of this.states) {
      clearTimeout(state.timer);
      state.gaveUp?.card.abort();
      this.savePlace(sessionId, state);
    }
    this.states.clear();
    this.options.cursors.flush();
  }

  private onEntry(entry: RunpaneWorkspaceEntry): void {
    if (!this.options.host.enabled()) return;
    if (entry.kind === 'panel.unpaused') this.lookAtAll = true;
    else if (!WAKE_KINDS.includes(entry.kind)) return;
    else if (!this.fresh.has(entry.paneId)) this.fresh.set(entry.paneId, entry.gen);
    if (!this.started || this.coalescing) return;
    this.coalescing = true;
    this.after(COALESCE_MS, () => { this.coalescing = false; this.look(); });
  }

  private onStatus(status: WorkspaceAgentStatus): void {
    if (status.state !== 'idle') return;
    for (const [sessionId, state] of this.states) {
      if (state.waitsFor !== status.panelId) continue;
      state.retryMs = RETRY_MS;
      void this.run(sessionId);
    }
  }

  /** One that was between two watches when the switch went on is told to stop at its next one. */
  private onWatchStarted(name: string): void {
    const place = this.options.cursors.get(name);
    const sessionId = place?.session;
    if (!sessionId || place.tell !== 'stop' || !this.started || !this.options.host.enabled()) return;
    this.after(COALESCE_MS, () => { void this.run(sessionId); });
  }

  private onWatchEnded(name: string): void {
    const sessionId = this.options.cursors.get(name)?.session;
    if (!sessionId) return;
    // The watch moved the saved place: read on from there, so nothing it delivered is typed again.
    const state = this.states.get(sessionId);
    if (state) { state.reading = undefined; state.due = []; }
    if (!this.started || !this.options.host.enabled()) return;
    this.after(WATCH_GRACE_MS + COALESCE_MS, () => { void this.run(sessionId); });
  }

  private look(): void {
    const fresh = new Map(this.fresh);
    const all = this.lookAtAll;
    this.fresh.clear();
    this.lookAtAll = false;
    for (const session of this.options.host.sessions()) {
      const gens = session.paneIds.flatMap(paneId => fresh.get(paneId) ?? []);
      if (gens.length > 0) {
        const state = this.state(session.id);
        state.firstGen = Math.min(state.firstGen ?? Infinity, ...gens);
      }
      if (all || gens.length > 0) void this.run(session.id);
    }
  }

  private state(sessionId: string): SessionState {
    let state = this.states.get(sessionId);
    if (!state) {
      state = { running: false, again: false, due: [], retryMs: RETRY_MS, restarts: 0, typingFailures: 0 };
      this.states.set(sessionId, state);
    }
    return state;
  }

  /** One look at a Session at a time; `step` says when to look again, if nothing else will start one. */
  private async run(sessionId: string): Promise<void> {
    if (this.disposed) return;
    const state = this.state(sessionId);
    state.again = true;
    if (state.running) return;
    state.running = true;
    clearTimeout(state.timer);
    let next: number | undefined;
    try {
      while (state.again && !this.disposed) {
        state.again = false;
        next = await this.step(sessionId, state);
      }
    } catch (error) {
      this.options.host.log(`[AutoContinue] Session ${sessionId} could not be continued`, error instanceof Error ? error : undefined);
      next = MAX_RETRY_MS;
    } finally {
      state.running = false;
    }
    if (next !== undefined && !this.disposed) state.timer = setTimeout(() => { void this.run(sessionId); }, next);
  }

  private async step(sessionId: string, state: SessionState): Promise<number | undefined> {
    const { cursors, host, leases } = this.options;
    const session = host.sessions().find(candidate => candidate.id === sessionId);
    if (!session) {
      this.savePlace(sessionId, state);
      this.states.delete(sessionId);
      return undefined;
    }
    const panelId = host.orchestratorPanel(sessionId);
    if (!panelId) return undefined;
    if (!this.servesTab(state, panelId)) return this.handBack(session, state, panelId);

    let place = cursors.forSession(sessionId);
    if (!place) {
      if (state.firstGen === undefined) return undefined;
      this.createPlace(sessionId, state.firstGen - 1, 'pane');
      place = cursors.forSession(sessionId);
      if (!place) return undefined;
    } else if (place.readBy !== 'pane') {
      // It was told to watch and now needn't, or it has a watch to stop.
      this.setOwner(place.name, sessionId, { readBy: 'pane', tell: place.tell === 'watch' ? undefined : 'stop' });
      if (!leases.isAttached(place.name, WATCH_GRACE_MS)) this.skipOldNews(place.name, state.firstGen);
      place = cursors.forSession(sessionId) ?? place;
    }
    state.firstGen = undefined;

    if (leases.isAttached(place.name, WATCH_GRACE_MS)) {
      // What Pane read and didn't type is read again by the watch, from the saved place.
      state.reading = undefined;
      state.due = [];
      if (place.tell === 'stop') return this.tell(session, state, panelId, place.name, stopWatchingMessage());
      return leases.isAttached(place.name, 0) ? undefined : WATCH_GRACE_MS;
    }

    state.due = this.stillNews(session, [...state.due, ...this.read(sessionId, state, place.name)]);
    const cadence = state.reading?.cadence;
    if (state.due.length === 0) {
      state.waitsFor = undefined;
      this.savePlace(sessionId, state);
      return delayUntil(cadence?.nextDeadline(this.now()), this.now());
    }

    state.waitsFor = panelId;
    if (session.paused) return undefined;
    const wait = await this.waitForPrompt(session, state, panelId, true);
    if (wait !== 'ready') return wait;
    // The checks above take time: type only if this is still the tab, the switch and the news they were for.
    const current = host.sessions().find(candidate => candidate.id === sessionId);
    state.due = this.stillNews(session, state.due);
    if (!current || current.paused || state.due.length === 0 || this.disposed || host.orchestratorPanel(sessionId) !== panelId
      || !this.servesTab(state, panelId) || cursors.forSession(sessionId)?.name !== place.name || leases.isAttached(place.name, WATCH_GRACE_MS)) return COALESCE_MS;

    const told = state.due;
    const result = await host.typeIntoTab(panelId, updatesMessage(session, told, place.tell === 'stop'));
    if (result !== 'delivered') return this.notTyped(session, state, panelId, result);
    state.due = [];
    state.waitsFor = undefined;
    state.typingFailures = 0;
    if (place.tell) this.setOwner(place.name, sessionId, { readBy: 'pane' });
    this.savePlace(sessionId, state);
    this.markTold(sessionId, told);
    return delayUntil(cadence?.nextDeadline(this.now()), this.now());
  }

  private createPlace(sessionId: string, gen: number, readBy: 'pane' | undefined): void {
    const name = sessionWatchCursorName(sessionId);
    this.options.cursors.saveSoon(() => {
      this.options.cursors.create(name, gen, this.options.journal.epoch);
      this.options.cursors.setOwner(name, sessionId, { readBy });
    });
  }

  private setOwner(name: string, sessionId: string, owner: SessionPlaceOwner): void {
    this.options.cursors.saveSoon(() => this.options.cursors.setOwner(name, sessionId, owner));
  }

  private servesTab(state: SessionState, panelId: string): boolean {
    const { host } = this.options;
    return host.enabled() && host.canType(panelId) && state.untypable !== panelId;
  }

  /** The switch is off, or Pane can't type into this tab: the orchestrator's own watch carries on from here. */
  private async handBack(session: WakerSession, state: SessionState, panelId: string): Promise<number | undefined> {
    const { cursors, host, leases } = this.options;
    const place = cursors.forSession(session.id);
    if (place?.readBy === 'pane') {
      this.savePlace(session.id, state);
      // An orchestrator never told to stop still has its watch; one with no workers has nothing to watch.
      const tell = place.tell === 'stop' || session.paneIds.length === 0 || !host.canType(panelId) || state.untypable === panelId ? undefined : 'watch';
      this.setOwner(place.name, session.id, { tell });
    }
    state.reading = undefined;
    state.due = [];
    state.firstGen = undefined;
    const owed = cursors.forSession(session.id);
    if (owed?.tell !== 'watch') {
      state.waitsFor = undefined;
      state.gaveUp?.card.abort();
      state.gaveUp = undefined;
      return undefined;
    }
    if (leases.isAttached(owed.name, WATCH_GRACE_MS)) {
      this.setOwner(owed.name, session.id, {});
      return undefined;
    }
    return this.tell(session, state, panelId, owed.name, watchAgainMessage(session.id, owed.name));
  }

  /** Types one line about the switch at the orchestrator's next prompt. Never restarts a tab for it. */
  private async tell(session: WakerSession, state: SessionState, panelId: string, cursor: string, text: string): Promise<number | undefined> {
    const { cursors, host } = this.options;
    state.waitsFor = panelId;
    if (session.paused) return undefined;
    const before = cursors.forSession(session.id);
    const wait = await this.waitForPrompt(session, state, panelId, false);
    if (wait !== 'ready') return wait;
    const owed = cursors.forSession(session.id);
    // The switch or the tab moved while Pane checked: look again instead of typing yesterday's line.
    if (this.disposed || owed?.name !== cursor || owed.tell !== before?.tell || host.enabled() !== (owed.readBy === 'pane') || host.orchestratorPanel(session.id) !== panelId) return COALESCE_MS;
    const result = await host.typeIntoTab(panelId, text);
    if (result !== 'delivered') return this.notTyped(session, state, panelId, result);
    this.setOwner(cursor, session.id, { readBy: owed.readBy });
    state.waitsFor = undefined;
    state.typingFailures = 0;
    return undefined;
  }

  /** 'ready' when the tab is at its prompt; otherwise when to look again (undefined: its next idle status will). */
  private async waitForPrompt(session: WakerSession, state: SessionState, panelId: string, mayRestart: boolean): Promise<'ready' | number | undefined> {
    const { host } = this.options;
    if (state.gaveUp && state.gaveUp.panelId !== panelId) this.resetTries(state);
    if (await host.isPanelDown(panelId)) {
      if (!mayRestart || state.gaveUp) return undefined;
      if (host.orchestratorPanel(session.id) !== panelId) return COALESCE_MS;
      if (state.restarts >= MAX_TRIES) return this.giveUp(session, state, panelId, 'restart');
      // Counted until the tab reaches its prompt, so one that starts and dies again isn't restarted forever.
      state.restarts += 1;
      await host.resumePanel(panelId).catch(error => {
        host.log(`[AutoContinue] The orchestrator of "${session.name}" did not restart`, error instanceof Error ? error : undefined);
      });
      return this.backOff(state);
    }
    if (!await host.isAtPrompt(panelId)) return this.backOff(state);
    if (state.gaveUp?.why === 'type') return undefined;
    state.gaveUp?.card.abort();
    state.gaveUp = undefined;
    state.restarts = 0;
    state.retryMs = RETRY_MS;
    return 'ready';
  }

  private notTyped(session: WakerSession, state: SessionState, panelId: string, result: Exclude<WakerTypeResult, 'delivered'>): number | undefined {
    if (result === 'unsupported' || result === 'outdated') {
      this.options.host.log(`[AutoContinue] The orchestrator tab of "${session.name}" takes no typed text; it keeps its own watch`);
      state.untypable = panelId;
      return COALESCE_MS;
    }
    if (result === 'gone' || result === 'typing') return this.backOff(state);
    state.typingFailures += 1;
    // Pane can't tell whether a failed send arrived, so it never repeats one for long.
    if (state.typingFailures >= MAX_TRIES) return this.giveUp(session, state, panelId, 'type');
    return this.backOff(state);
  }

  private giveUp(session: WakerSession, state: SessionState, panelId: string, why: 'restart' | 'type'): undefined {
    const card = new AbortController();
    const gaveUp = { panelId, why, card };
    state.gaveUp = gaveUp;
    void this.options.host.askToRetry(session, why, card.signal).then(again => {
      if (!again || state.gaveUp !== gaveUp) return;
      this.resetTries(state);
      void this.run(session.id);
    }).catch(error => this.options.host.log(`[AutoContinue] Could not ask about the orchestrator of "${session.name}"`, error instanceof Error ? error : undefined));
    return undefined;
  }

  private resetTries(state: SessionState): void {
    state.gaveUp?.card.abort();
    state.gaveUp = undefined;
    state.restarts = 0;
    state.typingFailures = 0;
    state.retryMs = RETRY_MS;
  }

  private backOff(state: SessionState): number {
    const wait = state.retryMs;
    state.retryMs = Math.min(MAX_RETRY_MS, wait * 2);
    return wait;
  }

  /** What the Session's place has not delivered yet, held and grouped by the rules `watch --follow` uses. */
  private read(sessionId: string, state: SessionState, name: string): RunpaneWorkspaceEntry[] {
    const { cursors, journal } = this.options;
    const now = this.now();
    if (!state.reading) {
      const place = cursors.commitPending(name);
      if (place?.epoch !== journal.epoch) cursors.create(name, journal.oldestGeneration - 1, journal.epoch);
      state.reading = {
        gen: place?.epoch === journal.epoch ? place.gen : journal.oldestGeneration - 1,
        cadence: new WatchCadence({ settleMs: 0, blockedSettleMs: BLOCKED_SETTLE_MS, minIntervalMs: MIN_INTERVAL_MS, emitKinds: WAKE_KINDS, groupKinds: GROUPED_KINDS, key: sessionId }),
      };
    }
    const { reading } = state;
    const read = journal.readAfter(reading.gen, WatchCadence.observeFilter({ sessionId, kinds: WAKE_KINDS }), Number.MAX_SAFE_INTEGER);
    reading.gen = Math.max(reading.gen, read.generation);
    reading.cadence.ingest(read.entries.filter(entry => !entry.replay && !entry.baseline), now);
    return reading.cadence.flush(now);
  }

  /** Drops what no longer needs the orchestrator: acknowledged, replaced by newer news, or a worker it closed. */
  private stillNews(session: WakerSession, entries: RunpaneWorkspaceEntry[]): RunpaneWorkspaceEntry[] {
    if (entries.length === 0) return entries;
    const { host, inbox, journal } = this.options;
    const member = journal.matcher({ sessionId: session.id, kinds: WAKE_KINDS });
    const open = new Set(inbox.list(session.id).map(item => inboxKey(item.kind, item.panelId, item.at)));
    const newest = new Map<string, RunpaneWorkspaceEntry>();
    for (const entry of entries) {
      if (!member(entry)) continue;
      const kind = inboxKind(entry.kind);
      if (kind ? !open.has(inboxKey(kind, entry.panelId, entry.at)) : entry.panelId !== undefined && !host.needsLook(entry)) continue;
      // One line per worker tab, and one per kind of news on a PR: the latest. A missing report says more than the exit behind it.
      const key = entry.panelId ?? `${entry.paneId}:${entry.kind}:${entry.pr?.number ?? ''}`;
      const earlier = newest.get(key);
      if (entry.kind === 'panel.exited' && earlier) continue;
      newest.set(key, entry);
    }
    return [...newest.values()].sort((left, right) => left.gen - right.gen);
  }

  private markTold(sessionId: string, entries: readonly RunpaneWorkspaceEntry[]): void {
    const told = new Set(entries.flatMap(entry => {
      const kind = inboxKind(entry.kind);
      return kind ? [inboxKey(kind, entry.panelId, entry.at)] : [];
    }));
    if (told.size === 0) return;
    const { inbox } = this.options;
    inbox.markTold(inbox.list(sessionId).filter(item => told.has(inboxKey(item.kind, item.panelId, item.at))).map(item => item.id), new Date(this.now()).toISOString());
  }

  /** Moves the saved place up to the first update not typed yet. */
  private savePlace(sessionId: string, state: SessionState): void {
    const place = this.options.cursors.forSession(sessionId);
    if (!state.reading || place?.readBy !== 'pane') return;
    const waiting = [state.reading.cadence.lowestUnflushedGen(), state.due[0]?.gen].flatMap(gen => gen ?? []);
    const gen = Math.min(state.reading.gen, ...waiting.map(first => first - 1));
    if (gen > place.gen) this.options.cursors.saveSoon(() => this.options.cursors.advance(place.name, gen, this.options.journal.epoch));
  }

  private skipOldNews(name: string, firstGen: number | undefined): void {
    const { cursors, journal } = this.options;
    const place = cursors.commitPending(name);
    if (!place) return;
    if (place.epoch !== journal.epoch) {
      cursors.create(name, firstGen === undefined ? journal.generation : firstGen - 1, journal.epoch);
      return;
    }
    const cutoff = this.now() - ADOPT_MS;
    const old = journal.readAfter(place.gen, { kinds: WAKE_KINDS }, Number.MAX_SAFE_INTEGER).entries.filter(entry => Date.parse(entry.at) < cutoff).at(-1);
    if (old) cursors.advance(name, old.gen, journal.epoch);
  }

  /** Journals each worker that was mid-task when Pane stopped and never came back, once per piece of work. */
  private async journalStranded(): Promise<void> {
    const { host, journal } = this.options;
    if (!host.enabled()) return;
    const known = journal.readAfter(0, { kinds: ['panel.stopped'] }, Number.MAX_SAFE_INTEGER).entries;
    for (const { since, entry } of await host.strandedWorkers()) {
      if (this.disposed || known.some(seen => seen.panelId === entry.panelId && seen.at >= since)) continue;
      journal.appendPaneEntry(entry.paneId, { kind: 'panel.stopped', panelId: entry.panelId, panelTitle: entry.panelTitle, agentType: entry.agentType, source: 'agent' });
    }
  }

  private after(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.disposed) run();
    }, ms);
    this.timers.add(timer);
  }
}

/** The inbox item an entry becomes; undefined for news the inbox does not keep. */
function inboxKind(kind: RunpaneWorkspaceEntryKind): RunpaneInboxItemKind | undefined {
  if (kind === 'agent.report') return 'report';
  if (kind === 'agent.report.missing') return 'report.missing';
  return kind === 'agent.blocked' ? 'blocked' : undefined;
}

function inboxKey(kind: RunpaneInboxItemKind, panelId: string | undefined, at: string): string {
  return `${kind}\0${panelId ?? ''}\0${at}`;
}

function delayUntil(deadline: number | undefined, now: number): number | undefined {
  return deadline === undefined ? undefined : Math.max(0, deadline - now);
}
