import { EventEmitter } from 'events';
import { WORKER_REPLY_HINT } from '../../../../shared/agentMessagePresentation';
import { PaneError } from '../../../../shared/paneError';
import { messageRef, type AgentMessageParty, type AgentMessageRecord } from '../../../../shared/types/agentMessages';
import type { SessionMoveMark } from '../../../../shared/types/sessionMove';
import { AGENT_MESSAGE_RETENTION_MS, messageRecord, REPLY_EXPECTED, type AgentMessageStore, type MessagePointer, type StoredMessage } from './agentMessageStore';
import { UNDELIVERED, replyLine, sendThereCommand, undeliveredNext, withReplyRoute } from './agentMessageText';

/** `not-ready`: Pane can't see what runs in the tab, and no agent shows its prompt there now. */
export type MessageTypeResult = 'delivered' | 'busy' | 'gone' | 'not-ready' | 'unsupported' | 'outdated';

/** A tab as messages see it: who it is, and whether an agent runs in it (a shell tab is the person). */
export interface MessagePanelInfo extends AgentMessageParty {
  panelId: string;
  agent: boolean;
  /** Its Session moved to another computer; this is the copy left here. */
  moved?: SessionMoveMark;
}

/** What the service needs from the running Pane; tests pass a fake. */
export interface AgentMessageHost {
  panel(panelId: string): MessagePanelInfo | null;
  /** A Session's orchestrator tab now (it changes when the Session switches agent or to chat). */
  orchestratorPanel(sessionId: string): string | null;
  isPanelDown(panelId: string): Promise<boolean>;
  resumePanel(panelId: string): Promise<boolean>;
  isMidTurn(panelId: string): boolean;
  /** Whether the person typed this runpane process at the tab's prompt, as after its agent quit. */
  typedAtPrompt?(panelId: string, pid: number): Promise<boolean>;
  hasUnsentText(panelId: string): Promise<boolean>;
  /**
   * Types into a tab only at a live agent's prompt (typeIntoLocalTab), and only while `wanted` holds.
   * `unconfirmed`: typed where Pane can't see what runs in the tab, and the agent wasn't seen to take it. Never typed again.
   */
  typeIntoTab(panelId: string, text: string, wanted: () => boolean, staged: boolean): Promise<MessageTypeResult | 'unconfirmed' | 'staged'>;
  /** Whether this Session's orchestrator gets replies as events (SessionEvents types them), so this service leaves them queued. */
  getsEvents?(sessionId: string): boolean;
  /** What `runpane workspace <name>` calls the computer a Session moved to; undefined when this one can't send there. */
  nameOf?(move: SessionMoveMark): Promise<string | undefined>;
  log(message: string, error?: Error | string): void;
}

/** One message and its replies, as `runpane messages show` reads them. */
export interface MessageThread {
  message: AgentMessageRecord;
  replies: AgentMessageRecord[];
}

/** A message `panels submit` is about to type: its id, the text with the reply line, and its prompt file (a file-pointer send). */
export interface OutgoingMessage {
  number: number;
  ref: string;
  text: string;
  pointer: MessagePointer | null;
}

const RESUME_TRIES = 3;
/** How long a reply keeps being tried in a tab that is `not-ready`: its agent may be starting, or showing a view that hides its prompt. */
const NOT_READY_MS = 30_000;
/** Passes one flush makes when replies' routes keep moving under it; the 3s timer picks up the rest. */
const MAX_REROUTE_PASSES = 3;
const MAX_REPLY_CHARS = 8000;
const PERSON: AgentMessageParty = { panelId: null, paneId: null, sessionId: null, name: 'the person', orchestrator: false };
/** Who a note about an undelivered reply is from. It has no tab, so a note that can't arrive is not reported in turn. */
const PANE: AgentMessageParty = { ...PERSON, name: 'Pane' };

/** Whether Pane wrote this reply, to say that another was lost. */
function isNotice({ sender }: StoredMessage): boolean {
  return sender.panelId === null && sender.name === PANE.name;
}

function party(info: MessagePanelInfo): AgentMessageParty {
  return { panelId: info.panelId, paneId: info.paneId, sessionId: info.sessionId, name: info.name, orchestrator: info.orchestrator };
}

/**
 * Agent-to-agent messages (T-104). `panels submit` from one agent's tab to another records the
 * message (M-n) and ends it with a reply line; `runpane reply M-n` records the answer and types it
 * into the sender's tab, the way to-do messages reach theirs: only at a live agent's prompt,
 * resuming a tab that is down, and following a Session's orchestrator to its current tab. Every
 * reply is typed into that tab; `--await-reply` and `messages wait` only watch for it and return it
 * too (the receiver acts on it once, from whichever comes first, as with notify answers). Emits `changed`.
 */
export class AgentMessageService extends EventEmitter {
  private readonly outbox: number[] = [];
  /** The tab that already has this queued reply in its composer. */
  private readonly staged = new Map<number, string>();
  private readonly resumeFailures = new Map<number, number>();
  /** The tab a reply last found `not-ready`, and since when. */
  private readonly notReady = new Map<number, { panelId: string; since: number }>();
  /** Replies whose `runpane reply` has yet to return, with what it says to do about one that failed. */
  private readonly replying = new Map<number, string | undefined>();
  private flushing: Promise<void> | null = null;

  constructor(private readonly store: AgentMessageStore, private readonly host: AgentMessageHost, private readonly now: () => number = Date.now) {
    super();
    // Each waiting call listens for `changed`; there can be many at once.
    this.setMaxListeners(0);
  }

  /** Settles messages a stop cut off, queues replies a restart left waiting, and drops messages past their keep time. */
  start(): void {
    this.store.prune(this.now() - AGENT_MESSAGE_RETENTION_MS);
    this.store.endInterrupted('Pane stopped while sending it, so it may or may not have arrived');
    for (const reply of this.store.queued()) if (reply.kind === 'reply' && !this.outbox.includes(reply.number)) this.outbox.push(reply.number);
    void this.flush();
  }

  /**
   * Called by `panels submit` before it types. An agent's tab writing to another tab gets an id and
   * a reply line; the person (the app, a phone, a shell tab, `--source user`) and a tab writing to
   * itself get nothing, and their text goes as typed.
   */
  beginMessage(input: {
    callerPanelId: string | undefined; receiverPanelId: string; body: string; source?: 'user' | 'agent';
    /** The submit's operation id: a replay of the same request gets the same message and text. */
    operationId?: string;
    /** What the submit asked for (text, file pointer, attachments); a replay must match it. Defaults to `body`. */
    requestKey?: string;
    /** The prompt file a file-pointer send wrote, kept so a replay returns the same paths. */
    pointer?: MessagePointer;
    /** False for a message that asks for no reply. */
    expectReply?: boolean;
  }): OutgoingMessage | undefined {
    if (!input.callerPanelId || !this.isAgentMessage(input)) return undefined;
    const sender = this.host.panel(input.callerPanelId);
    const receiver = this.host.panel(input.receiverPanelId);
    if (!sender?.agent || !receiver) return undefined;
    const requestKey = input.requestKey ?? input.body;
    // Only the same request replays: the same operation id with other content is a new message, which a chat tab refuses (CHAT_OPERATION_CONFLICT).
    const replayed = input.operationId ? this.store.byOperation(input.operationId, input.callerPanelId, input.receiverPanelId, requestKey) : undefined;
    const message = replayed ?? this.store.create({
      kind: 'message', sender: party(sender), receiver: party(receiver), body: input.body, state: 'sending', now: this.now(),
      operationId: input.operationId, requestKey, pointer: input.pointer,
    });
    if (!replayed) this.changed();
    const toWorker = message.sender.orchestrator && message.sender.sessionId && message.sender.sessionId === message.receiver.sessionId && !message.receiver.orchestrator;
    const text = withReplyRoute(message.body, message.number, message.sender.name, input.expectReply) + (toWorker && input.expectReply !== false ? WORKER_REPLY_HINT : '');
    return { number: message.number, ref: messageRef(message.number), text, pointer: message.pointer };
  }

  /**
   * The earlier send a replayed submit repeats: the same operation id, tabs and request. Its body and
   * prompt file are what the replay sends and returns, so no new file is written.
   */
  priorSend(input: { operationId: string | undefined; callerPanelId: string | undefined; receiverPanelId: string; requestKey: string }): { body: string; pointer: MessagePointer | null } | undefined {
    if (!input.operationId || !input.callerPanelId) return undefined;
    const prior = this.store.byOperation(input.operationId, input.callerPanelId, input.receiverPanelId, input.requestKey);
    return prior ? { body: prior.body, pointer: prior.pointer } : undefined;
  }

  /**
   * Whether `panels submit` would send this as an agent's message (beginMessage's rule), before
   * anything is recorded: a file-pointer send writes its prompt file first, then sends its line.
   */
  isAgentMessage(input: { callerPanelId: string | undefined; receiverPanelId: string; body: string; source?: 'user' | 'agent' }): boolean {
    if (!input.callerPanelId || input.source === 'user' || input.callerPanelId === input.receiverPanelId || !input.body.trim()) return false;
    return this.host.panel(input.callerPanelId)?.agent === true && this.host.panel(input.receiverPanelId)?.agent === true;
  }

  /** The tab, when an agent runs in it. */
  agentTab(panelId: string | undefined): MessagePanelInfo | null {
    const panel = panelId ? this.host.panel(panelId) : null;
    return panel?.agent ? panel : null;
  }

  /** The agent's tab a runpane process sends from; null when the person typed it there. */
  async sendingTab(panelId: string | undefined, pid: number | undefined): Promise<MessagePanelInfo | null> {
    const tab = this.agentTab(panelId);
    return tab && pid !== undefined && await this.host.typedAtPrompt?.(tab.panelId, pid) ? null : tab;
  }

  /** After `panels submit`: the message reached the tab, or it didn't and why. */
  finishMessage(number: number, outcome: { ok: true } | { ok: false; reason: string }): void {
    const message = this.store.get(number);
    // A replayed submit (same operation id) may succeed after its first try failed.
    if (!message || (message.state !== 'sending' && !(outcome.ok && message.state === 'undelivered'))) return;
    if (outcome.ok) this.store.markDelivered(number, this.now());
    else this.store.markUndelivered(number, outcome.reason);
    this.changed();
  }

  /** `runpane reply M-n "…"`: records the reply, marks the original answered, and sends it to the original's sender. */
  async reply(input: { to: number; body: string; callerPanelId: string | undefined; expectReply?: boolean }): Promise<{ reply: AgentMessageRecord; delivery: 'delivered' | 'queued' | 'undelivered'; next?: string }> {
    const original = this.store.get(input.to);
    if (!original) {
      throw new PaneError('ERR_MESSAGE_NOT_FOUND', `There is no message ${messageRef(input.to)} on this computer, so nothing was sent.`, 'See recent messages with `runpane messages list`, then reply to one of those.');
    }
    const body = input.body.trim();
    if (!body) throw new PaneError('ERR_RUNPANE_INVALID_ARGUMENT', 'The reply is empty, so nothing was sent.', `Pass the reply in quotes: runpane reply ${messageRef(input.to)} "…".`);
    if (body.length > MAX_REPLY_CHARS) {
      throw new PaneError('ERR_RUNPANE_INVALID_ARGUMENT', `The reply is ${body.length} characters, over the ${MAX_REPLY_CHARS} a reply takes, so nothing was sent.`, 'Put the detail in a file, and reply with a short summary and its path.');
    }
    await this.refuseMoved(original);
    const caller = input.callerPanelId ? this.host.panel(input.callerPanelId) : null;
    // The reply goes back to whoever sent the original; its sender is whoever answers it (the person when no tab ran the command).
    const replier = caller ? party(caller) : input.callerPanelId ? original.receiver : PERSON;
    const reply = this.store.create({ kind: 'reply', replyTo: original.number, sender: replier, receiver: original.sender, body, state: 'queued', now: this.now(), requestKey: input.expectReply ? REPLY_EXPECTED : undefined });
    this.store.markAnswered(original.number, this.now());
    this.outbox.push(reply.number);
    this.changed();
    this.replying.set(reply.number, undefined);
    let next: string | undefined;
    try {
      await this.flush();
    } finally {
      next = this.replying.get(reply.number);
      this.replying.delete(reply.number);
    }
    const record = this.record(reply.number);
    const delivery = record.deliveredVia === 'tab' ? 'delivered' : record.state === 'undelivered' ? 'undelivered' : 'queued';
    return next ? { reply: record, delivery, next } : { reply: record, delivery };
  }

  /**
   * `--await-reply` and `messages wait`: resolves with the first reply to `number` as soon as it is
   * recorded (already there, or the next one), or undefined after `timeoutMs` or when `signal`
   * aborts. Read-only: the reply is typed into the sender's tab all the same, so the caller acts on
   * it once, from whichever reaches it first.
   */
  async waitForReply(number: number, timeoutMs: number | undefined, signal?: AbortSignal): Promise<AgentMessageRecord | undefined> {
    if (!this.store.get(number)) {
      throw new PaneError('ERR_MESSAGE_NOT_FOUND', `There is no message ${messageRef(number)} on this computer, so there is no reply to wait for.`, 'See recent messages with `runpane messages list`.');
    }
    return new Promise(resolve => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (reply: AgentMessageRecord | undefined) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.off('changed', look);
        resolve(reply);
      };
      const abort = () => finish(undefined);
      const look = () => {
        const first = this.store.replies(number)[0];
        if (first) finish(this.record(first.number));
      };
      // Listen first, then look: a reply recorded in between still emits `changed`.
      this.on('changed', look);
      if (signal?.aborted) {
        abort();
        return;
      }
      if (timeoutMs !== undefined) timer = setTimeout(abort, timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      look();
    });
  }

  /** Newest first; `before` (a message number) pages further back, older than that message. */
  list(filter: { panelId?: string; limit?: number; before?: number } = {}): AgentMessageRecord[] {
    return this.store.list(filter).map(message => messageRecord(message, this.store.replyNumbers(message.number)));
  }

  show(number: number): MessageThread {
    const message = this.store.get(number);
    if (!message) throw new PaneError('ERR_MESSAGE_NOT_FOUND', `There is no message ${messageRef(number)} on this computer.`, 'See recent messages with `runpane messages list`.');
    return { message: this.record(number), replies: this.store.replies(number).map(reply => this.record(reply.number)) };
  }

  /** Replies waiting on a tab, for tests and the page. */
  queuedFor(panelId: string): AgentMessageRecord[] {
    return this.outbox.map(number => this.mustGet(number)).filter(reply => this.targetOf(reply) === panelId).map(reply => this.record(reply.number));
  }

  /** Types each queued reply into its tab at its prompt. Called on reply, when a tab goes idle, and by a timer. */
  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = this.flushOnce().finally(() => { this.flushing = null; });
    return this.flushing;
  }

  private async flushOnce(): Promise<void> {
    // A reply whose route moved mid-attempt (a Session handoff) is tried again at once, for its new tab.
    for (let pass = 0; pass < MAX_REROUTE_PASSES; pass += 1) {
      if (!await this.flushPass()) return;
    }
  }

  /** One pass over the outbox, oldest first, one attempt per tab. Stops, returning true, when a reply's route moved mid-attempt. */
  private async flushPass(): Promise<boolean> {
    const tried = new Set<string>();
    for (const number of [...this.outbox]) {
      const reply = this.store.get(number);
      if (!reply || reply.state !== 'queued') {
        this.dropFromOutbox(number);
        continue;
      }
      if (reply.receiver.orchestrator && reply.receiver.sessionId && this.host.getsEvents?.(reply.receiver.sessionId)) continue;
      const target = this.targetOf(reply);
      if (!target) {
        this.settleUndelivered(reply, 'its tab closed');
        continue;
      }
      if (tried.has(target)) continue;
      tried.add(target);
      try {
        // A reply whose route moved goes first in its new tab: start the ordered scan again before any later reply is typed.
        if (await this.deliver(reply, target) === 'rerouted') return true;
      } catch (error) {
        this.host.log(`[Messages] delivery of ${messageRef(number)} to ${target} failed`, error instanceof Error ? error : String(error));
      }
    }
    return false;
  }

  /**
   * One attempt to type `reply` into `panelId`, the route it had when the pass began. The readiness
   * checks await, so the route is read again just before typing (and after a tab turns out gone): a
   * Session that switched orchestrator meanwhile gets the reply in its new tab, never the old one.
   */
  private async deliver(reply: StoredMessage, panelId: string): Promise<'rerouted' | undefined> {
    const waited = this.notReady.get(reply.number);
    this.notReady.delete(reply.number);
    const staged = this.staged.get(reply.number);
    if (staged && staged !== panelId) {
      this.settleUndelivered(reply, UNDELIVERED.unconfirmed, staged);
      return undefined;
    }
    if (await this.host.isPanelDown(panelId)) {
      if (staged) {
        this.settleUndelivered(reply, UNDELIVERED.unconfirmed, panelId);
        return undefined;
      }
      // A tab the Session left while Pane checked it isn't resumed: the reply goes to the new route.
      const before = this.store.get(reply.number);
      if (before?.state === 'queued' && this.targetOf(before) !== panelId) return 'rerouted';
      // Resume before delivery: the sender's tab is down after a restart. A resume that throws failed too.
      let why = 'it would not restart';
      let resumed = false;
      try {
        resumed = await this.host.resumePanel(panelId);
      } catch (error) {
        why = `it would not restart: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (resumed) {
        this.resumeFailures.delete(reply.number);
        return undefined;
      }
      // The Session moved to another orchestrator tab while this one restarted: that failure is not the reply's.
      const now = this.store.get(reply.number);
      if (now?.state === 'queued' && this.targetOf(now) !== panelId) return 'rerouted';
      this.resumeFailed(reply, why);
      return undefined;
    }
    if (!staged && (this.host.isMidTurn(panelId) || await this.host.hasUnsentText(panelId))) return undefined;
    const current = this.store.get(reply.number);
    if (current?.state !== 'queued') return undefined;
    if (this.targetOf(current) !== panelId) return 'rerouted';
    const original = reply.replyTo === null ? undefined : this.store.get(reply.replyTo);
    const wanted = () => {
      const now = this.store.get(reply.number);
      return now?.state === 'queued' && this.targetOf(now) === panelId;
    };
    const text = replyLine(original?.number ?? reply.number, reply.number, reply.body, reply.sender.name, { expectReply: reply.expectsReply, fromPane: isNotice(reply) });
    const result = await this.host.typeIntoTab(panelId, text, wanted, staged !== undefined);
    if (result === 'staged') {
      this.staged.set(reply.number, panelId);
      return undefined;
    }
    if (result === 'busy') return undefined;
    if (result === 'not-ready') {
      const since = waited?.panelId === panelId ? waited.since : this.now();
      if (this.now() - since < NOT_READY_MS) {
        this.notReady.set(reply.number, { panelId, since });
        return undefined;
      }
    }
    if (result !== 'delivered') {
      // The tab closed while it was typed into, and the Session has another orchestrator tab now: try that one.
      const moved = this.targetOf(current);
      if (result === 'gone' && moved !== null && moved !== panelId) return 'rerouted';
      this.settleUndelivered(reply, UNDELIVERED[result], panelId);
      return undefined;
    }
    this.dropFromOutbox(reply.number);
    this.store.markDelivered(reply.number, this.now());
    this.changed();
    return undefined;
  }

  /**
   * Where a reply goes now. A message sent as a Session's orchestrator goes to the Session's
   * orchestrator tab now, even when the tab that sent it still exists (the Session switched agent);
   * any other goes to the tab that sent it.
   */
  private targetOf(reply: Pick<StoredMessage, 'receiver'>): string | null {
    const to = reply.receiver;
    if (to.orchestrator && to.sessionId) {
      const current = this.host.orchestratorPanel(to.sessionId);
      if (current && this.host.panel(current)) return current;
    }
    if (to.panelId && this.host.panel(to.panelId)) return to.panelId;
    return null;
  }

  /** Nothing here can deliver a reply to a Session that moved to another computer: say how to reach it there. */
  private async refuseMoved({ number, sender }: StoredMessage): Promise<void> {
    const panelId = this.targetOf({ receiver: sender });
    const move = panelId ? this.host.panel(panelId)?.moved : undefined;
    if (!panelId || !move) return;
    const machine = await this.host.nameOf?.(move);
    throw new PaneError('ERR_SESSION_MOVED', `${messageRef(number)} came from ${sender.name}, and its Session moved to ${move.machine}, so the reply was not sent.`,
      machine ? `Send it there: ${sendThereCommand(machine, { sessionId: (sender.orchestrator && sender.sessionId) || undefined, panelId })}`
        : `This computer can't reach ${move.machine}, so no command here sends it. Pass it on another way.`);
  }

  private resumeFailed(reply: StoredMessage, why: string): void {
    const failures = (this.resumeFailures.get(reply.number) ?? 0) + 1;
    this.resumeFailures.set(reply.number, failures);
    if (failures < RESUME_TRIES) return;
    this.resumeFailures.delete(reply.number);
    this.settleUndelivered(reply, why);
  }

  /** `tab` is the one it was tried in, when looking at that tab helps. */
  private settleUndelivered(reply: StoredMessage, why: string, tab: string | null = null): void {
    this.dropFromOutbox(reply.number);
    this.store.markUndelivered(reply.number, why);
    this.host.log(`[Messages] ${messageRef(reply.number)} can't reach ${reply.receiver.name}: ${why}`);
    const next = undeliveredNext(this.record(reply.number), tab);
    const { sender } = reply;
    if (this.replying.has(reply.number)) {
      this.replying.set(reply.number, next);
    } else if (sender.panelId && this.host.panel(sender.panelId)?.agent !== false) {
      // Its command returned with "queued", so nothing else tells the agent that sent it.
      const note = this.store.create({ kind: 'reply', replyTo: reply.number, sender: PANE, receiver: sender, body: next, state: 'queued', now: this.now() });
      this.outbox.push(note.number);
    }
    this.changed();
  }

  private dropFromOutbox(number: number): void {
    this.staged.delete(number);
    const index = this.outbox.indexOf(number);
    if (index >= 0) this.outbox.splice(index, 1);
  }

  private mustGet(number: number): StoredMessage {
    const message = this.store.get(number);
    if (!message) throw new Error(`Message ${messageRef(number)} was written but could not be read back.`);
    return message;
  }

  private record(number: number): AgentMessageRecord {
    return messageRecord(this.mustGet(number), this.store.replyNumbers(number));
  }

  private changed(): void {
    this.emit('changed');
  }
}
