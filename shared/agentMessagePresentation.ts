import type { PaneApprovalLine } from './notifyTabLines';
import { parseMessageRef, type AgentMessageRecord } from './types/agentMessages';

/**
 * How a chat draws a message Pane or another agent typed into a tab (T-105, D-1): as a card with
 * its sender, not as the person's own 'You' bubble. The text is all a chat history keeps, so the
 * sender comes from the lines Pane adds (docs/AGENT_MESSAGES.md, main/src/services/todos/todoMessages.ts):
 * the `[From …]` prefix, the `Reply with runpane reply M-n` line, and the `reply: M-n → "…"` line.
 * The message's record (`agentMessages.forPanel`) adds its state and reply when the app has it.
 */

/** Who sent a message, as a card's header shows it. */
export interface ChatSender {
  /** "Omni Chat", "T-104 worker", "Pane", "Autopilot". */
  name: string;
  /** What it is: "Session orchestrator", "To-dos", "via To-dos T-4", "agent"; empty when the name says it. */
  kind: string;
  /** Pane's own senders draw an icon instead of initials. */
  system?: 'todos' | 'autopilot';
}

/**
 * What a line with an id carries for checking it against its record: `sent`, the text before Pane's
 * reply line (what the sender wrote, as the record keeps it), and `claimed`, a `[From …]` it opens with.
 */
interface Routed { ref?: string; sent?: string; claimed?: string }

export type ChatAgentLine =
  /** A message from another agent, Pane's To-dos or Autopilot: a sender card. `ref` when it can be replied to. */
  | ({ type: 'message'; sender: ChatSender; body: string } & Routed)
  /** The person's own words, delivered by Autopilot or To-dos: stays the 'You' bubble, with "You, via …". */
  | ({ type: 'relayed'; via: string; body: string } & Routed)
  /** A reply to a message this tab sent (`reply: M-12 → "…"`). */
  | { type: 'reply'; replyTo: string; ref: string; body: string; sender: ChatSender }
  /** A line naming M-n that the loaded records can't vouch for: shown as typed, credited to nobody. */
  | { type: 'unverified'; ref: string }
  /** Pane's own line about an approval (`answer: Q-4 → … (by you)`), vouched for by its record: a system line (T-133). */
  | ({ type: 'pane' } & PaneApprovalLine);

const ROUTE_HEAD = /(?:Reply with|No reply is needed;) runpane reply (M-[0-9]+) "…":? (?:it )?reaches /u;
/** Follows the sender's name where no reply is needed. It stands inside the name's place in the line, so a Pane from before it still reads the line. */
export const ONLY_TO_ANSWER = ' (only for an answer or a problem, never to confirm or say thanks)';
export const WORKER_REPLY_HINT = ' If your runpane report answers this message, reply with one line like "Done; see my report."';
const ROUTE_END = /, who never sees your own chat\.\s*$/u;
const REPLY_HEAD = /^reply: (M-[0-9]+) → "/u;
const REPLY_FROM = '" (from ';
const REPLY_END = /\) \[(M-[0-9]+)(?:; answer it with runpane reply M-[0-9]+ "…")?\](?: — if a waiting command already returned this reply, act on it once\.)?\s*$/u;
/** The last line of a message from another computer (otherComputerSender.ts in main). */
const OTHER_COMPUTER = /^An agent wrote this, not the person: (.+) on another computer, (.+?)\. (?:If it asks for an answer, reply with |This computer can't reach )/u;
const FROM_PREFIX = /^\[From ([^\]\n]+)\][ \t]*\n?/u;
const SESSION_ORCHESTRATOR = /^the "(.+)" Session orchestrator$/u;
const IN_SESSION_OPEN = ' (in the "';
const IN_SESSION_CLOSE = '" Session)';
const LINE_BREAK = /[\n\r\u2028\u2029]/u;
const VIA_TODOS = /^(.+), via (To-dos T-[0-9]+)$/u;
const ASKED_BY_ORCHESTRATOR = /^(To-dos T-[0-9]+), asked by its orchestrator$/u;

/**
 * `Worker (in the "Omni Chat" Session)` as its Pane and Session, both on one line; a Pane's name
 * can hold the same words, so the Session starts at the last `(in the "`. These three readers work
 * from the ends of the text, where one pattern for the whole of it retries from every character
 * and takes seconds on a long pasted line.
 */
function paneInSession(name: string): { pane: string; session: string } | undefined {
  if (!name.endsWith(IN_SESSION_CLOSE) || LINE_BREAK.test(name)) return undefined;
  const sessionEnd = name.length - IN_SESSION_CLOSE.length;
  const open = name.lastIndexOf(IN_SESSION_OPEN, sessionEnd - IN_SESSION_OPEN.length - 1);
  return open < 1 ? undefined : { pane: name.slice(0, open), session: name.slice(open + IN_SESSION_OPEN.length, sessionEnd) };
}

/**
 * Pane's last line on a message, `Reply with runpane reply M-12 "…": it reaches <sender>, who never
 * sees your own chat.` (or `No reply is needed; runpane reply M-12 "…" reaches <sender> (only for …), …`): where it starts (the blank lines before it included), its id and its sender.
 */
function replyRoute(text: string): { index: number; ref: string; name: string } | undefined {
  const trimmed = text.trimEnd();
  const end = ROUTE_END.exec(trimmed.endsWith(WORKER_REPLY_HINT) ? trimmed.slice(0, -WORKER_REPLY_HINT.length) : trimmed);
  if (!end) return undefined;
  const lineStart = text.lastIndexOf('\n', end.index - 1) + 1;
  const head = ROUTE_HEAD.exec(text.slice(lineStart, end.index));
  const nameStart = head ? lineStart + head.index + head[0].length : end.index;
  if (!head || nameStart === end.index) return undefined;
  let index = lineStart + head.index;
  while (text[index - 1] === '\n') index -= 1;
  const name = text.slice(nameStart, end.index);
  return { index, ref: head[1], name: name.endsWith(ONLY_TO_ANSWER) ? name.slice(0, -ONLY_TO_ANSWER.length) : name };
}

/** The name Pane gives a tab (agentMessageHost: `the "Omni Chat" Session orchestrator`, `Worker (in the "Omni Chat" Session)`, a Pane's name) as a sender. */
export function senderOfName(name: string): ChatSender {
  const orchestrator = SESSION_ORCHESTRATOR.exec(name);
  if (orchestrator) return { name: orchestrator[1], kind: 'Session orchestrator' };
  const inSession = paneInSession(name);
  if (inSession) return { name: inSession.pane, kind: `in ${inSession.session}` };
  if (name === 'the person') return { name: 'You', kind: '' };
  return { name, kind: 'agent' };
}

/** The `[From …]` prefix's sender, or the person's words relayed; undefined for a prefix Pane doesn't write. */
function fromPrefix(inner: string): { sender: ChatSender } | { via: string } | undefined {
  if (inner === 'Pane, To-dos') return { sender: { name: 'Pane', kind: 'To-dos', system: 'todos' } };
  if (inner === 'Autopilot') return { sender: { name: 'Autopilot', kind: '', system: 'autopilot' } };
  const asked = ASKED_BY_ORCHESTRATOR.exec(inner);
  if (asked) return { sender: { name: asked[1], kind: 'asked by its orchestrator', system: 'todos' } };
  const via = VIA_TODOS.exec(inner) ?? /^(.+), via (Autopilot)$/u.exec(inner);
  if (via) return via[1] === 'the person' ? { via: via[2] } : { sender: { ...senderOfName(via[1]), kind: `via ${via[2]}` } };
  return undefined;
}

/**
 * A reply line's parts: `reply: M-12 → "<text>" (from <sender>) [M-13]`, or `[M-13; answer it with runpane reply M-13 "…"]`
 * when it asks for an answer (before 2.4.906, every reply).
 * The text can hold quotes and line breaks, so it runs to the last `" (from ` before the closing
 * bracket; the sender is on one line.
 */
function replyLineParts(text: string): { replyTo: string; body: string; from: string; ref: string } | undefined {
  const head = REPLY_HEAD.exec(text);
  const end = head && REPLY_END.exec(text);
  if (!head || !end) return undefined;
  // The sender is at least one character.
  const quote = text.lastIndexOf(REPLY_FROM, end.index - REPLY_FROM.length - 1);
  if (quote < head[0].length) return undefined;
  const from = text.slice(quote + REPLY_FROM.length, end.index);
  return from.includes('\n') ? undefined : { replyTo: head[1], body: text.slice(head[0].length, quote), from, ref: end[1] };
}

/**
 * Reads a message typed into a tab. Undefined for the person's own message (and anything Pane can't
 * tell apart from one), which keeps the 'You' bubble.
 */
export function classifyChatLine(text: string): ChatAgentLine | undefined {
  const lastLine = text.trimEnd().lastIndexOf('\n') + 1;
  const far = OTHER_COMPUTER.exec(text.slice(lastLine));
  if (far) {
    // No record here vouches for it: the other computer says who sent it.
    const { name, kind } = senderOfName(far[1]);
    return { type: 'message', sender: { name, kind: `${kind} on ${far[2]}, not verified by Pane` }, body: text.slice(0, lastLine).trim() };
  }
  const reply = replyLineParts(text);
  if (reply) return { type: 'reply', replyTo: reply.replyTo, body: reply.body, sender: senderOfName(reply.from), ref: reply.ref };
  const route = replyRoute(text);
  const rest = route ? text.slice(0, route.index) : text;
  const ref = route?.ref;
  const prefix = FROM_PREFIX.exec(rest);
  const from = prefix ? fromPrefix(prefix[1].trim()) : undefined;
  const body = (from && prefix ? rest.slice(prefix[0].length) : rest).trim();
  const routed: Routed = route ? { ref, sent: rest.trim(), claimed: prefix ? prefix[0].trim() : undefined } : {};
  if (from && 'via' in from) return { type: 'relayed', via: from.via, body, ...routed };
  if (from) return { type: 'message', sender: from.sender, body, ...routed };
  // A prefix Pane doesn't write (an agent's own "[From the "Omni Chat" Session orchestrator]") counts only on a message with an id.
  if (route && prefix) return { type: 'message', sender: senderOfName(prefix[1].trim()), body: rest.slice(prefix[0].length).trim(), ...routed };
  if (route) return { type: 'message', sender: senderOfName(route.name), body, ...routed };
  return undefined;
}

/** A tab's message records, as the chat reads them; `available` false where the app has none (the PWA, the phone). */
export interface ChatMessageRecords {
  available: boolean;
  panelId?: string;
  byRef: ReadonlyMap<string, AgentMessageRecord>;
  /** The records read cover M-n from this number up (0: all of them); an older id missing from them proves nothing. */
  coveredFrom?: number;
}

/**
 * The text alone doesn't prove who sent a message: the person can paste an agent's message, reply
 * line and all, or type `[From Autopilot]`. Where the app has the records, a line that names an id
 * counts only when that message reached this tab with this text, and its recorded sender wins over
 * any `[From …]` in the body: only Autopilot relays the person's words. Autopilot's lines always
 * carry an id, so one without is the person's. Pane's own To-dos lines have no record (Pane types
 * them as is) and stay read from their text. A reply line is the exception: Pane's typed line is where the
 * reply went, so it stands unless a loaded record says it went to another tab.
 */
export function checkedChatLine(line: ChatAgentLine | undefined, records: ChatMessageRecords): ChatAgentLine | undefined {
  if (!line || !records.available) return line;
  if (line.type === 'unverified' || line.type === 'pane') return line;
  if (line.type === 'reply') {
    // A reply line with no record here (a paste, or a Session orchestrator's new tab, whose replies' records
    // name the old tab) is shown as typed: nothing here says who sent it or which thread it belongs to.
    const reply = records.byRef.get(line.ref);
    if (!reply) return { type: 'unverified', ref: line.ref };
    const here = reply.receiver.panelId === records.panelId || reply.receiver.orchestrator;
    // A real reply line pasted with its quoted text edited is the person's message, not M-n.
    const same = sameText(line.body) === sameText(reply.text);
    return reply.kind === 'reply' && reply.replyTo === line.replyTo && here && same ? { ...line, sender: senderOfName(reply.sender.name) } : undefined;
  }
  if (!line.ref) return line.type === 'message' && line.sender.system === 'autopilot' ? undefined : line;
  const message = records.byRef.get(line.ref);
  // Older than the records read: it may well be an agent's, so it is shown as typed, not as the person's.
  if (!message && (parseMessageRef(line.ref) ?? 0) < (records.coveredFrom ?? 0)) return { type: 'unverified', ref: line.ref };
  if (message?.kind !== 'message' || message.receiver.panelId !== records.panelId) return undefined;
  // A real reply line pasted under other words is the person's message, not M-n.
  if (sameText(line.sent ?? '') !== sameText(message.text)) return undefined;
  // Autopilot's own Pane was named "Autopilot" (before Autopilot was removed); a sender merely named like it isn't.
  const byAutopilot = senderOfName(message.sender.name).name === 'Autopilot';
  // Pane never gives the person's relayed words an id (AGENT_MESSAGES.md), so a relay that has one is its sender's own text.
  const claimedSender = line.type === 'message' ? line.sender : undefined;
  const recorded = claimedSender?.system === 'autopilot' && byAutopilot ? claimedSender : senderOfName(message.sender.name);
  // An agent's own "[From …]" stays hidden when it names the recorded sender, and stays in the text when it doesn't.
  const truthful = claimedSender !== undefined && claimedSender.name === recorded.name;
  const body = line.claimed && !truthful ? `${line.claimed} ${line.body}` : line.body;
  return { type: 'message', sender: recorded, body, ref: line.ref };
}

/** The text as the record keeps it: line endings and the ends' whitespace aside, every character counts. */
const sameText = (text: string) => (text.includes('\r') ? text.replace(/\r\n?/gu, '\n') : text).trim();

/** The message a reply thread starts from: M-3 answers M-2, which answers M-1, gives M-1. */
export function threadRoot(ref: string, byRef: ReadonlyMap<string, AgentMessageRecord>): string {
  let current = ref;
  for (let hops = 0; hops < 50; hops += 1) {
    const parent = byRef.get(current)?.replyTo;
    if (!parent) return current;
    current = parent;
  }
  return current;
}

/** Every reply in a thread under its first message, depth first in the order they came (M-2, its reply M-3, …), each once. */
export function threadReplies(replies: readonly AgentMessageRecord[], byRef: ReadonlyMap<string, AgentMessageRecord>): AgentMessageRecord[] {
  const out: AgentMessageRecord[] = [];
  const seen = new Set<string>();
  const visit = (reply: AgentMessageRecord) => {
    if (seen.has(reply.ref)) return;
    seen.add(reply.ref);
    out.push(reply);
    for (const ref of reply.replies) { const child = byRef.get(ref); if (child) visit(child); }
  };
  replies.forEach(visit);
  return out;
}

/** The loaded chat's messages that carry a reply line: the candidates for cards a reply can point up to. */
export function routedTexts(texts: readonly string[]): string[] {
  return texts.filter(text => replyRoute(text) !== undefined);
}

/** The messages this tab received whose cards the loaded chat really shows: the same check a card passes. */
export function shownRefs(texts: readonly string[], records: ChatMessageRecords): ReadonlySet<string> {
  return new Set(texts.flatMap(text => {
    const line = checkedChatLine(classifyChatLine(text), records);
    return line?.type === 'message' && line.ref ? [line.ref] : [];
  }));
}

/** Up to two letters for an avatar: "Omni Chat" → "OC", "T-104 worker" → "TW", "Billing" → "BI". */
export function senderInitials(name: string): string {
  const words = name.split(/\s+/u).filter(word => /[\p{L}\p{N}]/u.test(word));
  const letters = words.length > 1 ? words.slice(0, 2).map(word => [...word][0]) : [...(words[0] ?? '·')].slice(0, 2);
  return letters.join('').toUpperCase();
}

/** A message's state as its card's pill says it. */
export type MessageStatus =
  | { state: 'waiting' }
  | { state: 'answered'; replies: AgentMessageRecord[] }
  | { state: 'sending' }
  | { state: 'undelivered'; reason: string };

/** Undefined for a reply nobody answered: a reply waits for nothing. */
export function messageStatus(record: AgentMessageRecord, byRef: ReadonlyMap<string, AgentMessageRecord>): MessageStatus | undefined {
  const replies = record.replies.flatMap(ref => byRef.get(ref) ?? []);
  if (record.state === 'answered' || replies.length > 0) return { state: 'answered', replies };
  if (record.kind === 'reply' && record.state !== 'undelivered') return undefined;
  if (record.state === 'sending') return { state: 'sending' };
  if (record.state === 'undelivered') return { state: 'undelivered', reason: record.undeliveredReason ?? 'it could not be delivered' };
  return { state: 'waiting' };
}

/** The window of time a turn covers, for placing the messages its agent sent. */
interface TurnSpan { id: string; startedAt?: string; endedAt?: string }

/**
 * When each turn started, in one pass. A turn without times (still running, or cut off before its
 * end marker) starts when the last dated turn before it ended; turns before any dated one start at -∞.
 * The result never decreases, so a message's turn is found by binary search.
 */
function turnStarts(turns: readonly TurnSpan[]): number[] {
  const time = (iso: string | undefined) => { const at = iso ? Date.parse(iso) : NaN; return Number.isNaN(at) ? undefined : at; };
  let known = Number.NEGATIVE_INFINITY;
  let previous = Number.NEGATIVE_INFINITY;
  return turns.map(turn => {
    // A dated turn keeps its own start, even when it overlaps the one before; only an undated one inherits.
    const start = Math.max(previous, time(turn.startedAt) ?? known);
    previous = start;
    known = Math.max(known, start, time(turn.endedAt) ?? start);
    return start;
  });
}

/**
 * The messages this tab sent, by the turn its agent sent them in: the latest turn that had started
 * when the message was made. A message older than every turn shown (its turn paged out) is left out.
 */
export function sentMessagesByTurn(turns: readonly TurnSpan[], records: readonly AgentMessageRecord[], panelId: string): ReadonlyMap<string, AgentMessageRecord[]> {
  const { folded } = retriedAttempts(records, panelId);
  const sent = records.filter(record => record.kind === 'message' && record.sender.panelId === panelId && !folded.has(record.ref))
    .sort((a, b) => a.number - b.number);
  const placed = new Map<string, AgentMessageRecord[]>();
  if (sent.length === 0 || turns.length === 0) return placed;
  const starts = turnStarts(turns);
  const firstDated = starts.find(start => start !== Number.NEGATIVE_INFINITY);
  for (const record of sent) {
    const made = Date.parse(record.createdAt);
    if (firstDated !== undefined && made < firstDated) continue;
    let low = 0;
    let high = starts.length - 1;
    let found = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (starts[middle] <= made) { found = middle; low = middle + 1; } else high = middle - 1;
    }
    if (found < 0) continue;
    const { id } = turns[found];
    const inTurn = placed.get(id);
    if (inTurn) inTurn.push(record);
    else placed.set(id, [record]);
  }
  return placed;
}

/**
 * A message between a Session's orchestrator and one of its own workers, seen from the orchestrator's
 * chat: its card starts collapsed to one line (T-133). The Session comes from the message's record
 * (each end's Session and whether it was the orchestrator when Pane sent it), never from the text.
 * Messages from other Sessions, Autopilot or Pane's To-dos (no record) stay open.
 */
export function ownWorkerExchange(record: AgentMessageRecord, panelId: string | undefined): boolean {
  const { sender, receiver } = record;
  if (!sender.sessionId || sender.sessionId !== receiver.sessionId) return false;
  // This chat's end: the sender when this tab sent it, else the receiver (a reply that followed the Session to a newer orchestrator tab).
  const here = panelId !== undefined && sender.panelId === panelId ? sender : receiver;
  const there = here === sender ? receiver : sender;
  return here.orchestrator && !there.orchestrator;
}

/** A stretch of the messages a turn sent: one message drawn by itself, or a group under one header. */
export interface SentRun {
  /** The first message's M-n when this is a group; the group is known by it. */
  group?: string;
  records: AgentMessageRecord[];
}

/**
 * A turn's sent messages, split for drawing (D-92): two or more messages in a row to this Session's own
 * workers are one group, with one header; anything else (one such message, or a card to another
 * Session) is drawn by itself, in the order sent.
 */
export function sentRuns(records: readonly AgentMessageRecord[], panelId: string | undefined): SentRun[] {
  const runs: SentRun[] = [];
  let own: AgentMessageRecord[] = [];
  const close = () => {
    if (own.length > 1) runs.push({ group: own[0].ref, records: own });
    else runs.push(...own.map(record => ({ records: [record] })));
    own = [];
  };
  for (const record of records) {
    if (ownWorkerExchange(record, panelId)) own.push(record);
    else { close(); runs.push({ records: [record] }); }
  }
  close();
  return runs;
}

/** The group a sent message is drawn in, if any: its first message's M-n. */
export function sentGroupOf(sentByTurn: ReadonlyMap<string, readonly AgentMessageRecord[]>, panelId: string | undefined, ref: string): string | undefined {
  for (const sent of sentByTurn.values()) {
    if (!sent.some(record => record.ref === ref)) continue;
    return sentRuns(sent, panelId).find(run => run.group && run.records.some(record => record.ref === ref))?.group;
  }
  return undefined;
}

/** What a group's header says: how many messages, to whom, and how many still need attention. */
export interface SentGroupSummary {
  messages: number;
  /** The receivers' short names, each once, in the order first written to. */
  agents: string[];
  undelivered: number;
  waiting: number;
  sending: number;
  answered: number;
}

export function sentGroupSummary(records: readonly AgentMessageRecord[], byRef: ReadonlyMap<string, AgentMessageRecord>): SentGroupSummary {
  const agents = new Map<string, string>();
  const summary: SentGroupSummary = { messages: records.length, agents: [], undelivered: 0, waiting: 0, sending: 0, answered: 0 };
  for (const record of records) {
    agents.set(record.receiver.panelId ?? record.receiver.name, senderOfName(record.receiver.name).name);
    const state = messageStatus(record, byRef)?.state;
    if (state === 'undelivered') summary.undelivered += 1;
    else if (state === 'waiting') summary.waiting += 1;
    else if (state === 'sending') summary.sending += 1;
    else if (state === 'answered') summary.answered += 1;
  }
  summary.agents = [...agents.values()];
  return summary;
}

export interface RetriedAttempts {
  folded: ReadonlySet<string>;
  attempts: ReadonlyMap<string, AgentMessageRecord[]>;
}

/**
 * Failed sends that this tab sent again (T-133): an undelivered message followed by a later message
 * from this tab to the same tab with the same text. `folded` holds the failed attempts, which get no
 * card of their own; `attempts` gives each retry the failed attempts before it, oldest first. A
 * failed message nobody sent again keeps its card.
 */
export function retriedAttempts(records: readonly AgentMessageRecord[], panelId: string): RetriedAttempts {
  const sent = records.filter(record => record.kind === 'message' && record.sender.panelId === panelId).sort((a, b) => a.number - b.number);
  // Each failed send's retry: the next message to the same tab with the same text, found from the end back.
  const retries = new Map<AgentMessageRecord, AgentMessageRecord>();
  const next = new Map<string, AgentMessageRecord>();
  const target = (record: AgentMessageRecord) => record.receiver.panelId ?? `name:${record.receiver.name}`;
  const failed = sent.filter(record => record.state === 'undelivered');
  const failedTo = new Set(failed.map(target));
  for (let index = sent.length - 1, left = failed.length; left > 0; index--) {
    const record = sent[index];
    const to = target(record);
    if (!failedTo.has(to)) continue;
    const key = `${to}\0${sameText(record.text)}`;
    if (record.state === 'undelivered') {
      left--;
      const retry = next.get(key);
      if (retry) retries.set(record, retry);
    }
    next.set(key, record);
  }
  const folded = new Set<string>();
  const attempts = new Map<string, AgentMessageRecord[]>();
  for (const record of sent) {
    const retry = retries.get(record);
    if (!retry) continue;
    folded.add(record.ref);
    // A chain (M-16 failed, M-17 failed, M-18 went) gathers under the last one.
    const earlier = attempts.get(record.ref) ?? [];
    earlier.push(record);
    attempts.set(retry.ref, earlier);
    attempts.delete(record.ref);
  }
  return { folded, attempts };
}
