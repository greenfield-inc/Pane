import { derivedWatchCursorName } from '../../../../packages/runpane/src/watchCursor';
import type { RunpaneInboxItemKind, RunpaneWorkspaceEntry, RunpaneWorkspaceEntryKind } from '../../../../shared/types/runpaneOrchestration';
import type { MessageTypeResult } from '../agentMessages/agentMessageService';
import type { SessionInbox } from '../sessionInbox';
import type { SessionPlaceOwner, WorkspaceCursorStore } from '../workspaceCursorStore';
import type { WorkspaceAgentStatus, WorkspaceJournal } from '../workspaceJournal';
import { WatchCadence } from '../workspaceWatchCadence';
import type { WorkspaceWatchLeases } from '../workspaceWatchLeases';
import { stopWatchingMessage, updatesMessage, WAKE_KINDS, watchAgainMessage } from './wakeMessage';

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

/** A message for one orchestrator tab, and what it tells about. */
interface Message {
  panelId: string;
  text: string;
  told: readonly RunpaneWorkspaceEntry[];
  /** The side of the switch it was written for: it is not sent on the other. */
  on: boolean;
}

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
  /** Whether Pane can type into this orchestrator tab at all (paneTypesInto). */
  canType(panelId: string, sessionId: string): boolean;
  /** Sessions that are not archived. */
  sessions(): WakerSession[];
  orchestratorPanel(sessionId: string): string | null;
  isPanelDown(panelId: string): Promise<boolean>;
  resumePanel(panelId: string): Promise<boolean>;
  /** `empty`: at its prompt, with no turn running and no unsent text. `holds`: the same, but with `left`, Pane's own unsent text. */
  promptShows(panelId: string, left?: string): 'empty' | 'holds' | 'other';
  /** Sends only while `wanted()`, asked up to the last Enter. `typing`: the person began to type there, so nothing was typed. */
  typeIntoTab(panelId: string, text: string, wanted: () => boolean): Promise<WakerTypeResult>;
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
  inbox: Pick<SessionInbox, 'untold' | 'markTold'>;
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
  /** Updates to type, those a running watch is about to deliver included. */
  due: RunpaneWorkspaceEntry[];
  /** A message Pane typed but could not send: a prompt opened first, say. It is sent from the composer, not typed again. */
  left?: Message;
  /** The last message sent. A menu can open over a composer that never took the Enter, so the next prompt shows whether it went. */
  sent?: Message;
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
 * its PR needs a look. It reads the journal `runpane watch` reads, from a saved place of its own, and
 * types one message only at the orchestrator's prompt. What a running watch of the orchestrator hears
 * is left to that watch, and what a watch received is never typed. Only a watch that hears all Pane
 * reads may carry the place on (`readsWholePlace`): that is how the switch hands it back.
 *
 * Nothing polls. Journal entries, an orchestrator going idle and a watch starting or ending start a look; a timer
 * runs only while an update waits for something. With the switch off it hands the saved place back and
 * tells each orchestrator it had taken over from, once; where it was never on, it does nothing.
 */
export class SessionWaker {
  private readonly states = new Map<string, SessionState>();
  private readonly fresh = new Map<string, number>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly subscriptions: Array<() => void> = [];
  private readonly now: () => number;
  private coalescing = false;
  private lookAtAll = false;
  private active = false;
  private started = false;
  private disposed = false;
  private wasOn = false;

  constructor(private readonly options: SessionWakerOptions) {
    this.now = options.now ?? Date.now;
  }

  start(): void {
    this.wasOn = this.options.host.enabled();
    if (!this.wasOn && !this.options.cursors.hasOpenPlaces()) return;
    this.activate();
    if (this.wasOn) this.ensurePlaces(() => this.options.journal.generation);
    this.after(STARTUP_MS, () => { this.started = true; this.lookAtAll = true; this.look(); });
    this.after(STRANDED_MS, () => { void this.journalStranded().catch(error => this.options.host.log('[AutoContinue] Could not look for stopped workers', error instanceof Error ? error : undefined)); });
  }

  /** Listens from the first time the switch is on. */
  private activate(): void {
    if (this.active) return;
    this.active = true;
    const { journal, leases } = this.options;
    this.subscriptions.push(
      journal.subscribe(entry => this.onEntry(entry)),
      journal.onAgentStatus(status => this.onStatus(status)),
    );
    leases.onAcquired = name => this.onWatchStarted(name);
    leases.onReleased = name => this.onWatchEnded(name);
    this.subscriptions.push(() => { leases.onAcquired = undefined; leases.onReleased = undefined; });
  }

  /** The switch may have changed. */
  sync(): void {
    const on = this.options.host.enabled();
    if (on === this.wasOn) return;
    this.wasOn = on;
    if (!this.active) { this.activate(); this.started = true; }
    // Every Session with workers gets a place, so going on tells its orchestrator to stop watching and
    // going off tells it to start, also when nothing has happened in it yet. Going on starts where its
    // own watch stopped.
    this.ensurePlaces(sessionId => Math.min(this.options.journal.generation, ...this.options.leases.orchestratorWatches(sessionId)
      .filter(watch => watch.hearsAllWorkers).flatMap(watch => this.received(watch.name) ?? [])), { readBy: on ? undefined : 'pane' });
    this.lookAtAll = true;
    if (this.started) this.look();
  }

  dispose(): void {
    this.disposed = true;
    if (this.options.host.enabled()) this.ensurePlaces(sessionId => this.firstFresh(sessionId));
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
    else if (!this.fresh.has(entry.paneId)) {
      this.fresh.set(entry.paneId, entry.gen);
      // The first look is still seconds away: a restart before it must find this entry.
      if (!this.started) this.ensurePlaces(sessionId => this.firstFresh(sessionId));
    }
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
    const sessionId = this.watchedSession(name);
    if (!sessionId || !this.started || !this.options.host.enabled() || this.options.cursors.forSession(sessionId)?.tell !== 'stop') return;
    this.after(COALESCE_MS, () => { void this.run(sessionId); });
  }

  private onWatchEnded(name: string): void {
    const sessionId = this.watchedSession(name);
    if (!sessionId) return;
    const state = this.states.get(sessionId);
    // The watch moved the saved place: read on from there, so nothing it delivered is typed again.
    if (state && this.options.cursors.forSession(sessionId)?.name === name) { state.reading = undefined; state.due = []; }
    if (!this.started || !this.options.host.enabled()) return;
    this.after(WATCH_GRACE_MS + COALESCE_MS, () => { void this.run(sessionId); });
  }

  private watchedSession(name: string): string | undefined {
    return this.options.leases.sessionOf(name) ?? this.options.cursors.get(name)?.session;
  }

  /** How far the watch with this cursor has received the journal; what it was handed counts before its next read confirms it. */
  private received(name: string): number | undefined {
    const cursor = this.options.cursors.get(name);
    return cursor?.epoch === this.options.journal.epoch ? cursor.pendingGen ?? cursor.gen : undefined;
  }

  /** Saves where reading starts for each Session with workers that has no place yet; `from` may know no start. */
  private ensurePlaces(from: (sessionId: string) => number | undefined, owner: SessionPlaceOwner = { readBy: 'pane' }): void {
    for (const session of this.options.host.sessions()) {
      if (session.paneIds.length === 0 || this.options.cursors.forSession(session.id)) continue;
      const gen = from(session.id);
      if (gen !== undefined) this.createPlace(session.id, gen, owner);
    }
  }

  private firstFresh(sessionId: string): number | undefined {
    const session = this.options.host.sessions().find(candidate => candidate.id === sessionId);
    const gens = session?.paneIds.flatMap(paneId => this.fresh.get(paneId) ?? []) ?? [];
    return gens.length > 0 ? Math.min(...gens) - 1 : undefined;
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
    if (state.sent && !session.paused && await this.resend(sessionId, state, state.sent)) return COALESCE_MS;
    if (this.disposed) return undefined;
    if (!this.servesTab(sessionId, state, panelId)) return this.handBack(session, state, panelId);

    const watches = () => leases.orchestratorWatches(sessionId).filter(watch => leases.isAttached(watch.name, WATCH_GRACE_MS));
    const watching = () => watches().some(watch => watch.hearsAllWorkers);
    let place = cursors.forSession(sessionId);
    if (!place) {
      if (state.firstGen === undefined) return undefined;
      this.createPlace(sessionId, state.firstGen - 1, { readBy: 'pane', tell: watching() ? 'stop' : undefined });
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
    if (place.tell === 'stop' && watching()) return this.tell(session, state, panelId, place.name, stopWatchingMessage());

    state.due = this.stillNews(session, [...state.due, ...this.read(sessionId, state, place.name)]);
    const mine = () => {
      const heard = watches().map(watch => this.options.journal.matcher(watch.filter));
      return state.due.filter(entry => !heard.some(hears => hears(entry)));
    };
    const cadence = state.reading?.cadence;
    const told = mine();
    if (told.length === 0) {
      // The end of a watch that still has some of it starts the next look.
      state.waitsFor = state.sent?.panelId;
      this.savePlace(sessionId, state);
      return delayUntil(cadence?.nextDeadline(this.now()), this.now());
    }

    state.waitsFor = panelId;
    if (session.paused) return undefined;
    const wait = await this.waitForPrompt(session, state, panelId, true);
    if (wait !== 'ready') return wait;
    const { name, tell } = place;
    // Asked up to the last Enter: still this tab, this switch, this place, and no watch that took over.
    const wanted = () => this.serves(sessionId, panelId, true) && !leases.isAttached(name, WATCH_GRACE_MS);
    state.due = this.stillNews(session, state.due);
    const current = mine();
    if (current.length === 0 || current.length !== told.length || !wanted() || !this.servesTab(sessionId, state, panelId) || cursors.forSession(sessionId)?.name !== name) return COALESCE_MS;

    const message = state.left ?? { panelId, text: updatesMessage(sessionId, current, tell === 'stop'), told: current, on: true };
    const result = await this.type(state, message, wanted);
    if (this.disposed) return undefined;
    if (result !== 'delivered') return this.notTyped(session, state, panelId, result);
    const toldGens = new Set(message.told.map(entry => entry.gen));
    state.due = state.due.filter(entry => !toldGens.has(entry.gen));
    state.waitsFor = panelId;
    if (tell) this.setOwner(name, sessionId, { readBy: 'pane' });
    this.savePlace(sessionId, state);
    this.markTold(sessionId, message.told);
    return state.due.length > 0 ? COALESCE_MS : delayUntil(cadence?.nextDeadline(this.now()), this.now());
  }

  /** Whether the Session still runs, unpaused, in this tab, with the switch on this side. */
  private serves(sessionId: string, panelId: string, on: boolean): boolean {
    const { host } = this.options;
    if (this.disposed || host.enabled() !== on || host.orchestratorPanel(sessionId) !== panelId) return false;
    return host.sessions().some(candidate => candidate.id === sessionId && !candidate.paused);
  }

  /** Types a message; one that stays unsent in the composer is sent from there at the next try. */
  private async type(state: SessionState, message: Message, wanted: () => boolean): Promise<WakerTypeResult> {
    const result = await this.options.host.typeIntoTab(message.panelId, message.text, wanted);
    if (this.disposed) return result;
    if (result === 'busy') state.left = message;
    if (result === 'delivered') {
      state.left = undefined;
      state.sent = message;
      state.typingFailures = 0;
    }
    return result;
  }

  /** At the first prompt after a send: true when the message was still in the composer and Pane pressed Enter again. */
  private async resend(sessionId: string, state: SessionState, sent: Message): Promise<boolean> {
    const { host } = this.options;
    const shows = host.promptShows(sent.panelId, sent.text);
    if (shows === 'other' && host.orchestratorPanel(sessionId) === sent.panelId) return false;
    const wanted = () => this.serves(sessionId, sent.panelId, sent.on);
    if (shows === 'holds' && wanted()) return await host.typeIntoTab(sent.panelId, sent.text, wanted) === 'delivered';
    state.sent = undefined;
    return false;
  }

  /** A name of its own, so no watch the orchestrator starts under its usual name moves it. */
  private createPlace(sessionId: string, gen: number, owner: SessionPlaceOwner): void {
    const name = derivedWatchCursorName('auto-continue', `auto-continue-${/^__orchestration_session_(.+)__$/u.exec(sessionId)?.[1] ?? sessionId}`);
    this.options.cursors.saveSoon(() => {
      this.options.cursors.create(name, gen, this.options.journal.epoch);
      this.options.cursors.setOwner(name, sessionId, owner);
    });
  }

  private setOwner(name: string, sessionId: string, owner: SessionPlaceOwner): void {
    this.options.cursors.saveSoon(() => this.options.cursors.setOwner(name, sessionId, owner));
  }

  private servesTab(sessionId: string, state: SessionState, panelId: string): boolean {
    const { host } = this.options;
    return host.enabled() && host.canType(panelId, sessionId) && state.untypable !== panelId;
  }

  /** The switch is off, or Pane can't type into this tab: the orchestrator's own watch carries on from here. */
  private async handBack(session: WakerSession, state: SessionState, panelId: string): Promise<number | undefined> {
    const { cursors, host, leases } = this.options;
    const place = cursors.forSession(session.id);
    if (place?.readBy === 'pane') {
      this.savePlace(session.id, state);
      // An orchestrator never told to stop still has its watch; one with no workers has nothing to watch.
      const tell = place.tell === 'stop' || session.paneIds.length === 0 || !host.canType(panelId, session.id) || state.untypable === panelId ? undefined : 'watch';
      this.setOwner(place.name, session.id, { tell });
    }
    state.reading = undefined;
    state.due = [];
    state.firstGen = undefined;
    const owed = cursors.forSession(session.id);
    if (owed?.tell !== 'watch') {
      state.waitsFor = state.sent?.panelId;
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
    const on = host.enabled();
    const message = state.left ?? { panelId, text, told: [], on };
    const result = await this.type(state, message, () => this.serves(session.id, panelId, on));
    if (this.disposed) return undefined;
    if (result !== 'delivered') return this.notTyped(session, state, panelId, result);
    this.markTold(session.id, message.told);
    if (message.text === text) this.setOwner(cursor, session.id, { readBy: owed.readBy });
    return COALESCE_MS;
  }

  /** 'ready' when the tab is at its prompt; otherwise when to look again (undefined: its next idle status will). */
  private async waitForPrompt(session: WakerSession, state: SessionState, panelId: string, mayRestart: boolean): Promise<'ready' | number | undefined> {
    const { host } = this.options;
    if (state.gaveUp && state.gaveUp.panelId !== panelId) this.resetTries(state);
    if (await host.isPanelDown(panelId)) {
      if (!mayRestart || state.gaveUp) return undefined;
      if (!this.serves(session.id, panelId, true)) return COALESCE_MS;
      if (state.restarts >= MAX_TRIES) return this.giveUp(session, state, panelId, 'restart');
      // Counted until the tab reaches its prompt, so one that starts and dies again isn't restarted forever.
      state.restarts += 1;
      await host.resumePanel(panelId).catch(error => {
        host.log(`[AutoContinue] The orchestrator of "${session.name}" did not restart`, error instanceof Error ? error : undefined);
      });
      return this.backOff(state);
    }
    const left = state.left?.panelId === panelId ? state.left : undefined;
    const shows = host.promptShows(panelId, left?.text);
    if (shows === 'other' || (shows === 'holds' && left?.on !== host.enabled())) return this.backOff(state);
    // The person cleared or sent what Pane had left there.
    state.left = shows === 'holds' ? left : undefined;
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

  /** Drops what no longer needs the orchestrator: told or acknowledged, received by its watch, replaced by newer news, or a worker it closed. */
  private stillNews(session: WakerSession, entries: RunpaneWorkspaceEntry[]): RunpaneWorkspaceEntry[] {
    if (entries.length === 0) return entries;
    const { host, inbox, journal, leases } = this.options;
    const received = leases.orchestratorWatches(session.id).flatMap(watch => {
      const gen = this.received(watch.name);
      return gen === undefined ? [] : [{ gen, hears: journal.matcher(watch.filter) }];
    });
    const member = journal.matcher({ sessionId: session.id, kinds: WAKE_KINDS });
    const open = new Set(entries.some(entry => inboxKind(entry.kind)) ? inbox.untold(session.id).map(item => inboxKey(item.kind, item.panelId, item.at)) : []);
    const newest = new Map<string, RunpaneWorkspaceEntry>();
    for (const entry of entries) {
      if (!member(entry) || received.some(watch => entry.gen <= watch.gen && watch.hears(entry))) continue;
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
    inbox.markTold(inbox.untold(sessionId).filter(item => told.has(inboxKey(item.kind, item.panelId, item.at))).map(item => item.id), new Date(this.now()).toISOString());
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
