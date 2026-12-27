import { getClaudeConfigDir } from '../../utils/env';
import { commandExecutor } from '../../utils/commandExecutor';
import type { WSLContext } from '../../utils/wslUtils';
import { promises as fs } from 'fs';
import path from 'path';
import { boundary, decodeOptionalBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { decodeJsonLine, listDir, textContent, timestampMs, type TranscriptEntry } from './tail';

// Claude Code 2.1 keeps one JSONL transcript per session at
// `~/.claude/projects/<cwd with every non-alphanumeric character as '-'>/<session id>.jsonl`.
// A taken turn is `{"type":"user","message":{"role":"user","content":"<text>"}}`
// (content may be text blocks; a paste is wrapped in `<pasted_content id=…>`).
// A message sent while Claude works is first
// `{"type":"queue-operation","operation":"enqueue","content":"<text>"}`, then a
// `user` entry once Claude takes it.

const MAX_PROJECT_DIR_NAME = 200;

function claudeProjectsRoot(): string {
  return path.join(getClaudeConfigDir(), 'projects');
}

/** The directory name Claude Code files a working directory's transcripts under. */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/gu, '-');
}

/** Check a saved ID across projects, or list only the Session's folder for
 * recovery. An inaccessible distro tells us nothing about a saved ID. */
export async function wslClaudeConversations(context: WSLContext, id?: string): Promise<string[] | undefined> {
  // Match the Session's login and interactive startup. Its .bashrc can set
  // CLAUDE_CONFIG_DIR and print a banner before the first transcript.
  const rc = path.posix.join(context.linuxPath, '.pane-runtime', 'bashrc');
  const query = [
    'root="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"',
    'printf "\\0pane\\0"',
    'if [[ -x "${root%/*}" && ! -e "$root" ]]; then exit 0; fi',
    id
      ? 'find "$root" -mindepth 2 -maxdepth 2 -type f -name "$2.jsonl" -size +0c -printf "%T@ %f\\0" -quit'
      : 'find "$root/$1" -maxdepth 1 -type f -size +0c -name "*.jsonl" -printf "%T@ %f\\0" | sort -zrn | head -z -n 2000',
  ].join('\n');
  try {
    const args = ['-lc', 'exec bash --rcfile "$0" -ic "$@"', rc, query, 'bash', claudeProjectDirName(context.linuxPath), id ?? ''];
    const { stdout } = await commandExecutor.execFileAsync('bash', args,
      { cwd: context.linuxPath, timeout: 5000, silent: true }, context);
    return stdout.split('\0pane\0')[1]?.split('\0').flatMap(row => /^\d+[.,]\d+ (.+)\.jsonl$/.exec(row)?.[1] ?? []);
  } catch {
    return undefined;
  }
}

const claudeLine = boundary.union(
  boundary.object({
    type: boundary.literal('queue-operation'),
    operation: boundary.string,
    content: boundary.optional(boundary.string),
    timestamp: boundary.optional(boundary.string),
  }),
  boundary.object({
    type: boundary.enumeration('user', 'assistant'),
    isSidechain: boundary.optional(boundary.boolean),
    isMeta: boundary.optional(boundary.boolean),
    // Claude's own text for a turn that failed (a usage limit, no connection).
    isApiErrorMessage: boundary.optional(boundary.boolean),
    // Background-task notifications are user entries too; newer builds say who wrote each.
    origin: boundary.optional(boundary.object({ kind: boundary.optional(boundary.string) })),
    timestamp: boundary.optional(boundary.string),
    message: boundary.object({
      id: boundary.optional(boundary.string),
      role: boundary.optional(boundary.string),
      content: boundary.json,
    }),
  }),
);

const messageText = textContent('text');
const contentBlocks = boundary.array(boundary.object({ type: boundary.string }));

/** Claude writes each block of a message as its own line; a tool call's line holds a `tool_use` block. */
function isToolUse(content: JsonValue): boolean {
  return decodeOptionalBoundary(content, contentBlocks)?.some(block => block.type === 'tool_use') ?? false;
}

// What Claude writes as a user entry when the person presses Esc; the turn before it was cut off.
const INTERRUPTED_TEXT = /^\[Request interrupted by user(?: for tool use)?\]$/u;

// Claude queues its own background-task notifications (`<task-notification>…`) like typed messages.
const INJECTED_TEXT = /^<[a-z_-]+[\s>]/iu;

export function parseClaudeLine(line: string): TranscriptEntry | undefined {
  const row = decodeJsonLine(line, claudeLine);
  if (!row) return undefined;

  if (row.type === 'queue-operation') {
    return row.operation === 'enqueue' && row.content && !INJECTED_TEXT.test(row.content)
      ? { kind: 'queued', text: row.content, timestampMs: timestampMs(row.timestamp) }
      : undefined;
  }

  if (row.isSidechain === true) return undefined;
  if (row.type === 'assistant' && isToolUse(row.message.content)) {
    return { kind: 'tool', text: '', timestampMs: timestampMs(row.timestamp), messageId: row.message.id };
  }
  const text = decodeOptionalBoundary(row.message.content, messageText);
  if (!text) return undefined;
  if (row.type === 'user') {
    const typed = row.message.role === 'user' && row.isMeta !== true && (row.origin?.kind ?? 'human') === 'human';
    // A prompt nobody typed (a background task's notification) still starts a turn.
    const entry: TranscriptEntry = { kind: typed ? 'user' : 'boundary', text, timestampMs: timestampMs(row.timestamp) };
    return INTERRUPTED_TEXT.test(text) ? { ...entry, cutOff: true } : entry;
  }
  const reply: TranscriptEntry = { kind: 'assistant', text, timestampMs: timestampMs(row.timestamp), messageId: row.message.id };
  return row.isApiErrorMessage === true ? { ...reply, cutOff: true } : reply;
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

async function projectDirs(cwd: string): Promise<string[]> {
  const root = claudeProjectsRoot();
  const names = new Set([claudeProjectDirName(cwd)]);
  try {
    names.add(claudeProjectDirName(await fs.realpath(cwd)));
  } catch {
    // A missing worktree still has its recorded name.
  }
  const dirs = [...names].map(name => path.join(root, name));
  // Claude shortens very long directory names and appends a hash.
  const long = [...names].filter(name => name.length > MAX_PROJECT_DIR_NAME);
  if (long.length > 0) {
    const entries = await listDir(root);
    for (const entry of entries) {
      if (long.some(name => entry.startsWith(name.slice(0, MAX_PROJECT_DIR_NAME)))) dirs.push(path.join(root, entry));
    }
  }
  return dirs;
}

/**
 * Transcript files for a Claude session: the session's own file when Pane
 * knows its id, else the working directory's transcripts written since
 * `modifiedSinceMs`, newest first.
 */
export async function claudeTranscriptFiles(cwd: string, sessionId: string | undefined, modifiedSinceMs: number): Promise<string[]> {
  const dirs = await projectDirs(cwd);
  if (sessionId) {
    for (const dir of dirs) {
      const file = path.join(dir, `${sessionId}.jsonl`);
      if (await isFile(file)) return [file];
    }
    return [];
  }

  const found: Array<{ file: string; mtimeMs: number }> = [];
  for (const dir of dirs) {
    const names = await listDir(dir);
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(dir, name);
      const stats = await fs.stat(file).catch(() => undefined);
      if (stats?.isFile() && stats.mtimeMs >= modifiedSinceMs) found.push({ file, mtimeMs: stats.mtimeMs });
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).map(entry => entry.file);
}
