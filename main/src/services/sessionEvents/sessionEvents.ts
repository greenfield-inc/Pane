import { messageRef, type AgentMessageParty } from '../../../../shared/types/agentMessages';
import type { SessionEvent, SessionEventKind } from '../../../../shared/types/sessionEvents';
import type { AgentMessageStore, StoredMessage } from '../agentMessages/agentMessageStore';
import type { SessionWakerHost } from '../autoContinue/sessionWaker';

/** Events this close together are typed as one message. */
export const GROUP_MS = 3_000;
/** What `runpane next` was handed is not typed for this long, so it can confirm. */
export const HANDED_MS = 10_000;
/** One event's text, and one message's, as typed. */
const MAX_TEXT = 2_000;
const MAX_MESSAGE = 12_000;
const MAX_TRIES = 3;
/** After that, how often it is tried again; `next` has the events meanwhile. */
const RETRY_MS = 10 * 60_000;
/** A report with the words of a reply this recent repeats it. */
const REPEAT_MS = 10 * 60_000;
const PREFIX = 'event:';
const PERSON: AgentMessageParty = { panelId: null, paneId: null, sessionId: null, name: 'the person', orchestrator: false };

export interface SessionEventsHost extends Pick<SessionWakerHost, 'orchestratorPanel' | 'isPanelDown' | 'resumePanel' | 'promptShows' | 'typeIntoTab' | 'log'> {
  /** The Session is open, its orchestrator asked for events, and the switch is on. */
  getsEvents(sessionId: string): boolean;
  /** The same whatever the switch says: what is already recorded is still typed. */
  askedForEvents(sessionId: string): boolean;
  /** The Session that gets events whose orchestrator works in this tab. */
  sessionOf(panelId: string): string | undefined;
  /** The orchestrator as the receiver of a message; null when it has no tab. */
  orchestrator(sessionId: string): AgentMessageParty | null;
  /** The person paused this tab, so nothing is typed and it isn't restarted. */
  isPaused(panelId: string): boolean;
  /** The worker's name now, as `runpane send` takes it. */
  workerName(sessionId: string, sender: AgentMessageParty): Promise<string | undefined>;
}

export interface NewSessionEvent {
  sessionId: string;
  kind: SessionEventKind;
  /** What happened, once: recording the same key again does nothing. */
  key: string;
  sender: AgentMessageParty;
  body: string;
}

interface TypedMessage {
  text: string;
  numbers: number[];
}

/**
 * What happened in a Session, in order, for its orchestrator (`runpane next`). An event is a message
 * (M-n) queued for the orchestrator: a worker's reply, or one recorded here. Being queued is the whole
 * place: it ends when the event is typed into the orchestrator's current tab, or `next` confirms it.
 */
export class SessionEvents {
  private readonly handed = new Map<number, number>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly pumping = new Set<string>();
  /** Sessions whose events are going into the tab right now. */
  private readonly typing = new Set<string>();
  /** The last message typed into each tab, until its prompt is seen empty: an Enter that didn't take is pressed again. */
  private readonly typed = new Map<string, TypedMessage>();
  /** Failed tries to restart, or type into, a tab. */
  private readonly failures = new Map<string, { count: number; at: number }>();
  private readonly untypable = new Set<string>();

  constructor(private readonly store: AgentMessageStore, private readonly host: SessionEventsHost, private readonly changed: () => void, private readonly now: () => number = Date.now) {}

  record(event: NewSessionEvent): void {
    const receiver = this.host.getsEvents(event.sessionId) ? this.host.orchestrator(event.sessionId) : null;
    const operationId = `${PREFIX}${event.kind}:${event.key}`;
    if (!receiver || this.store.latestByOperation(operationId, event.sessionId)?.body === event.body) return;
    this.store.create({ kind: 'message', sender: event.sender, receiver, body: event.body, state: 'queued', now: this.now(), operationId });
    this.changed();
  }

  /** A line Pane would otherwise type into an orchestrator's tab for a card: an answer, a close, a correction. False: this tab gets no events. */
  recordCardLine(panelId: string, cardKey: string, line: string): boolean {
    const sessionId = this.host.sessionOf(panelId);
    if (!sessionId) return false;
    this.record({ sessionId, kind: 'answer', key: cardKey, sender: PERSON, body: line });
    return true;
  }

  /** Whether card lines for this tab become events. */
  takesTab(panelId: string): boolean {
    return this.host.sessionOf(panelId) !== undefined;
  }

  /** A `notify --resume` call took the answer, picked or typed, to this version of a card. */
  dropAnswer(versionKey: string): void {
    const queued = this.store.queued().filter(message => message.operationId?.startsWith(`${PREFIX}answer:${versionKey}`) && /^(answer|reply):/u.test(message.body));
    this.settle(queued, null);
  }

  /** The same words this worker already sent its orchestrator as a reply, just before. */
  repeatsReply(sessionId: string, panelId: string, text: string): boolean {
    return this.store.list({ panelId, limit: 10 }).some(message => message.kind === 'reply' && message.sender.panelId === panelId
      && message.receiver.sessionId === sessionId && message.receiver.orchestrator && this.now() - message.createdAt < REPEAT_MS && message.body.trim() === text.trim());
  }

  /** The Session's unread events, or the next ones within `waitMs`. They stay unread until `confirm`. */
  async next(sessionId: string, waitMs: number, signal?: AbortSignal): Promise<SessionEvent[]> {
    if (this.due(sessionId).length === 0 && waitMs > 0) await this.arrival(sessionId, waitMs, signal);
    if (signal?.aborted) return [];
    const due = this.due(sessionId);
    for (const { number } of due) this.handed.set(number, this.now() + HANDED_MS);
    return Promise.all(due.map(message => this.describe(message)));
  }

  confirm(sessionId: string, numbers: readonly number[]): void {
    this.settle(this.queued(sessionId).filter(message => numbers.includes(message.number)), null);
  }

  /** Called when something arrives, when a tab goes idle, and by a timer. */
  async flush(): Promise<void> {
    const sessions = new Set(this.store.queued().flatMap(message => message.receiver.orchestrator && message.receiver.sessionId ? message.receiver.sessionId : []));
    await Promise.all([...sessions].map(sessionId => this.pump(sessionId)));
  }

  /** A message changed: a waiting `next` looks again. */
  arrived(): void {
    for (const waiting of this.waiters.values()) for (const wake of [...waiting]) wake();
  }

  private queued(sessionId: string): StoredMessage[] {
    return this.store.queued().filter(message => message.receiver.orchestrator && message.receiver.sessionId === sessionId);
  }

  /** What to type. With the switch off, agent messages types the replies itself. */
  private owed(sessionId: string): StoredMessage[] {
    const queued = this.queued(sessionId);
    return this.host.getsEvents(sessionId) ? queued : queued.filter(message => message.kind !== 'reply');
  }

  /** Queued, and not on its way into the tab right now. */
  private due(sessionId: string): StoredMessage[] {
    return this.typing.has(sessionId) ? [] : this.queued(sessionId);
  }

  private arrival(sessionId: string, waitMs: number, signal?: AbortSignal): Promise<void> {
    const waiting = this.waiters.get(sessionId) ?? new Set();
    this.waiters.set(sessionId, waiting);
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        waiting.delete(wake);
        resolve();
      };
      const wake = () => { if (this.due(sessionId).length > 0) done(); };
      const timer = setTimeout(done, waitMs);
      waiting.add(wake);
      if (signal?.aborted) done();
      else signal?.addEventListener('abort', done, { once: true });
    });
  }

  private async pump(sessionId: string): Promise<void> {
    if (this.pumping.has(sessionId)) return;
    this.pumping.add(sessionId);
    try { await this.typeDue(sessionId); } finally { this.pumping.delete(sessionId); }
  }

  private async typeDue(sessionId: string): Promise<void> {
    const { host } = this;
    const panelId = host.orchestratorPanel(sessionId);
    if (!panelId || !this.serves(sessionId, panelId) || this.untypable.has(panelId)) return;
    const queued = this.owed(sessionId);
    if (queued.length === 0) return;
    const now = this.now();
    const isHanded = (number: number) => (this.handed.get(number) ?? 0) > this.now();
    if (now - queued[0].createdAt < GROUP_MS || queued.some(({ number }) => isHanded(number))) return;

    if (await host.isPanelDown(panelId)) {
      if (!this.serves(sessionId, panelId) || !this.mayTry(`restart:${panelId}`)) return;
      this.failed(`restart:${panelId}`);
      await host.resumePanel(panelId).catch(error => { host.log(`[Events] The orchestrator tab ${panelId} did not restart`, error instanceof Error ? error : undefined); });
      return;
    }
    const last = this.typed.get(panelId);
    const shows = host.promptShows(panelId, last?.text);
    if (shows === 'other') return;
    this.failures.delete(`restart:${panelId}`);
    if (!this.mayTry(`type:${panelId}`)) return;
    if (shows === 'empty') this.typed.delete(panelId);
    const message = shows === 'holds' && last ? last : await this.compose(queued);
    // Composing may have asked for names: the tab, the switch or a `next` may have changed meanwhile.
    const still = this.owed(sessionId).map(({ number }) => number);
    if (!this.serves(sessionId, panelId) || (message !== last && message.numbers.some(number => !still.includes(number) || isHanded(number)))) return;
    const wanted = () => this.serves(sessionId, panelId);
    this.typed.set(panelId, message);
    this.typing.add(sessionId);
    try {
      const result = await host.typeIntoTab(panelId, message.text, wanted);
      if (result === 'delivered') {
        this.failures.delete(`type:${panelId}`);
        this.settle(this.queued(sessionId).filter(({ number }) => message.numbers.includes(number)), 'tab');
      } else if (result === 'unsupported' || result === 'outdated') this.untypable.add(panelId);
      else if (result === 'busy') this.failed(`type:${panelId}`);
    } finally {
      this.typing.delete(sessionId);
    }
    // One that failed to type is `next`'s again.
    this.arrived();
  }

  private mayTry(what: string): boolean {
    const failed = this.failures.get(what);
    return !failed || failed.count < MAX_TRIES || this.now() - failed.at >= RETRY_MS;
  }

  private failed(what: string): void {
    this.failures.set(what, { count: (this.failures.get(what)?.count ?? 0) + 1, at: this.now() });
  }

  /** Whether events may be typed into this tab: a waiting `next` gets them first. */
  private serves(sessionId: string, panelId: string): boolean {
    return this.host.askedForEvents(sessionId) && this.host.orchestratorPanel(sessionId) === panelId && !this.host.isPaused(panelId)
      && (this.waiters.get(sessionId)?.size ?? 0) === 0;
  }

  private async compose(queued: readonly StoredMessage[]): Promise<TypedMessage> {
    const lines: string[] = [];
    const numbers: number[] = [];
    let size = 0;
    for (const message of queued) {
      const line = eventLine(await this.describe(message));
      if (lines.length > 0 && size + line.length > MAX_MESSAGE) break;
      lines.push(line);
      numbers.push(message.number);
      size += line.length;
    }
    return { numbers, text: [`[From Pane] ${lines.length} event${lines.length === 1 ? '' : 's'}. Act on each once, by its id.`, ...lines].join('\n') };
  }

  private async describe(message: StoredMessage): Promise<SessionEvent> {
    const kind = message.kind === 'reply' ? 'reply' : kindOf(message);
    const worker = message.sender.paneId === null || !message.receiver.sessionId ? undefined : await this.host.workerName(message.receiver.sessionId, message.sender);
    const event: SessionEvent = { id: messageRef(message.number), kind, at: new Date(message.createdAt).toISOString(), text: message.body };
    const from = worker ?? (kind === 'answer' ? undefined : message.sender.name);
    if (from) event.from = from;
    if (message.replyTo !== null) event.replyTo = messageRef(message.replyTo);
    return event;
  }

  private settle(messages: readonly StoredMessage[], via: 'tab' | null): void {
    if (messages.length === 0) return;
    for (const { number } of messages) {
      this.store.markDelivered(number, this.now(), via);
      this.handed.delete(number);
    }
    this.changed();
  }
}

function kindOf({ operationId }: StoredMessage): SessionEventKind {
  // SAFETY: only `record` queues a message that is not a reply, with its kind after the prefix.
  return (operationId?.slice(PREFIX.length).split(':')[0] ?? 'report') as SessionEventKind;
}

/** One event as typed. Its later lines are marked, so no worker's text can pass for an event or an answer of its own. */
function eventLine(event: SessionEvent): string {
  const text = event.text.length > MAX_TEXT ? `${event.text.slice(0, MAX_TEXT)}… (cut; all of it: runpane messages show ${event.id} --json)` : event.text;
  const from = event.from ? `${event.from}${event.replyTo ? ` replied to ${event.replyTo}` : ''}: ` : '';
  const answer = event.kind === 'reply' ? ` (answer it with runpane reply ${event.id} "…")` : '';
  return `[${event.id}] ${from}${text.trim().split(/\r\n|[\n\r\u2028\u2029]/u).join('\n  | ')}${answer}`;
}
