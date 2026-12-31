import { messageRef, type AgentMessageParty } from '../../../../shared/types/agentMessages';
import { PaneError } from '../../../../shared/paneError';
import { commandsChangedLine, EVENTS_NOTICE } from '../../../../shared/paneNotice';
import type { SessionEvent, SessionEventKind } from '../../../../shared/types/sessionEvents';
import type { AgentMessageStore, StoredMessage } from '../agentMessages/agentMessageStore';
import type { SessionWakerHost } from '../autoContinue/sessionWaker';
import type { PromptTyping } from '../promptTyping';

/** Events this close together get one notice. */
export const GROUP_MS = 3_000;
/** What `runpane next` was handed is not typed for this long, so it can confirm. */
export const HANDED_MS = 10_000;
/**
 * All Pane types for an event: short and always the same. Enter may only follow when the input box
 * shows exactly what Pane typed, and a box shows as little as three rows of a longer text, or a paste
 * marker that says nothing about it. This fits any tab, and is known again after a failed Enter.
 */
export const NOTICE = EVENTS_NOTICE;
/** The text of an event from a worker or another agent, as `next` prints it. The person's words get a whole print instead. */
const MAX_TEXT = 2_000;
/**
 * What one `next` prints at most, in bytes. Claude Code 2.1 shows a command's output whole up to about
 * 30,000 bytes, and of a longer one only the first 2,000 or so. No event is larger than this.
 */
export const MAX_BYTES = 24_000;
const MAX_TRIES = 3;
/** How long after a try the next one comes, when nothing new happened. */
export const AGAIN_MS = 30_000;
/** After the last try, how often it is tried again; `next` has the events meanwhile. */
const RETRY_MS = 10 * 60_000;
/** An orchestrator that isn't working, but whose box stays taken (a draft, say) this long, is the person's to look at. */
export const TAKEN_MS = 5 * 60_000;
/** A report with the words of a reply this recent repeats it. */
const REPEAT_MS = 10 * 60_000;
const PREFIX = 'event:';
/** How a line with the person's words ends (shared/notifyTabLines.ts): their picks, the card's id, what to do with the words, and whose they are. */
const PERSON_END = /"?(?: \(picked: [^"]*\))?(?: \[id [^\]]*\])?(?: \[[^\]]*\])? \(by you\)$/u;
const PERSON: AgentMessageParty = { panelId: null, paneId: null, sessionId: null, name: 'the person', orchestrator: false };

export interface SessionEventsHost extends Pick<SessionWakerHost, 'orchestratorPanel' | 'isPanelDown' | 'resumePanel' | 'promptShows' | 'typeIntoTab' | 'log'>, Pick<PromptTyping, 'atRest'> {
  /** The Session is open and gets events now. */
  getsEvents(sessionId: string): boolean;
  /** The Session is open: what is already recorded is typed there, whatever the settings say now. */
  isOpen(sessionId: string): boolean;
  /** The Session that gets events whose orchestrator works in this tab. */
  sessionOf(panelId: string): string | undefined;
  /** The orchestrator as the receiver of a message; null when it has no tab. */
  orchestrator(sessionId: string): AgentMessageParty | null;
  /** The person paused this tab, so nothing is typed and it isn't restarted. */
  isPaused(panelId: string): boolean;
  /** Tells the person, once, that Pane can't reach the orchestrator; true means try again. */
  askToRetry(sessionId: string, why: 'restart' | 'type', signal: AbortSignal): Promise<boolean>;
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

/** What Pane tried, to get an orchestrator to read its events, since it last read any. */
interface Reach {
  panelId: string;
  restarts: number;
  notices: number;
  triedAt: number;
  /** The newest event at the last try. */
  newest: number;
  /** Since when its box is taken though it isn't working. */
  takenSince?: number;
  /** Set once the person was told. */
  card?: AbortController;
}

/**
 * What happened in a Session, in order, for its orchestrator (`runpane next`). An event is a message
 * (M-n) queued for the orchestrator: a worker's reply, or one recorded here. Being queued is the whole
 * place: it ends when `next` confirms it. Pane only types a notice to run `next`.
 */
export class SessionEvents {
  private readonly handed = new Map<number, number>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly pumping = new Set<string>();
  private readonly reaches = new Map<string, Reach>();
  private readonly untypable = new Set<string>();
  /** Sessions whose commands changed under a running orchestrator that doesn't know yet, and when to try the line next. */
  private readonly untold = new Map<string, number>();
  /** Sessions moved back to their earlier commands since Pane started. */
  private readonly movedBack = new Set<string>();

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

  /** Whether a card's line still waits for its orchestrator to read it. */
  isUnread(cardKey: string): boolean {
    return this.store.queued().some(message => message.operationId === `${PREFIX}answer:${cardKey}`);
  }

  /** Whether card lines for this tab become events. */
  takesTab(panelId: string): boolean {
    return this.host.sessionOf(panelId) !== undefined;
  }

  /** A `notify --resume` call took the answer, picked or typed, to this version of a card. `keep`: the cardKeys of lines it didn't have. */
  dropAnswer(versionKey: string, keep: readonly string[] = []): void {
    const kept = keep.map(key => `${PREFIX}answer:${key}`);
    const queued = this.store.queued().filter(message => message.operationId?.startsWith(`${PREFIX}answer:${versionKey}`) && !kept.includes(message.operationId) && /^(answer|reply):/u.test(message.body));
    this.settle(queued);
  }

  /** The same words this worker already sent its orchestrator as a reply, just before. */
  repeatsReply(sessionId: string, panelId: string, text: string): boolean {
    return this.store.list({ panelId, limit: 10 }).some(message => message.kind === 'reply' && message.sender.panelId === panelId
      && message.receiver.sessionId === sessionId && message.receiver.orchestrator && this.now() - message.createdAt < REPEAT_MS && message.body.trim() === text.trim());
  }

  /** The Session's unread events that fit one print, or the next ones within `waitMs`, and how many more wait. They stay unread until `confirm`. */
  async next(sessionId: string, waitMs: number, signal?: AbortSignal): Promise<{ events: SessionEvent[]; waiting: number }> {
    if (this.owed(sessionId).length === 0 && waitMs > 0) await this.arrival(sessionId, waitMs, signal);
    if (signal?.aborted) return { events: [], waiting: 0 };
    if (waitMs > 0 && this.stopped(sessionId) && this.owed(sessionId).length === 0) throw movedBackError();
    const due = this.owed(sessionId);
    for (const { number } of due) this.handed.set(number, this.now() + HANDED_MS);
    const all = await Promise.all(due.map(async message => ({ number: message.number, event: await this.describe(message) })));
    const taken = new Set<number>();
    let size = 0;
    // The person's answers get their room first, so none is left behind long reports; what is printed stays in order.
    for (const { number, event } of [...all.filter(({ event }) => event.kind === 'answer'), ...all.filter(({ event }) => event.kind !== 'answer')]) {
      size += printedBytes(event);
      if (taken.size > 0 && size > MAX_BYTES) break;
      taken.add(number);
    }
    for (const { number } of all) if (!taken.has(number)) this.handed.delete(number);
    return { events: all.filter(({ number }) => taken.has(number)).map(({ event }) => event), waiting: all.length - taken.size };
  }

  confirm(sessionId: string, numbers: readonly number[]): void {
    this.settle(this.queued(sessionId).filter(message => numbers.includes(message.number)));
  }

  /** These Sessions' commands changed. A running orchestrator gets one line; one that isn't running reads its AGENTS.md when it starts. */
  async tellCommandsChanged(sessionIds: readonly string[]): Promise<void> {
    for (const sessionId of sessionIds) {
      this.untold.set(sessionId, 0);
      if (this.host.getsEvents(sessionId)) this.movedBack.delete(sessionId);
      else this.movedBack.add(sessionId);
    }
    await this.flush();
  }

  /** A call in a Session that was moved back follows the old text, so it isn't its orchestrator's choice to switch. */
  refuseMovedBack(sessionId: string): void {
    if (!this.movedBack.has(sessionId)) return;
    this.untold.delete(sessionId);
    throw movedBackError();
  }

  /** Called when something arrives, when a tab goes idle, and by a timer. */
  async flush(): Promise<void> {
    const sessions = new Set([...this.untold.keys(), ...this.store.queued().flatMap(message => message.receiver.orchestrator && message.receiver.sessionId ? message.receiver.sessionId : [])]);
    await Promise.all([...sessions].map(sessionId => this.pump(sessionId)));
  }

  /** Whether `next` has something, also with the switch off. */
  hasUnread(sessionId: string): boolean {
    return this.owed(sessionId).length > 0;
  }

  dispose(): void {
    for (const sessionId of [...this.reaches.keys()]) this.forget(sessionId);
  }

  /** A message or the settings changed: a waiting `next` looks again. */
  arrived(): void {
    for (const waiting of this.waiters.values()) for (const wake of [...waiting]) wake();
  }

  private queued(sessionId: string): StoredMessage[] {
    return this.store.queued().filter(message => message.receiver.orchestrator && message.receiver.sessionId === sessionId);
  }

  /** What the orchestrator has not read. With the switch off, agent messages types the replies itself. */
  private owed(sessionId: string): StoredMessage[] {
    const queued = this.queued(sessionId);
    return this.host.getsEvents(sessionId) ? queued : queued.filter(message => message.kind !== 'reply');
  }

  /** The Session is open and gets no events now, so a waiting `next` has nothing to wait for. */
  private stopped(sessionId: string): boolean {
    return this.host.isOpen(sessionId) && !this.host.getsEvents(sessionId);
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
      const wake = () => { if (this.owed(sessionId).length > 0 || this.stopped(sessionId)) done(); };
      const timer = setTimeout(done, waitMs);
      waiting.add(wake);
      if (signal?.aborted) done();
      else signal?.addEventListener('abort', done, { once: true });
    });
  }

  private async pump(sessionId: string): Promise<void> {
    if (this.pumping.has(sessionId)) return;
    this.pumping.add(sessionId);
    try { if (!await this.tellChange(sessionId)) await this.notify(sessionId); } finally { this.pumping.delete(sessionId); }
  }

  /** Types the line about changed commands; true when it was typed, so its turn comes before the next notice. Never starts an agent. */
  private async tellChange(sessionId: string): Promise<boolean> {
    const { host } = this;
    if (!this.untold.has(sessionId)) return false;
    const panelId = host.orchestratorPanel(sessionId);
    if (!panelId || !host.isOpen(sessionId) || await host.isPanelDown(panelId)) {
      this.untold.delete(sessionId);
      return false;
    }
    const line = commandsChangedLine(host.getsEvents(sessionId));
    const wanted = () => this.untold.has(sessionId) && host.isOpen(sessionId) && host.orchestratorPanel(sessionId) === panelId
      && !host.isPaused(panelId) && line === commandsChangedLine(host.getsEvents(sessionId));
    if (this.untypable.has(panelId) || (this.untold.get(sessionId) ?? 0) > this.now() || !wanted() || host.promptShows(panelId, line) === 'other') return false;
    const result = await host.typeIntoTab(panelId, line, wanted);
    if (result === 'delivered') this.untold.delete(sessionId);
    else if (result === 'outdated') this.untypable.add(panelId);
    else if ((result === 'busy' || result === 'unsupported') && this.untold.has(sessionId)) this.untold.set(sessionId, this.now() + AGAIN_MS);
    return result === 'delivered';
  }

  private async notify(sessionId: string): Promise<void> {
    const { host } = this;
    const panelId = host.orchestratorPanel(sessionId);
    if (this.reaches.get(sessionId)?.panelId !== panelId) this.forget(sessionId);
    if (!panelId || !this.serves(sessionId, panelId) || this.untypable.has(panelId)) return;
    const unread = this.owed(sessionId);
    if (unread.length === 0) return;
    const now = this.now();
    if (now - unread[0].createdAt < GROUP_MS || unread.some(({ number }) => (this.handed.get(number) ?? 0) > now)) return;
    const reach = this.reaches.get(sessionId) ?? { panelId, restarts: 0, notices: 0, triedAt: -Infinity, newest: 0 };
    this.reaches.set(sessionId, reach);
    const newest = Math.max(...unread.map(({ number }) => number));
    const mayTry = (tries: number) => now - reach.triedAt >= (tries >= MAX_TRIES ? RETRY_MS : newest > reach.newest ? 0 : AGAIN_MS);
    const tried = () => { reach.triedAt = now; reach.newest = newest; };

    if (await host.isPanelDown(panelId)) {
      if (!this.serves(sessionId, panelId)) return;
      if (reach.restarts >= MAX_TRIES) this.tellPerson(sessionId, reach, 'restart');
      if (!mayTry(reach.restarts)) return;
      reach.restarts += 1;
      tried();
      await host.resumePanel(panelId).catch(error => { host.log(`[Events] The orchestrator tab ${panelId} did not restart`, error instanceof Error ? error : undefined); });
      return;
    }
    const shows = host.promptShows(panelId, NOTICE);
    if (shows === 'other') {
      reach.takenSince = host.atRest(panelId) ? reach.takenSince ?? now : undefined;
      if (reach.takenSince !== undefined && now - reach.takenSince >= TAKEN_MS) this.tellPerson(sessionId, reach, 'type');
      return;
    }
    reach.takenSince = undefined;
    // A restart is only over once the agent is at its prompt.
    if (reach.restarts > 0) Object.assign(reach, { restarts: 0, triedAt: -Infinity });
    if (reach.notices >= MAX_TRIES && now - reach.triedAt >= AGAIN_MS) this.tellPerson(sessionId, reach, 'type');
    if (!mayTry(reach.notices)) return;
    const wanted = () => this.serves(sessionId, panelId) && this.owed(sessionId).length > 0;
    if (!wanted()) return;
    const result = await host.typeIntoTab(panelId, NOTICE, wanted);
    if (result === 'outdated') this.untypable.add(panelId);
    // Unsupported can pass: on Windows and WSL it also means the agent's input box isn't on screen yet.
    // Sent is not read: an orchestrator that never runs `next` (at its usage limit, say) is no better than a failed Enter.
    if (result !== 'delivered' && result !== 'busy' && result !== 'unsupported') return;
    reach.notices += 1;
    tried();
  }

  private tellPerson(sessionId: string, reach: Reach, why: 'restart' | 'type'): void {
    if (reach.card) return;
    const card = new AbortController();
    reach.card = card;
    void this.host.askToRetry(sessionId, why, card.signal).then(again => {
      if (!again || this.reaches.get(sessionId) !== reach) return;
      this.forget(sessionId);
      return this.pump(sessionId);
    }).catch(error => { this.host.log('[Events] Could not ask about an orchestrator', error instanceof Error ? error : undefined); });
  }

  /** It read something, or is another tab now: the tries start again and the card goes. */
  private forget(sessionId: string): void {
    this.reaches.get(sessionId)?.card?.abort();
    this.reaches.delete(sessionId);
  }

  /** Whether the notice may be typed into this tab: a waiting `next` gets the events first. */
  private serves(sessionId: string, panelId: string): boolean {
    return this.host.isOpen(sessionId) && this.host.orchestratorPanel(sessionId) === panelId && !this.host.isPaused(panelId)
      && (this.waiters.get(sessionId)?.size ?? 0) === 0;
  }

  private async describe(message: StoredMessage): Promise<SessionEvent> {
    const kind = message.kind === 'reply' ? 'reply' : kindOf(message);
    const worker = message.sender.paneId === null || !message.receiver.sessionId ? undefined : await this.host.workerName(message.receiver.sessionId, message.sender);
    const event: SessionEvent = { id: messageRef(message.number), kind, at: new Date(message.createdAt).toISOString(), text: message.body };
    const from = worker ?? (kind === 'answer' ? undefined : message.sender.name);
    if (from) event.from = from;
    if (message.replyTo !== null) event.replyTo = messageRef(message.replyTo);
    const shown = shortened(event);
    return message.expectsReply ? { ...shown, text: `${shown.text}\nIt asks for an answer: runpane reply ${event.id} '…'` } : shown;
  }

  private settle(messages: readonly StoredMessage[]): void {
    if (messages.length === 0) return;
    for (const { number, receiver } of messages) {
      this.store.markDelivered(number, this.now(), null);
      this.handed.delete(number);
      if (receiver.sessionId) this.forget(receiver.sessionId);
    }
    this.changed();
  }
}

function movedBackError(): PaneError {
  return new PaneError('ERR_EVENTS_MOVED_BACK', 'This Session is back on its earlier Pane commands. Nothing was changed.', 'Read AGENTS.md in this folder again and use the commands it gives.');
}

/** With `--json`, since `messages show` otherwise prints a message's first line only. */
function shortened(event: SessionEvent): SessionEvent {
  const { id, kind, text } = event;
  const cut = (words: string, end = '') => ({ ...event, text: `${words}… (cut; all of it: runpane messages show ${id} --json)${end}` });
  // A close has `(by you)` before its reason.
  const end = kind !== 'answer' ? undefined : text.startsWith('closed: ') ? ' (by you)' : PERSON_END.exec(text)?.[0];
  if (end === undefined) return text.length > MAX_TEXT ? cut(text.slice(0, MAX_TEXT)) : event;
  let fitted = event;
  for (let keep = text.length - end.length; printedBytes(fitted) > MAX_BYTES; keep = Math.floor(keep * 0.9)) fitted = cut(text.slice(0, keep), end);
  return fitted;
}

/** At least what an event takes as text, where each line break becomes five bytes, and as `--json`, where it becomes two. */
function printedBytes(event: SessionEvent): number {
  return Buffer.byteLength(JSON.stringify([[event]], null, 2)) + 3 * (event.text.match(/[\n\r\u2028\u2029]/gu)?.length ?? 0);
}

function kindOf({ operationId }: StoredMessage): SessionEventKind {
  // SAFETY: only `record` queues a message that is not a reply, with its kind after the prefix.
  return (operationId?.slice(PREFIX.length).split(':')[0] ?? 'report') as SessionEventKind;
}
