import type { ApprovalLineSaid, PaneApprovalLine } from '@shared/notifyTabLines';
import { responseText } from '@shared/chatTabMarkdown';
import { isEventsNotice, newsText } from '@shared/paneNotice';
import { messageTime, stoppedText, turnDisplay, workerNotes, type ChatTurn, type ChatWorkerLine, type WorkerNote, type PlanEntry, type StepGroup, type TurnItem } from '@shared/chatTabPresentation';
import type { AgentChatMessage } from '@shared/types/agentChat';
import type { NotifyItem } from '@shared/types/notify';
import type { SessionFile } from '@shared/types/sessionFiles';
import type { JsonValue } from '@shared/validation/boundaryDecoder';

/** One row of the phone's chat list. Rows are flat so Legend List can recycle and window them. */
export type ChatRow =
  /** `sending`: on its way to the computer. */
  | { key: string; kind: 'user'; message: AgentChatMessage; at?: string; sending?: boolean }
  /** Pane's own line about an approval (`answer: … (by you)`), typed into the tab: not the person's message. `said`: its parts, else it shows as typed. */
  | { key: string; kind: 'pane'; text: string; said?: ApprovalLineSaid }
  /** Pane's notice to the agent that events wait, in words for the person. */
  | { key: string; kind: 'news'; text: string }
  /** `copy`: what Copy takes, the whole reply once its turn has ended (D-140, D-182). */
  | { key: string; kind: 'text'; text: string; copy: string }
  | { key: string; kind: 'thought'; text: string }
  | { key: string; kind: 'image'; mimeType: string; data: string }
  | { key: string; kind: 'steps'; group: StepGroup; open: boolean }
  /** `waiting`: the running step waits on an approval. */
  | { key: string; kind: 'fold'; turnId: string; summary: string; open: boolean; running: boolean; waiting: boolean; expandable: boolean }
  | { key: string; kind: 'plan'; entries: PlanEntry[] }
  | { key: string; kind: 'content'; content: JsonValue }
  | { key: string; kind: 'stopped'; text: string }
  | { key: string; kind: 'worker'; note: WorkerNote }
  /** When the latest turn finished, with no activity row to say it (D-202). */
  | { key: string; kind: 'time'; short: string; full: string }
  /** A fenced block in a language the screen draws itself. */
  | { key: string; kind: 'block'; language: string; content: string }
  /** A person's message the screen shows as a short notice instead ("You pressed Start"). */
  | { key: string; kind: 'notice'; text: string }
  /** An approval of the Session, where it was asked. */
  | { key: string; kind: 'approval'; item: NotifyItem }
  /** Files added to the Session during one turn: the newest few, oldest first, and how many `more` the Files tab has from it. */
  | { key: string; kind: 'files'; files: readonly SessionFile[]; more: number };

export interface ChatRowOptions {
  /** The turns opened, by ID, and the steps, by row key. */
  open: ReadonlySet<string>;
  workers?: readonly ChatWorkerLine[];
  /** Tool call ids with an approval pending: the fold row says "Waiting for you". */
  waiting?: ReadonlySet<string>;
  now?: Date;
  locale?: string;
  /** Fenced-block languages that become `block` rows instead of code. */
  blocks?: ReadonlySet<string>;
  /** The last message, when the computer doesn't have it yet. */
  sending?: AgentChatMessage;
  /** A person's text as a notice, '' to hide it, or undefined to keep it a message. */
  notice?: (text: string) => string | undefined;
  /** The agent's name, for Pane's notices to it. */
  agent?: string;
  /** A message as Pane's own line about an approval, when its record vouches for it. */
  paneLine?: (text: string) => PaneApprovalLine | undefined;
  /** The Session's approvals, oldest first, each shown after the turn it was asked in. */
  approvals?: readonly NotifyItem[];
  /** The Session's files. Those with a time show after the turn they were added in. */
  files?: readonly SessionFile[];
  /** The transcript starts past the conversation's beginning: approvals from before it wait for it. */
  hasEarlier?: boolean;
}

export type TextSegment = { kind: 'text'; text: string } | { kind: 'block'; language: string; content: string };

const FENCE = /^```([\w-]+)[^\n]*\n([\s\S]*?)^```[ \t]*$/gm;

/** Splits a message's text around fenced blocks in `languages`; every other fence stays in the text. */
export function splitFencedBlocks(text: string, languages: ReadonlySet<string>): TextSegment[] {
  if (languages.size === 0) return [{ kind: 'text', text }];
  const segments: TextSegment[] = [];
  let from = 0;
  for (const match of text.matchAll(FENCE)) {
    const language = match[1];
    if (!languages.has(language)) continue;
    const before = text.slice(from, match.index).trim();
    if (before) segments.push({ kind: 'text', text: before });
    segments.push({ kind: 'block', language, content: match[2] });
    from = match.index + match[0].length;
  }
  const rest = text.slice(from).trim();
  if (rest || segments.length === 0) segments.push({ kind: 'text', text: from === 0 ? text : rest });
  return segments;
}

/** The newest reply that is finished and says something: what Copy last reply copies. */
export function lastReply(turns: readonly ChatTurn[]): string | undefined {
  return turns.filter(turn => !turn.running).map(responseText).findLast(Boolean);
}

function userText(message: AgentChatMessage): string | undefined {
  return message.parts.length === 1 && message.parts[0].type === 'text' ? message.parts[0].text : undefined;
}

/** What a turn's rows depend on besides the turn itself; equal inputs hand back the same rows, so memoized rows skip them. */
interface TurnRowsSource { inputs: unknown[]; rows: ChatRow[] }
const builtRows = new WeakMap<ChatTurn, TurnRowsSource>();

function cachedTurnRows(turn: ChatTurn, latest: boolean, options: ChatRowOptions): ChatRow[] {
  // `waiting` only changes what a running turn says.
  const waiting = turn.running ? [...options.waiting ?? []].join('\n') : '';
  // Only an open turn shows steps to open.
  const inputs = [latest, options.open.has(turn.id) && options.open, waiting, [...options.blocks ?? []].join('\n'), options.notice, options.paneLine, options.agent, options.now?.getTime(), options.locale, turn.user === options.sending];
  const before = builtRows.get(turn);
  if (before && before.inputs.every((input, index) => input === inputs[index])) return before.rows;
  const rows = turnRows(turn, latest, options);
  builtRows.set(turn, { inputs, rows });
  return rows;
}

const newsRow = (key: string, { agent = 'the agent' }: ChatRowOptions): ChatRow => ({ key, kind: 'news', text: newsText(agent) });

/** The person's row, or Pane's own line about an approval in its place. */
function paneRow(key: string, text: string | undefined, options: ChatRowOptions): ChatRow | undefined {
  const line = text === undefined ? undefined : options.paneLine?.(text);
  return line && text !== undefined ? { key, kind: 'pane', text: text.trim(), said: line.said } : undefined;
}

function turnRows(turn: ChatTurn, latest: boolean, options: ChatRowOptions): ChatRow[] {
  const rows: ChatRow[] = [];
  // D-202: a tap on the person's own message shows its full time.
  if (turn.user) {
    const text = userText(turn.user);
    const notice = text === undefined ? undefined : options.notice?.(text);
    const pane = paneRow(`${turn.id}:user`, text, options);
    // An empty notice hides the line: Pane's own wake-ups for the agent show nothing.
    if (notice) rows.push({ key: `${turn.id}:notice`, kind: 'notice', text: notice });
    else if (isEventsNotice(turn.user)) rows.push(newsRow(`${turn.id}:user`, options));
    else if (pane) rows.push(pane);
    else if (notice === undefined) rows.push({ key: `${turn.id}:user`, kind: 'user', message: turn.user, at: messageTime(turn.startedAt, options.now, options.locale)?.full, ...(turn.user === options.sending ? { sending: true } : null) });
  }
  const { before, after, activity, fold, ended } = turnDisplay(turn, { latest, waiting: options.waiting, now: options.now, locale: options.locale });
  // One reply can be several rows: Copy on any of them takes all of it, or that row's text while more is coming.
  const response = turn.running ? '' : responseText(turn);
  const pushItem = (item: TurnItem) => {
    if (item.type === 'text' && options.blocks?.size) {
      const segments = splitFencedBlocks(item.text, options.blocks);
      segments.forEach((segment, index) => {
        const key = segments.length === 1 ? item.id : `${item.id}:${index}`;
        rows.push(segment.kind === 'text' ? { key, kind: 'text', text: segment.text, copy: response || segment.text } : { key, kind: 'block', language: segment.language, content: segment.content });
      });
    } else if (item.type === 'text') rows.push({ key: item.id, kind: 'text', text: item.text, copy: response || item.text });
    else if (item.type === 'image') rows.push({ key: item.id, kind: 'image', mimeType: item.mimeType, data: item.data });
    else if (item.type === 'user') {
      if (isEventsNotice(item.message)) rows.push(newsRow(item.id, options));
      else rows.push(paneRow(item.id, userText(item.message), options) ?? { key: item.id, kind: 'user', message: item.message });
    }
  };
  before.forEach(pushItem);
  if (fold) {
    const open = options.open.has(turn.id);
    rows.push({ key: `${turn.id}:fold`, kind: 'fold', turnId: turn.id, summary: fold.label, open, running: turn.running, waiting: fold.waiting, expandable: activity.length > 0 });
    if (open) for (const item of activity) {
      if (item.type === 'steps') for (const group of item.groups) {
        const key = `${item.id}:${group.id}`;
        rows.push({ key, kind: 'steps', group, open: options.open.has(key) });
      }
      else if (item.type === 'thought') rows.push({ key: item.id, kind: 'thought', text: item.text });
      else if (item.type === 'plan') rows.push({ key: item.id, kind: 'plan', entries: item.entries });
      else if (item.type === 'content') rows.push({ key: item.id, kind: 'content', content: item.content });
    }
  }
  after.forEach(pushItem);
  if (latest && !turn.running && !activity.length && ended) rows.push({ key: `${turn.id}:time`, kind: 'time', short: ended.short, full: ended.full });
  const stopped = stoppedText(turn);
  if (stopped) rows.push({ key: `${turn.id}:stopped`, kind: 'stopped', text: stopped });
  return rows;
}

/** An approval keeps its row until the approval itself changes, so its memoized card skips the rest. */
const approvalRows = new WeakMap<NotifyItem, ChatRow>();

function approvalRow(item: NotifyItem): ChatRow {
  let row = approvalRows.get(item);
  if (!row) approvalRows.set(item, row = { key: `approval:${item.id}`, kind: 'approval', item });
  return row;
}

const turnStarts = (turns: readonly ChatTurn[]) => turns.map(turn => Date.parse(turn.startedAt ?? turn.divider?.at ?? ''));

/** The file cards one turn shows: the rest are a tap away in the Files tab, so a hundred never bury the conversation. */
const FILES_SHOWN = 2;

/** A turn's files keep their row until they change, so their memoized cards skip the rest. */
const filesRows = new WeakMap<SessionFile, Extract<ChatRow, { kind: 'files' }>>();

function filesRow(turn: ChatTurn, newestFirst: readonly SessionFile[]): ChatRow {
  const files = newestFirst.slice(0, FILES_SHOWN).reverse();
  const more = newestFirst.length - files.length;
  const before = filesRows.get(files[0]);
  const key = `${turn.id}:files`;
  if (before && before.key === key && before.more === more && before.files.length === files.length && before.files.every((file, index) => file === files[index])) return before;
  const row = { key, kind: 'files' as const, files, more };
  filesRows.set(files[0], row);
  return row;
}

/**
 * Where the Session's files go, by the rule approvals follow: after the last turn begun when each
 * was added. A chat that says no times shows none, since every file would pile up at its end.
 */
function placeFiles(turns: readonly ChatTurn[], files: readonly SessionFile[]): ChatRow[][] {
  const starts = turnStarts(turns);
  if (starts.every(Number.isNaN)) return [];
  const placed = new Map<number, SessionFile[]>();
  for (const file of files) {
    const { addedAt } = file;
    if (addedAt === undefined) continue;
    const at = starts.findLastIndex(start => start <= addedAt);
    // From before this conversation, or before the part of it that is loaded.
    if (at < 0) continue;
    placed.set(at, [...(placed.get(at) ?? []), file]);
  }
  return turns.map((turn, index) => {
    const added = placed.get(index);
    return added ? [filesRow(turn, added.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0)))] : [];
  });
}

/**
 * Where each approval goes: `[0]` before the first turn, `[n + 1]` after turn n, the last one begun
 * when it was asked. Turns an agent replayed without a time say nothing, so with none timed they
 * all go at the end; what is answered stays above a reply still coming in (one so long that its
 * start isn't loaded). One asked before the loaded turns is left out until they are loaded.
 */
function placeApprovals(turns: readonly ChatTurn[], approvals: readonly NotifyItem[], hasEarlier: boolean): ChatRow[][] {
  const placed: ChatRow[][] = Array.from({ length: turns.length + 1 }, () => []);
  if (approvals.length === 0) return placed;
  const starts = turnStarts(turns);
  const timed = starts.some(start => !Number.isNaN(start));
  const replying = turns.at(-1)?.running ?? false;
  for (const item of approvals) {
    const untimedAt = replying && item.state !== 'waiting' ? turns.length - 1 : turns.length;
    const at = timed ? starts.findLastIndex(start => start <= item.createdAt) + 1 : untimedAt;
    if (at > 0 || !hasEarlier || !timed) placed[at].push(approvalRow(item));
  }
  return placed;
}

/**
 * The conversation as rows (D-192): the agent's text, with each turn's activity
 * folded into one row that `open` expands. While a turn runs the row says what it's
 * doing now. A Session's workers appear only when the latest turn has news of them
 * (D-201): one line each for a worker that finished, reported or is asking.
 * A turn that comes back as the same object, with the same options, keeps the same
 * row objects, so memoized rows skip it while the latest turn streams.
 */
export function chatRows(turns: readonly ChatTurn[], options: ChatRowOptions): ChatRow[] {
  const placed = placeApprovals(turns, options.approvals ?? [], options.hasEarlier ?? false);
  const files = placeFiles(turns, options.files ?? []);
  const rows = [...placed[0], ...turns.flatMap((turn, index) => [...cachedTurnRows(turn, index === turns.length - 1, options), ...(files[index] ?? []), ...placed[index + 1]])];
  for (const note of workerNotes(turns, options.workers ?? [])) rows.push({ key: `worker:${note.worker.paneId}`, kind: 'worker', note });
  return rows;
}

/** What a row can do: offline the chat stays readable and folds open, but a file can't be fetched and no spinner claims work goes on. */
export function whileLive<T extends { offline?: boolean; onOpenFile?: unknown }>(live: boolean, actions: T): T {
  return live ? actions : { ...actions, offline: true, onOpenFile: undefined };
}
