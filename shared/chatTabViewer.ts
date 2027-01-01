import { STREAM_FRAME_MS } from './constants/streamCadence';
import { replayedId, steeredMessageId } from './chatTabPresentation';
import { switchMark } from './switchMarks';
import type { AgentChatMessage } from './types/agentChat';
import { applyChatTabEvent, type ChatTabClient, type ChatTabEvent, type ChatTabSend, type ChatTabTranscript, type ChatTabView } from './types/chatTab';

export interface ChatTabViewerState {
  view?: ChatTabView;
  transcript?: ChatTabTranscript;
  error?: string;
  draft: string;
  /** Local to this viewer, even when the tab is unmounted and reopened. */
  suggestionDismissed?: boolean;
  /** A send whose receipt has not come back; kept so it can be checked or retried with the same ID. */
  pendingDelivery?: ChatTabSend;
  /**
   * The pending send's first request is out and its answer is not overdue. The composer
   * calls delivery unconfirmed only for a pending send with this off.
   */
  confirmingDelivery: boolean;
  loadingEarlier: boolean;
  /**
   * The window stops short of the newest message (it was trimmed while paging back).
   * Live events past its end only advance the revision; page forward with
   * loadNewer() or return with jumpToLatest().
   */
  hasNewer: boolean;
  loadingNewer: boolean;
}

/** Messages a viewer keeps mounted, in either direction. Others are paged in from the host when scrolled to. */
const WINDOW = 600;
const PAGE = 100;
const PENDING_LIMIT = 2000;
/** The most messages the host returns from one history read. */
const HISTORY_PAGE = 500;
/** How long a send waits for its answer before the composer calls delivery unconfirmed. A normal answer takes well under a second. */
export const DELIVERY_GRACE_MS = 10_000;
/** Closed chats that keep their newest messages, so reopening one paints them at once. */
let keptClosed = 5;
/** Lets a surface keep more than the five (the phone, where the network is what a reopen would wait for). */
export function keepClosedChats(count: number): void { keptClosed = count; }
const KEPT_MESSAGES = 200;
/** Messages a chat passed over by the cursor draws first (see firstPaintWindow). */
const FIRST_PAINT_MESSAGES = 30;
/** How long a window prime() painted counts as just read (T-87): the Session's call and this mount are one switch. */
const PRIMED_FRESH_MS = 1000;
/** How long after a primed window paints its catch-up read runs. */
const PRIMED_READ_DELAY_MS = 150;
/** How long the newest messages wait for the earlier ones after the agent starts again. Later than that, those shown stay. */
const EARLIER_WAIT_MS = 2000;
/** Viewers with no screen open that still hold messages, the most recently closed last. */
const closedWithMessages: ChatTabViewer[] = [];

/**
 * A disposable subscription to one chat tab's host state. Detaching has no
 * effect on the agent; the draft and an unconfirmed send survive tab switches
 * and, through rebind(), a replaced connection to the same host. The five chats
 * closed most recently also keep their newest 200 messages, which a reopen paints
 * while it reads the window again.
 */
export class ChatTabViewer {
  private state: ChatTabViewerState = { draft: '', confirmingDelivery: false, loadingEarlier: false, hasNewer: false, loadingNewer: false };
  private readonly listeners = new Set<() => void>();
  private detach?: () => void;
  private loading?: Promise<void>;
  /** A gap was found (or events were dropped) while a snapshot loaded: fetch again once it settles. */
  private resyncNeeded = false;
  private pending: ChatTabEvent[] = [];
  /** Bumped by rebind(); replies from an older transport are dropped. */
  private transport = 0;
  /** Bumped by each accepted live onState view so refresh() never overwrites a newer live state. */
  private liveViewSeq = 0;
  private frame?: ReturnType<typeof setTimeout>;
  private notifiedAt = 0;
  /** Bumped by each send that hides the warning; an older one that ends late changes nothing. */
  private deliveryAttempt = 0;
  private deliveryGrace?: ReturnType<typeof setTimeout>;
  /** Off while the sidebar cursor only shows the chat's Session (T-87): reads then never start its agent. */
  private startOnRead = true;
  /** When the window prime() last painted was read (performance.now()); a fresh one moves the attach's read after the paint. */
  private primedAt = 0;
  private keepOnClose = true;
  /** Whether the reader is further up than its newest messages: closed, the chat then keeps those it shows too. */
  readingUp = false;
  /** Told when the draft or its pending send changed, for a surface that saves drafts (the desktop). */
  onDraftChange?: () => void;
  /**
   * An unconfirmed send turned out to have arrived: its message or queue entry shows. It is settled
   * here, warning included, once a surface sets this; the surface takes the text back out of its box.
   */
  onDelivered?: (request: ChatTabSend) => void;

  constructor(private chatClient: ChatTabClient, readonly panelId: string) {}

  snapshot = (): ChatTabViewerState => this.state;

  private publish(patch: Partial<ChatTabViewerState>): void {
    const { view } = this.state;
    // Dismissal lasts for the current idle turn; a new turn, a new generation, or leaving idle clears it.
    if (patch.view && this.state.suggestionDismissed && (
      patch.view.generation !== view?.generation
      || patch.view.messageCount !== view.messageCount
      || patch.view.status !== 'idle'
    )) {
      patch.suggestionDismissed = false;
    }
    this.state = { ...this.state, ...patch };
    this.notify();
  }

  /**
   * A live event updates the state at once but redraws at most once a stream frame: the
   * first event of a burst redraws immediately, the rest together at the frame's end.
   */
  private publishLive(patch: Partial<ChatTabViewerState>): void {
    this.state = { ...this.state, ...patch };
    if (this.frame) return;
    const wait = this.notifiedAt + STREAM_FRAME_MS - performance.now();
    if (wait <= 0) this.notify();
    else this.frame = setTimeout(() => this.notify(), wait);
  }

  private notify(): void {
    clearTimeout(this.frame);
    this.frame = undefined;
    this.notifiedAt = performance.now();
    this.settleArrived();
    this.listeners.forEach(listener => listener());
  }

  /** While the send's own answer is still expected, that answer settles it. Matched by ID: two messages can have one text. */
  private settleArrived(): void {
    const { pendingDelivery: request, confirmingDelivery } = this.state;
    if (!request || confirmingDelivery || !this.onDelivered || !sendShows(this.state, request.operationId)) return;
    this.state = { ...this.state, pendingDelivery: undefined, error: undefined };
    this.onDelivered(request);
  }

  /**
   * Whether this viewer's reads start a stopped agent (as opening a chat always has). Off
   * while the chat's Session is only shown by the sidebar cursor (T-87); turning it back on
   * reads nothing by itself: the Session's own `open` starts the agent.
   */
  setStartOnRead(start: boolean): void { this.startOnRead = start; }

  /**
   * Paints a window read elsewhere (the Session's one `open` or `peek` call, T-87) when the
   * viewer holds none, so the chat shows before its own read returns. That read still runs
   * and replaces it, with any events that arrived meanwhile.
   */
  prime(view: ChatTabView, readAt: number): void {
    if (view.panelId !== this.panelId) return;
    // About to be shown: the chat it replaces closes before this one subscribes, and must not push
    // this one's kept messages out of the five (T-116 PR 6). Until it subscribes it waits among the
    // few primed ones, so a render thrown away (a deferred one, at key-repeat speed) keeps nothing for long.
    if (this.listeners.size === 0) { removeClosed(this); keepPrimed(this); }
    if (this.state.transcript || !view.transcript) return;
    this.state = { ...this.state, view: this.state.view ?? stripTranscript(view, false), transcript: view.transcript, hasNewer: false };
    // Read this instant by the Session's call: the attach that follows reads again only after it paints.
    // A starting tab reads at once.
    if (view.status !== 'starting') this.primedAt = readAt;
  }

  /** Whether this chat keeps its newest messages once closed (counted among the five). Another machine's shown chat doesn't. */
  setKeepOnClose(keep: boolean): void { this.keepOnClose = keep; }

  /** What a closed chat keeps of its conversation. */
  private kept(transcript: ChatTabTranscript): ChatTabTranscript { return this.readingUp ? transcript : newest(transcript); }

  setDraft(draft: string): void { this.publish({ draft }); this.onDraftChange?.(); }
  dismissPromptSuggestion(): void { this.publish({ suggestionDismissed: true }); }
  setPendingDelivery(pendingDelivery?: ChatTabSend): void { this.publish({ pendingDelivery }); this.onDraftChange?.(); }
  setError(error?: string): void { this.publish({ error }); }

  /**
   * Runs one send or delivery check for `request` and keeps it as the pending send; `attempt`
   * clears the pending send itself once a receipt settles it. A new send is not called
   * unconfirmed while its answer is on the way: only once `attempt` ends with the send still
   * pending, or DELIVERY_GRACE_MS passes without an answer. A send already called unconfirmed
   * stays so while it is checked or retried.
   */
  async confirmDelivery<T>(request: ChatTabSend, attempt: () => Promise<T>): Promise<T> {
    const pending = this.state.pendingDelivery;
    if (pending?.operationId === request.operationId && !this.state.confirmingDelivery) return attempt();
    const id = ++this.deliveryAttempt;
    const overdue = () => {
      if (id !== this.deliveryAttempt) return;
      clearTimeout(this.deliveryGrace);
      this.deliveryGrace = undefined;
      if (this.state.confirmingDelivery) this.publish({ confirmingDelivery: false });
    };
    clearTimeout(this.deliveryGrace);
    this.deliveryGrace = setTimeout(overdue, DELIVERY_GRACE_MS);
    this.publish({ pendingDelivery: request, confirmingDelivery: true });
    try { return await attempt(); }
    finally { overdue(); }
  }

  /**
   * Moves this viewer to a new connection to the same host (host switched back,
   * URL or token replaced). Keeps the draft and the unconfirmed send; a live
   * subscription moves to the new client and reads the window again.
   */
  rebind(client: ChatTabClient): void {
    if (client === this.chatClient) return;
    this.chatClient = client;
    this.transport++;
    this.loading = undefined;
    this.resyncNeeded = false;
    this.pending = [];
    const view = withoutSuggestion(this.state.view);
    if (this.state.loadingEarlier || this.state.loadingNewer || view !== this.state.view) {
      this.publish({ view, loadingEarlier: false, loadingNewer: false });
    }
    if (this.detach) {
      this.detach();
      this.attach();
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (!this.detach) {
      removeClosed(this);
      removePrimed(this);
      this.attach();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        clearTimeout(this.frame);
        this.frame = undefined;
        this.detach?.();
        this.detach = undefined;
        // Keep the draft, an unconfirmed send and, for a reopen, the newest messages; a window
        // scrolled back from the newest would paint the wrong end, so it goes. Withhold any
        // cached prompt suggestion until the next subscription hears from the host again.
        const transcript = this.keepOnClose ? this.state.transcript : undefined;
        this.state = {
          ...this.state,
          view: withoutSuggestion(this.state.view),
          transcript: transcript && !this.state.hasNewer ? this.kept(transcript) : undefined,
          hasNewer: false,
        };
        this.pending = [];
        if (this.state.transcript) keepClosed(this);
      }
    };
  };

  private attach(): void {
    this.loading = undefined;
    this.resyncNeeded = false;
    this.pending = [];
    const client = this.chatClient;
    const events = client.onEvent(event => {
      if (event.panelId !== this.panelId) return;
      const transcript = this.state.transcript;
      if (this.loading || !transcript) {
        if (this.pending.length < PENDING_LIMIT) this.pending.push(event);
        else this.resyncNeeded = true;
        return;
      }
      if (this.state.hasNewer && event.generation === transcript.generation && event.index >= transcript.start + transcript.messages.length) {
        // Past the end of a window scrolled back from the newest: keep the window, track the revision.
        if (event.revision > transcript.revision + 1) { void this.resync(); return; }
        if (event.revision === transcript.revision + 1) this.publishLive({ transcript: { ...transcript, revision: event.revision } });
        return;
      }
      const applied = applyChatTabEvent(transcript, event);
      if (applied.resync) { void this.resync(); return; }
      this.publishLive({ transcript: this.state.hasNewer ? applied.transcript : this.bounded(applied.transcript) });
    });
    const states = client.onState(view => {
      if (view.panelId !== this.panelId) return;
      if (view.generation < (this.state.view?.generation ?? 0)) return;
      const newGeneration = view.generation !== this.state.transcript?.generation;
      // History replays while a tab starts; the window is only complete once it has.
      const finishedStarting = this.state.view?.status === 'starting' && view.status !== 'starting';
      if (finishedStarting) switchMark('chat:ready', { panelId: this.panelId });
      this.liveViewSeq += 1;
      this.publish({ view: stripTranscript(view) });
      if ((newGeneration || finishedStarting) && view.status !== 'starting') {
        if (this.loading) {
          if (finishedStarting || this.state.transcript !== undefined) this.resyncNeeded = true;
        } else {
          void this.resync();
        }
      }
    });
    // On opening and on a reconnect. A read still running was asked for before the close or the drop:
    // it can lack what was said since, or never answer. Drop it and start over.
    const readAfresh = () => {
      this.loading = undefined;
      this.resyncNeeded = false;
      void this.refresh();
    };
    const reconnect = client.onReconnect?.(readAfresh);
    this.detach = () => { events(); states(); reconnect?.(); };
    const primed = this.primedAt !== 0 && performance.now() - this.primedAt < PRIMED_FRESH_MS;
    this.primedAt = 0;
    if (!primed) { readAfresh(); return; }
    // The window was read just now: it paints first, and the read that catches anything said
    // since (an event sent before this subscription) runs after that paint, not before it.
    const later = setTimeout(() => { if (this.detach && this.chatClient === client) readAfresh(); }, PRIMED_READ_DELAY_MS);
    const detach = this.detach;
    this.detach = () => { clearTimeout(later); detach(); };
  }

  /** The live events showed a gap or a new conversation run: the client may fetch fresher data first (`ChatTabClient.resync`). */
  private resync(): Promise<void> {
    if (this.loading) return this.loading;
    return this.refresh(this.chatClient.resync?.(this.panelId));
  }

  /**
   * The agent started again (a pause, a restart of the chat or the computer), so this is a new run of the
   * conversation: the earlier messages the person had loaded are read again from it. What the host can't
   * hand over (it has only the newest window of a stopped chat) stays as shown, where the two line up.
   * Without one of the agent's own messages in both, it counts as another conversation, and only its
   * newest window shows.
   */
  private async withEarlier(view: ChatTabView, liveAtRead: number): Promise<ChatTabView> {
    const shown = this.state.transcript;
    const fresh = view.transcript;
    if (!shown || !fresh || fresh.generation === shown.generation || this.state.hasNewer || !this.detach) return view;
    const earlier = fresh.start - shown.start;
    const known = new Set(shown.messages.map(message => message.id).filter(replayedId));
    if (earlier <= 0 || !fresh.messages.some(message => known.has(message.id))) return view;
    // Until the agent is back there is only a saved copy of the newest window: what is shown stays, unless that has more.
    if (view.status === 'starting') return fresh.start + fresh.messages.length > shown.start + shown.messages.length ? view : { ...view, transcript: shown };
    let waited: ReturnType<typeof setTimeout> | undefined;
    const older = await Promise.race([
      this.chatClient.history(this.panelId, fresh.start, earlier).catch(() => []),
      new Promise<AgentChatMessage[]>(resolve => { waited = setTimeout(() => resolve([]), EARLIER_WAIT_MS); }),
    ]);
    clearTimeout(waited);
    // Started yet again meanwhile: these can be another run's. With nothing heard since, a lower number is the host's own (Pane restarted).
    if ((this.state.view?.generation ?? 0) > view.generation && this.liveViewSeq !== liveAtRead) return view;
    const read = { ...fresh, start: fresh.start - older.length, messages: [...older, ...fresh.messages] };
    const missing = read.start - shown.start;
    const linesUp = read.messages.every((message, index) => sameRow(shown.messages.at(missing + index), message))
      // Past the shown rows nothing is compared, so one of the agent's own must also stand at its own place.
      && read.messages.some((message, index) => replayedId(message.id) && shown.messages.at(missing + index)?.id === message.id);
    if (missing <= 0 || !linesUp) return { ...view, transcript: read };
    // Pane numbers its own rows again in each run: a running chat could give a new row an id one of these has.
    const kept = shown.messages.slice(0, missing).map(message => view.generation === 0 || replayedId(message.id) ? message : { ...message, id: `${message.id}:run-${shown.generation}` });
    return { ...view, transcript: this.bounded({ ...read, start: shown.start, messages: [...kept, ...read.messages] }) };
  }

  /** A fresh snapshot of the newest window, then any events that arrived while it loaded. */
  refresh(fetching?: Promise<void> | void): Promise<void> {
    if (this.loading) return this.loading;
    let liveAtRead = this.liveViewSeq;
    switchMark('chat:get:start', { panelId: this.panelId });
    // A client fetching fresher data first (`resync`): the read waits for it, and the events heard
    // meanwhile queue and apply onto its answer, so one fetch closes a gap even while the chat streams.
    const get = () => {
      liveAtRead = this.liveViewSeq;
      return this.startOnRead ? this.chatClient.get(this.panelId, PAGE * 2) : this.chatClient.get(this.panelId, PAGE * 2, { start: false });
    };
    const read = (fetching ? fetching.catch(() => undefined).then(get) : get()).then(view => this.withEarlier(view, liveAtRead));
    const loading: Promise<void> = read.then(view => {
      switchMark('chat:get:end', { panelId: this.panelId, status: view.status, start: view.transcript?.start, n: view.transcript?.messages.length });
      // Dropped for a newer read (`rebind`, a reopen, a reconnect).
      if (this.loading !== loading) return;
      const live = this.state.view;
      // A read from an older generation must not overwrite a newer live conversation; fetch the new one instead.
      if (live && view.generation < live.generation && this.liveViewSeq !== liveAtRead) {
        this.pending = [];
        this.resyncNeeded = true;
        return;
      }
      let transcript = view.transcript;
      // A copy older than the window shown (a held copy behind the live events, T-116 PR 6) never
      // replaces it: the conversation would jump backwards. The events that arrived meanwhile apply to
      // the newer window, so they are neither lost nor taken for a gap. A host's own read is never older.
      // A window scrolled back from the newest is never kept as the newest: the older copy is taken,
      // and read again for what it lacks.
      const shown = this.state.transcript;
      // Run 0 is every chat not started since Pane did: two of them can be different conversations.
      if (transcript && shown && shown.generation !== 0 && transcript.generation === shown.generation && transcript.revision < shown.revision) {
        if (this.state.hasNewer) this.resyncNeeded = true;
        else transcript = shown;
      }
      // Older messages the person paged in stay above the fresh window where the two overlap.
      if (transcript && shown && !this.state.hasNewer && transcript.generation === shown.generation) {
        const above = transcript.start - shown.start;
        const first = transcript.messages.at(0);
        if (above > 0 && first && shown.messages.at(above)?.id === first.id) {
          transcript = this.bounded({ ...transcript, start: shown.start, messages: [...shown.messages.slice(0, above), ...transcript.messages] });
        }
      }
      let gap = false;
      for (const event of this.pending) {
        if (!transcript) break;
        const applied = applyChatTabEvent(transcript, event);
        transcript = applied.transcript;
        gap ||= applied.resync;
      }
      this.pending = [];
      if (gap) this.resyncNeeded = true;
      // Preserve a newer live view received on the same generation while get() was in flight,
      // unless the read itself observed more messages than that live update.
      const keepLiveView = !!live && this.liveViewSeq !== liveAtRead
        && view.generation === live.generation && view.messageCount <= live.messageCount;
      if (keepLiveView && view.status === 'starting' && live.status !== 'starting') this.resyncNeeded = true;
      // Closed before this read landed: it keeps what a close keeps, withholds suggestions, and counts toward the five.
      const closed = this.listeners.size === 0;
      if (closed && transcript) transcript = this.keepOnClose ? this.kept(transcript) : undefined;
      const nextView = stripTranscript(keepLiveView ? live : view, !closed);
      this.publish({ view: nextView, transcript, hasNewer: false, error: gap ? this.state.error : this.state.pendingDelivery ? this.state.error : undefined });
      if (closed && transcript) keepClosed(this);
    }).catch(error => {
      if (this.loading !== loading) return;
      this.resyncNeeded = false;
      this.setError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (this.loading !== loading) return;
      this.loading = undefined;
      // Only now does refresh() start a new fetch instead of returning this one.
      if (this.resyncNeeded) {
        this.resyncNeeded = false;
        if (this.detach) void this.resync();
      }
    });
    this.loading = loading;
    return loading;
  }

  /** Back to the newest window and to following live events. */
  jumpToLatest(): Promise<void> { return this.refresh(); }

  /** Pages in older messages above the window, trimming the newest end to keep the window bounded. */
  async loadEarlier(): Promise<void> {
    const transcript = this.state.transcript;
    if (!transcript || transcript.start === 0 || this.state.loadingEarlier) return;
    const transport = this.transport;
    this.publish({ loadingEarlier: true });
    try {
      const older = await this.chatClient.history(this.panelId, transcript.start, PAGE);
      const current = this.state.transcript;
      if (transport !== this.transport || !current || current.generation !== transcript.generation || current.start !== transcript.start) return;
      if (!older.length) return;
      // A damaged row consumes its position even when the host skips it.
      const start = Math.max(0, current.start - PAGE);
      let messages = [...older, ...current.messages];
      let hasNewer = this.state.hasNewer;
      if (messages.length > WINDOW + PAGE) { messages = messages.slice(0, WINDOW); hasNewer = true; }
      this.publish({ transcript: { ...current, start, messages }, hasNewer });
    } catch (error) {
      if (transport === this.transport) this.setError(error instanceof Error ? error.message : String(error));
    } finally { if (transport === this.transport) this.publish({ loadingEarlier: false }); }
  }

  /**
   * Pages in newer messages below a window that stops short of the newest,
   * trimming the oldest end. Reaching the newest message resumes following live events.
   */
  async loadNewer(): Promise<void> {
    const transcript = this.state.transcript;
    if (!transcript || !this.state.hasNewer || this.state.loadingNewer) return;
    const last = transcript.messages.at(-1);
    if (!last) { await this.refresh(); return; }
    const end = transcript.start + transcript.messages.length;
    const transport = this.transport;
    this.publish({ loadingNewer: true });
    try {
      // One message of overlap: history clips at the newest message, so finding the
      // window's last message later than the first slot means this page reached the end.
      const page = await this.chatClient.history(this.panelId, end + PAGE, PAGE + 1);
      const current = this.state.transcript;
      if (transport !== this.transport || !current || !this.state.hasNewer || current.generation !== transcript.generation
        || current.start !== transcript.start || current.messages.length !== transcript.messages.length) return;
      let overlap = page.length - 1;
      while (overlap >= 0 && page[overlap].id !== last.id) overlap--;
      if (overlap < 0) { await this.refresh(); return; }
      const newer = page.slice(overlap + 1);
      const reachedEnd = overlap > 0 || newer.length < PAGE;
      this.publish({ transcript: this.bounded({ ...current, messages: [...current.messages, ...newer] }), hasNewer: !reachedEnd });
    } catch (error) {
      if (transport === this.transport) this.setError(error instanceof Error ? error.message : String(error));
    } finally { if (transport === this.transport) this.publish({ loadingNewer: false }); }
  }

  /**
   * The whole conversation, for copying: the newest window (the mounted one when it
   * reaches the end), then every older message paged in from the host. Rejects rather
   * than returning part of it; the mounted window does not change.
   */
  async allMessages(): Promise<AgentChatMessage[]> {
    const mounted = this.state.transcript;
    const newest = mounted && !this.state.hasNewer ? mounted : (await this.chatClient.get(this.panelId, PAGE * 2)).transcript;
    if (!newest) throw new Error('The conversation has not loaded yet.');
    const pages: AgentChatMessage[][] = [newest.messages];
    let start = newest.start;
    while (start > 0) {
      const count = Math.min(start, HISTORY_PAGE);
      const page = await this.chatClient.history(this.panelId, start, count);
      if (!page.length) throw new Error(`The host returned no messages before message ${start}.`);
      pages.unshift(page);
      start -= count;
    }
    const current = this.state.transcript?.generation ?? this.state.view?.generation;
    if (current !== undefined && current !== newest.generation) throw new Error('The conversation was replaced while copying. Copy it again.');
    return pages.flat();
  }

  /** Keeps the newest WINDOW messages mounted while following the end of the chat. */
  private bounded(transcript: ChatTabTranscript): ChatTabTranscript {
    const extra = transcript.messages.length - WINDOW;
    if (extra <= PAGE) return transcript;
    return { ...transcript, start: transcript.start + extra, messages: transcript.messages.slice(extra) };
  }

  /** Drops the messages kept for a reopen, once it is no longer among the chats closed most recently. */
  forgetMessages(): void {
    if (this.listeners.size > 0) return;
    this.state = { ...this.state, transcript: undefined };
    removeClosed(this);
    removePrimed(this);
  }
}

/** Whether a row shown from an earlier run can be this one. Only the agent's own ids last; a row past the shown ones says nothing. */
function sameRow(shown: AgentChatMessage | undefined, read: AgentChatMessage): boolean {
  return !shown || shown.id === read.id || (shown.role === read.role && (read.role === 'user' || !(replayedId(shown.id) || replayedId(read.id))));
}

/** Whether the conversation or its queue holds the message sent with `operationId`. */
export function sendShows({ view, transcript }: Pick<ChatTabViewerState, 'view' | 'transcript'>, operationId: string): boolean {
  return !!view?.queue.some(item => item.operationId === operationId)
    || !!transcript?.messages.some(message => message.id === `user:${operationId}` || message.id === steeredMessageId(operationId));
}

function withoutSuggestion(view?: ChatTabView): ChatTabView | undefined {
  if (!view || view.promptSuggestion === undefined) return view;
  const next = { ...view };
  delete next.promptSuggestion;
  return next;
}

function stripTranscript(view: ChatTabView, keepSuggestion = true): ChatTabView {
  const next: ChatTabView = { ...view, transcript: undefined };
  if (!keepSuggestion) delete next.promptSuggestion;
  return next;
}

function newest(transcript: ChatTabTranscript): ChatTabTranscript {
  const extra = transcript.messages.length - KEPT_MESSAGES;
  return extra > 0 ? { ...transcript, start: transcript.start + extra, messages: transcript.messages.slice(extra) } : transcript;
}

function removeClosed(viewer: ChatTabViewer): void {
  const at = closedWithMessages.indexOf(viewer);
  if (at >= 0) closedWithMessages.splice(at, 1);
}

/** Viewers primed for a render that hasn't subscribed yet, the most recent last (see prime). */
const primedWaiting: ChatTabViewer[] = [];
const KEPT_PRIMED = 3;

function removePrimed(viewer: ChatTabViewer): void {
  const at = primedWaiting.indexOf(viewer);
  if (at >= 0) primedWaiting.splice(at, 1);
}

function keepPrimed(viewer: ChatTabViewer): void {
  removePrimed(viewer);
  primedWaiting.push(viewer);
  while (primedWaiting.length > KEPT_PRIMED) primedWaiting.shift()?.forgetMessages();
}

function keepClosed(viewer: ChatTabViewer): void {
  removeClosed(viewer);
  closedWithMessages.push(viewer);
  while (closedWithMessages.length > keptClosed) closedWithMessages.shift()?.forgetMessages();
}

const viewers = new WeakMap<ChatTabClient, Map<string, ChatTabViewer>>();
/** A viewer per client object, for a surface whose client lives as long as the app (desktop, PWA). */
export function chatTabViewer(client: ChatTabClient, panelId: string): ChatTabViewer {
  let byPanel = viewers.get(client);
  if (!byPanel) { byPanel = new Map(); viewers.set(client, byPanel); }
  let viewer = byPanel.get(panelId);
  if (!viewer) { viewer = new ChatTabViewer(client, panelId); byPanel.set(panelId, viewer); }
  return viewer;
}

/**
 * Viewers per saved host and panel, for a surface that replaces its connection
 * (the phone: host A→B→A, a new URL or token). The draft and the unconfirmed
 * send's operation ID belong to the host, not to its replaceable client.
 */
export class ChatTabViewerRegistry {
  private readonly hosts = new Map<string, Map<string, ChatTabViewer>>();

  forPanel(hostId: string, panelId: string, client: ChatTabClient): ChatTabViewer {
    let panels = this.hosts.get(hostId);
    if (!panels) { panels = new Map(); this.hosts.set(hostId, panels); }
    let viewer = panels.get(panelId);
    if (!viewer) { viewer = new ChatTabViewer(client, panelId); panels.set(panelId, viewer); }
    else viewer.rebind(client);
    return viewer;
  }

  /** Drops a removed host's viewers, with their drafts and unconfirmed sends. */
  forget(hostId: string): void {
    for (const viewer of this.hosts.get(hostId)?.values() ?? []) viewer.onDraftChange = undefined;
    this.hosts.delete(hostId);
  }
}

/**
 * The newest messages a first paint draws while a chat is only passed over (T-116 PR 6, D-6): 30,
 * the window another machine's mirror holds (D-3). Drawing 200 takes a long chat ~95 ms, which a
 * key repeat would wait behind.
 */
export function firstPaintWindow(chat: ChatTabView, newest: number = FIRST_PAINT_MESSAGES): ChatTabView {
  const transcript = chat.transcript;
  const extra = transcript ? transcript.messages.length - newest : 0;
  if (!transcript || extra <= 0) return chat;
  return { ...chat, transcript: { ...transcript, start: transcript.start + extra, messages: transcript.messages.slice(extra) } };
}
