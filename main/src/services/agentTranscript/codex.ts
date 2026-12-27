import { getCodexHomeDir } from '../../utils/env';
import { promises as fs } from 'fs';
import path from 'path';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { decodeJsonLine, listDir, textContent, timestampMs, type TranscriptEntry } from './tail';

// Codex 0.15x writes one rollout per thread at
// `~/.codex/sessions/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl`. The
// first line is `session_meta` with the thread's `cwd`. A taken turn is a
// `response_item` user message (`input_text` blocks), plus an `event_msg`
// (`user_message`, or `item_completed` with a `UserMessage` in newer builds).
// A message sent while Codex works is not written until Codex takes it, so a
// queued message only shows on screen.

/** Day directories always searched for a rollout Pane has no thread id for: a chat resumed by hand is older than its tab. */
const RECENT_DAY_DIRS = 3;
/** Day directories searched for a known thread id (a resumed thread keeps its original rollout). */
const MAX_DAY_DIRS = 400;
const META_READ_BYTES = 64 * 1024;

interface RolloutChat {
  cwd: string;
  /** When Codex opened the chat. The file appears with the first message, which can be much later. */
  startedMs: number;
}

/** A Codex tab of a folder, open or closed. */
export interface CodexTab {
  threadId?: string;
  createdMs: number;
  closedMs?: number;
}

const rolloutChats = new Map<string, RolloutChat | null>();

function codexSessionsRoot(): string {
  return path.join(getCodexHomeDir(), 'sessions');
}

const userContent = textContent('input_text');
const assistantContent = textContent('output_text');

const codexLine = boundary.object({
  type: boundary.string,
  timestamp: boundary.optional(boundary.string),
  payload: boundary.union(
    boundary.object({
      type: boundary.literal('message'),
      role: boundary.string,
      id: boundary.optional(boundary.string),
      content: boundary.json,
    }),
    boundary.object({ type: boundary.literal('user_message'), message: boundary.string }),
    boundary.object({ type: boundary.string }),
  ),
});

/** Context Codex sends as user messages (AGENTS.md, `<environment_context>` and the like), not typed turns. */
function isInjectedContext(text: string): boolean {
  return /^<[a-z_]+[\s>]/iu.test(text) || text.startsWith('# AGENTS.md');
}

export function parseCodexLine(line: string): TranscriptEntry | undefined {
  const row = decodeJsonLine(line, codexLine);
  if (!row) return undefined;
  const at = timestampMs(row.timestamp);
  const { payload } = row;

  if (row.type === 'response_item' && payload.type === 'message' && 'role' in payload) {
    if (payload.role === 'user') {
      const text = decodeOptionalBoundary(payload.content, userContent);
      if (!text) return undefined;
      return { kind: isInjectedContext(text) ? 'boundary' : 'user', text, timestampMs: at };
    }
    if (payload.role === 'assistant') {
      const text = decodeOptionalBoundary(payload.content, assistantContent);
      return text ? { kind: 'assistant', text, timestampMs: at, messageId: payload.id } : undefined;
    }
    return undefined;
  }

  // function_call, custom_tool_call, local_shell_call, web_search_call: never their outputs.
  if (row.type === 'response_item' && payload.type.endsWith('_call')) {
    return { kind: 'tool', text: '', timestampMs: at };
  }

  if (row.type === 'event_msg' && payload.type === 'turn_aborted') {
    return { kind: 'interrupted', text: '', timestampMs: at, cutOff: true };
  }

  if (row.type === 'event_msg' && payload.type === 'user_message' && 'message' in payload) {
    return { kind: 'user', text: payload.message, timestampMs: at };
  }
  return undefined;
}

async function listDirsNewestFirst(dir: string): Promise<string[]> {
  return (await listDir(dir)).filter(name => /^\d+$/u.test(name)).sort().reverse();
}

/** Day directories under the sessions root, newest first: up to `limit`, and past the recent ones only those since `sinceMs`. */
async function dayDirs(limit: number, sinceMs = 0): Promise<string[]> {
  // Codex names a day by local time, which can be another zone's here (WSL, a moved laptop).
  const oldest = sinceMs - 48 * 60 * 60_000;
  const root = codexSessionsRoot();
  const days: string[] = [];
  for (const year of await listDirsNewestFirst(root)) {
    for (const month of await listDirsNewestFirst(path.join(root, year))) {
      for (const day of await listDirsNewestFirst(path.join(root, year, month))) {
        if (days.length >= limit || (days.length >= RECENT_DAY_DIRS && Date.parse(`${year}-${month}-${day}T00:00:00Z`) < oldest)) return days;
        days.push(path.join(root, year, month, day));
      }
    }
  }
  return days;
}

async function rolloutsIn(dir: string): Promise<string[]> {
  const names = await listDir(dir);
  return names.filter(name => name.startsWith('rollout-') && name.endsWith('.jsonl')).map(name => path.join(dir, name));
}

async function readHead(file: string): Promise<string> {
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(META_READ_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

/**
 * Sub-agent threads and runs nobody typed in, such as `codex exec` (`sessionImport/sources/codex.ts` skips the same ones),
 * and the conversations of Pane's chat tabs: one that was cleared would count as some terminal tab's.
 */
const NOT_A_TABS_CHAT = /"parent_thread_id":"|"originator":"(?:codex_exec|pane|@agentclientprotocol\/codex-acp)"|"source":(?:"(?:exec|mcp|internal|subagent)"|\{"(?:subagent|internal)")/u;

/** The rollout's folder and start, or null when it is no terminal tab's chat (a sub-agent thread, a `codex exec` run, a chat tab's) or can't be read. */
async function rolloutChat(file: string): Promise<RolloutChat | null> {
  const cached = rolloutChats.get(file);
  if (cached !== undefined) return cached;
  let chat: RolloutChat | null = null;
  try {
    const [head] = (await readHead(file)).split('\n', 1);
    // Just created, its first line not written yet: read again next time.
    if (head === '') return null;
    // session_meta can exceed the read (it carries the base instructions),
    // so pull its fields out of the head rather than parse the whole line.
    const isMeta = head.startsWith('{') && head.slice(0, 200).includes('"session_meta"');
    const match = isMeta ? head.match(/"cwd":("(?:[^"\\]|\\.)*")/u) : null;
    if (match && !NOT_A_TABS_CHAT.test(head)) {
      const cwd = decodeOptionalBoundary(JSON.parse(match[1]), boundary.string);
      // The payload's time is when the chat was opened, the line's own when it was written: with the first message.
      const opened = head.match(/"payload":\{.*?"timestamp":"([^"]+)"/u) ?? head.match(/"timestamp":"([^"]+)"/u);
      const startedMs = timestampMs(opened?.[1]) ?? 0;
      if (cwd) chat = { cwd, startedMs };
    }
  } catch {
    chat = null;
  }
  if (rolloutChats.size > 20_000) rolloutChats.clear();
  rolloutChats.set(file, chat);
  return chat;
}

async function canonicalPath(file: string): Promise<string> {
  try {
    return await fs.realpath(file);
  } catch {
    return path.resolve(file);
  }
}

/** How soon after its tab opened a Codex opens its first chat, slow starts and update questions included. */
const FIRST_CHAT_WINDOW_MS = 3 * 60_000;

/** Chats that may be this tab's or another's: `files` are those, all begun since the tab opened. */
export class UnsureChatsError extends Error {
  constructor(readonly files: readonly string[]) {
    super('more than one Codex tab was open in this folder when a chat started, and Pane can\'t tell which one is this tab\'s');
  }
}

/**
 * The chats that are surely `tab`'s when other Codex tabs share its folder. Nothing in a rollout names its tab, so
 * each chat, oldest first, goes to the only tab open when it started, or to the only one still without a chat if that
 * tab had just opened: one left at its empty input box says nothing about a chat another tab starts with `/new`.
 * A chat that more than one tab may own is nobody's, and throws when `tab` is one of them.
 */
function chatsOfTab<Chat extends { file: string; startedMs: number }>(chats: readonly Chat[], tab: CodexTab, others: readonly CodexTab[]): Chat[] {
  const mine = { ...tab, chats: 0 };
  const tabs = [mine, ...others.map(other => ({ ...other, chats: other.threadId ? 1 : 0 }))];
  const found: Chat[] = [];
  const unsure: string[] = [];
  for (const chat of [...chats].sort((a, b) => a.startedMs - b.startedMs)) {
    const open = tabs.filter(candidate => candidate.createdMs <= chat.startedMs && chat.startedMs <= (candidate.closedMs ?? Infinity));
    const waiting = open.filter(candidate => candidate.chats === 0);
    const owners = waiting.some(candidate => chat.startedMs - candidate.createdMs <= FIRST_CHAT_WINDOW_MS) ? waiting : open;
    if (owners.length === 1) owners[0].chats += 1;
    if (!owners.includes(mine)) continue;
    if (owners.length === 1) found.push(chat);
    else unsure.push(chat.file);
  }
  if (unsure.length > 0) throw new UnsureChatsError(unsure);
  return found;
}

/**
 * A Codex tab's chat: the thread's own rollout when Pane knows its id, else the chats of `cwd` that are the
 * tab's, the one written last first (`/new`, or Codex started again, leaves a tab with several).
 */
export async function codexTranscriptFiles(cwd: string, threadId: string | undefined, tabCreatedMs: number, otherTabs: readonly CodexTab[] = []): Promise<string[]> {
  if (threadId) {
    for (const dir of await dayDirs(MAX_DAY_DIRS)) {
      const file = (await rolloutsIn(dir)).find(candidate => candidate.endsWith(`-${threadId}.jsonl`));
      if (file) return [file];
    }
    return [];
  }

  const target = await canonicalPath(cwd);
  // Thousands of chats share a few folders: ask the disk once for each folder.
  const folders = new Map<string, boolean>([[cwd, true]]);
  const isTabsFolder = async (folder: string): Promise<boolean> => {
    const same = folders.get(folder) ?? await canonicalPath(folder) === target;
    folders.set(folder, same);
    return same;
  };
  const oldestTabMs = Math.min(tabCreatedMs, ...otherTabs.map(tab => tab.createdMs));
  const known = otherTabs.flatMap(tab => tab.threadId ? [`-${tab.threadId}.jsonl`] : []);
  const chats: Array<{ file: string; startedMs: number; writtenMs: number }> = [];
  for (const dir of await dayDirs(MAX_DAY_DIRS, oldestTabMs)) {
    for (const file of await rolloutsIn(dir)) {
      if (known.some(ending => file.endsWith(ending))) continue;
      const chat = await rolloutChat(file);
      if (!chat || !await isTabsFolder(chat.cwd)) continue;
      const stats = await fs.stat(file).catch(() => undefined);
      if (stats) chats.push({ file, startedMs: chat.startedMs, writtenMs: stats.mtimeMs });
    }
  }
  const own = otherTabs.length > 0 ? chatsOfTab(chats, { createdMs: tabCreatedMs }, otherTabs) : chats;
  return own.filter(chat => chat.writtenMs >= tabCreatedMs).sort((a, b) => b.writtenMs - a.writtenMs).map(chat => chat.file);
}
