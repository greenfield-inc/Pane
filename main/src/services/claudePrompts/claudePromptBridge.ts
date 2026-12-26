import { randomUUID } from 'crypto';
import { promises as fs, statSync } from 'fs';
import type http from 'http';
import { isDeepStrictEqual } from 'util';
import type { AgentState } from '../../../../shared/types/agentStatus';
import type { NotifyQuestion, NotifyResult, NotifySource } from '../../../../shared/types/notify';
import type { JsonObject } from '../../../../shared/validation/boundaryDecoder';
import { parseClaudeHookEvent, transcriptBlocks, type ClaudeHookEvent } from './claudeHookEvent';
import type { ClaudeSettings } from './claudeLaunchSettings';
import { claudePromptQuestion, type ClaudePermissionDecision } from './claudePromptQuestion';
import { readBody, tabListener, type TabListener } from '../tabListener';
import { TabHookRefusals, type TabHookRefusal } from './hookRefusal';

/** The bridge's routes on the tab listener. */
const ROUTE_PREFIX = '/claude';
/** PermissionRequest posts here and waits for an answer. */
export const PROMPT_PATH = '/claude/prompt';
/** Events that only tell Pane a prompt is over post here; Claude waits at most RELEASE_HOOK_TIMEOUT_SECONDS for each. */
export const RELEASE_PATH = '/claude/release';
const RELEASE_HOOK_TIMEOUT_SECONDS = 5;
const TOKEN_HEADER = 'X-Pane-Hook-Token';
const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** How often Pane reads the transcript's new lines for an answer the hooks don't report (Esc in the dialog). */
const TRANSCRIPT_POLL_MS = 1_000;
/** A prompt's first transcript read starts at the line this far from the end; later reads take the new lines. */
const TRANSCRIPT_READ_BYTES = 1024 * 1024;
/** Past this much new transcript in one poll, Pane stops watching for a terminal answer and says so; Notify still takes the answer. */
const TRANSCRIPT_WATCH_CEILING = 64 * 1024 * 1024;

export const ANSWERED_IN_TERMINAL = 'Answered in the terminal';

/** What the bridge needs from Notify (NotifyQueue). */
interface ClaudePromptQueue {
  ask(request: { id: string; question: NotifyQuestion; source: NotifySource }, signal: AbortSignal): Promise<NotifyResult>;
  handOver(id: string): void;
  settle(id: string, summary: string): void;
}

export interface ClaudePromptBridgeOptions {
  queue: ClaudePromptQueue;
  /**
   * Who asked, as Notify names it, and the project the tab belongs to (where Claude keeps a
   * project's "don't ask again" rules); undefined when the tab is gone.
   */
  tab(panelId: string): { source: NotifySource; project?: string } | undefined;
  /** Settings → AI agents → Answer prompts from Pane. */
  enabled(): boolean;
  /** How long Claude holds a prompt's hook open before it stops waiting on Pane. */
  hookTimeoutSeconds: number;
  /** Each prompt Pane shows, before it shows. */
  onPrompt?(): void;
  /** The loopback listener and tab tokens it shares with Pane's other tab features. */
  listener?: TabListener;
}

interface WaitingPrompt {
  id: string;
  panelId: string;
  sessionId: string;
  toolName: string;
  toolInput: JsonObject;
  /** The tab's screen showed the dialog (agent status `blocked`). */
  shownBlocked?: boolean;
  abort: AbortController;
  poll?: ReturnType<typeof setInterval>;
}

/** Where a prompt's transcript watch has read to, and the matching tool calls it has seen. */
interface TranscriptWatch {
  file: string;
  /** End of the last complete line read. */
  offset: number;
  /** Matching calls whose tool_use is read and whose tool_result is not. */
  calls: Set<string>;
  reading: boolean;
  /** Set when the transcript outgrew TRANSCRIPT_WATCH_CEILING. */
  stopped?: boolean;
}

/** What the endpoint answers a hook: a decision for a prompt, nothing otherwise. */
type HookOutput = { hookSpecificOutput: { hookEventName: 'PermissionRequest'; decision: ClaudePermissionDecision } } | Record<string, never>;
type HookResponse = HookOutput | TabHookRefusal;

/**
 * Asks Claude's terminal prompts in Notify too. Each Claude tab Pane starts gets an http
 * PermissionRequest hook aimed at this loopback endpoint with a per-launch token; the hook is
 * held open as a Notify question until someone answers. Claude keeps its own dialog live
 * meanwhile, and applies whichever answer comes first: when the terminal wins, Pane closes the
 * question as answered there and lets the hook go with no decision.
 */
export class ClaudePromptBridge {
  private readonly waiting = new Map<string, WaitingPrompt>();
  private readonly listener: TabListener;
  private readonly refusals = new TabHookRefusals('[Claude prompts]');
  private detach: Array<() => void> = [];

  constructor(private readonly options: ClaudePromptBridgeOptions) {
    this.listener = options.listener ?? tabListener;
  }

  async start(): Promise<void> {
    if (this.detach.length > 0) return;
    await this.listener.start();
    this.detach = [
      this.listener.mount(ROUTE_PREFIX, (request, response, path) => this.serve(request, response, path)),
      this.listener.onForget(panelId => this.forgetPanel(panelId)),
    ];
  }

  async stop(): Promise<void> {
    for (const prompt of this.waiting.values()) prompt.abort.abort();
    for (const undo of this.detach) undo();
    this.detach = [];
  }

  /**
   * The hooks for one Claude launch in `panelId`, under a fresh token; undefined while the
   * setting is off or the endpoint isn't listening, so the tab launches without them.
   */
  hookSettings(panelId: string): ClaudeSettings | undefined {
    const url = this.listener.origin;
    if (!url || this.detach.length === 0 || !this.options.enabled()) return undefined;
    const token = this.listener.mint(panelId, 'claude-hook');
    if (!token) return undefined;
    const hook = (route: string, timeout: number) => [{ hooks: [{ type: 'http', url: `${url}${route}`, timeout, headers: { [TOKEN_HEADER]: token } }] }];
    const release = hook(RELEASE_PATH, RELEASE_HOOK_TIMEOUT_SECONDS);
    return {
      hooks: {
        PermissionRequest: hook(PROMPT_PATH, this.options.hookTimeoutSeconds),
        PostToolUse: release,
        PostToolUseFailure: release,
        // No UserPromptSubmit release: Claude would wait on it before every request (D-43). Its
        // dialog holds the input, so a prompt it asked is settled by the hooks above, the
        // transcript or the screen before the next prompt can be sent.
        Stop: release,
        SessionEnd: release,
      },
    };
  }

  /** Whether this panel can still authenticate with the prompt-hook token its settings name. */
  hasToken(panelId: string): boolean {
    return this.listener.hasToken(panelId, 'claude-hook');
  }

  /**
   * The tab's agent status, read from its screen. A tab that showed the dialog (`blocked`) and
   * then works or idles again was answered in its terminal; this is the first sign of it, before
   * any hook fires for a long command.
   */
  panelStatus(panelId: string, state: AgentState): void {
    for (const prompt of this.waiting.values()) {
      if (prompt.panelId !== panelId) continue;
      if (state === 'blocked') prompt.shownBlocked = true;
      else if (prompt.shownBlocked && (state === 'working' || state === 'idle')) this.options.queue.settle(prompt.id, ANSWERED_IN_TERMINAL);
    }
  }

  /** The setting was turned off: every open question expires and its hook goes with no decision. */
  releaseAll(): void {
    for (const prompt of this.waiting.values()) prompt.abort.abort();
  }

  /** The tab closed: its tokens stop working and its questions expire. */
  forgetPanel(panelId: string): void {
    this.listener.revoke(panelId, 'claude-hook');
    for (const prompt of this.waiting.values()) if (prompt.panelId === panelId) prompt.abort.abort();
  }

  private async serve(request: http.IncomingMessage, response: http.ServerResponse, path: string): Promise<void> {
    const reply = (status: number, body: HookResponse) => {
      if (response.writableEnded || response.destroyed) return;
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.method !== 'POST' || (path !== PROMPT_PATH && path !== RELEASE_PATH)) return reply(404, {});
    const tokenHeader = request.headers[TOKEN_HEADER.toLowerCase()];
    const authorization = this.listener.authenticate(tokenHeader === undefined ? undefined : String(tokenHeader), 'claude-hook');
    if (!('panelId' in authorization)) return reply(403, this.refusals.refuse(request, path, tokenHeader, authorization, 'claude-hook'));
    const panelId = authorization.panelId;
    // Release events fire on every tool call; with nothing waiting in this tab, their bodies go unread.
    if (path === RELEASE_PATH && ![...this.waiting.values()].some(prompt => prompt.panelId === panelId)) {
      request.resume();
      return reply(200, {});
    }
    // Claude closes the request when the hook times out or Claude exits.
    const closed = new AbortController();
    response.on('close', () => { if (!response.writableEnded) closed.abort(); });
    const event = parseClaudeHookEvent(await readBody(request, MAX_BODY_BYTES).then(body => body.toString('utf8'), () => ''));
    if (!event) return reply(400, {});
    try {
      reply(200, await this.handle(panelId, event, closed.signal));
    } catch (error) {
      console.warn('[Claude prompts] A hook request failed; Claude falls back to its own dialog:', error);
      reply(200, {});
    }
  }

  private async handle(panelId: string, event: ClaudeHookEvent, closed: AbortSignal): Promise<HookOutput> {
    switch (event.hook_event_name) {
      case 'PermissionRequest':
        return this.ask(panelId, event, closed);
      case 'PostToolUse':
      case 'PostToolUseFailure':
        for (const prompt of this.prompts(panelId, event.session_id)) {
          if (sameCall(prompt, event.tool_name, event.tool_input)) this.options.queue.settle(prompt.id, ANSWERED_IN_TERMINAL);
        }
        return {};
      case 'Stop':
        for (const prompt of this.prompts(panelId, event.session_id)) this.options.queue.settle(prompt.id, ANSWERED_IN_TERMINAL);
        return {};
      case 'SessionEnd':
        for (const prompt of this.prompts(panelId, event.session_id)) prompt.abort.abort();
        return {};
      default:
        return {};
    }
  }

  private async ask(panelId: string, event: ClaudeHookEvent, closed: AbortSignal): Promise<HookOutput> {
    // Questions are answered by typing into the terminal (a later package); a held hook would hide them.
    if (!this.options.enabled() || event.tool_name === 'AskUserQuestion') return {};
    const tab = this.options.tab(panelId);
    if (!tab) return {};
    const { question, decide } = claudePromptQuestion(event, tab.project);
    const prompt: WaitingPrompt = {
      id: randomUUID(),
      panelId,
      sessionId: event.session_id,
      toolName: event.tool_name ?? '',
      toolInput: event.tool_input ?? {},
      abort: new AbortController(),
    };
    this.waiting.set(prompt.id, prompt);
    closed.addEventListener('abort', () => this.options.queue.handOver(prompt.id), { once: true });
    // Recorded before the prompt is visible, so the first read can tell an earlier identical
    // call's result from an answer that lands while that read is in flight. Not awaited: a hook that
    // settles or ends the prompt before the queue has it would be lost, and the question would stay.
    let initialSize: number | undefined;
    if (event.transcript_path) {
      try {
        initialSize = statSync(event.transcript_path).size;
      } catch {
        // No transcript to watch; the hooks and the screen still settle the prompt.
      }
    }
    if (event.transcript_path && initialSize !== undefined) void this.watchTranscript(prompt, event.transcript_path, initialSize);
    this.options.onPrompt?.();
    try {
      const result = await this.options.queue.ask({ id: prompt.id, question, source: tab.source }, prompt.abort.signal);
      if (!('answer' in result)) return {};
      return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: decide(result.answer, result.note) } };
    } finally {
      clearInterval(prompt.poll);
      this.waiting.delete(prompt.id);
    }
  }

  private prompts(panelId: string, sessionId: string): WaitingPrompt[] {
    return [...this.waiting.values()].filter(prompt => prompt.panelId === panelId && prompt.sessionId === sessionId);
  }

  /**
   * Esc or No in the dialog fires no hook; Claude records it as the tool call's result. Pane
   * notes the matching calls still open when the prompt arrives, then reads only the lines the
   * transcript gains and settles the prompt when one of those calls gets its result.
   */
  private async watchTranscript(prompt: WaitingPrompt, file: string, initialSize: number): Promise<void> {
    const watch: TranscriptWatch = { file, offset: 0, calls: new Set(), reading: true };
    try {
      watch.offset = await lineStart(file, Math.max(0, initialSize - TRANSCRIPT_READ_BYTES));
    } catch {
      return;
    }
    const settled = await readNewLines(watch, prompt, initialSize);
    watch.reading = false;
    if (!this.waiting.has(prompt.id)) return;
    // Esc can land while this first read is in flight; its result is nowhere later for the poll to find.
    if (settled) this.options.queue.settle(prompt.id, ANSWERED_IN_TERMINAL);
    prompt.poll = setInterval(() => {
      if (watch.stopped) {
        clearInterval(prompt.poll);
        return;
      }
      if (watch.reading) return;
      watch.reading = true;
      void readNewLines(watch, prompt, 0).then((settled) => {
        watch.reading = false;
        if (settled) this.options.queue.settle(prompt.id, ANSWERED_IN_TERMINAL);
      });
    }, TRANSCRIPT_POLL_MS);
    prompt.poll.unref();
  }
}

/** Where the line holding byte `position` starts, so a read from there gets that line whole. */
async function lineStart(file: string, position: number): Promise<number> {
  const handle = await fs.open(file, 'r');
  try {
    let end = position;
    while (end > 0 && position - end < TRANSCRIPT_WATCH_CEILING) {
      const start = Math.max(0, end - TRANSCRIPT_READ_BYTES);
      const buffer = Buffer.alloc(end - start);
      await handle.read(buffer, 0, buffer.length, start);
      const newline = buffer.lastIndexOf(0x0a);
      if (newline >= 0) return start + newline + 1;
      end = start;
    }
    // No line start within the ceiling: begin mid-line; parsing skips the partial line.
    return end > 0 ? position : 0;
  } finally {
    await handle.close();
  }
}

/**
 * Reads the transcript's complete lines past `watch.offset`, however long. A call whose result
 * was already on disk at `minAnswerOffset` finished before the prompt arrived, so it cannot
 * answer it; a result past that offset settles the prompt when its call is still open. Returns
 * whether this batch answered the prompt in the terminal.
 */
async function readNewLines(watch: TranscriptWatch, prompt: WaitingPrompt, minAnswerOffset: number): Promise<boolean> {
  let buffer = Buffer.alloc(0);
  let batchStart = watch.offset;
  try {
    const handle = await fs.open(watch.file, 'r');
    try {
      const { size } = await handle.stat();
      if (size < watch.offset) watch.offset = size;
      const length = size - watch.offset;
      if (length <= 0) return false;
      if (length > TRANSCRIPT_WATCH_CEILING) {
        watch.stopped = true;
        console.warn(`[ClaudePrompts] ${watch.file} grew by ${length} bytes since Pane last read it, more than the ${TRANSCRIPT_WATCH_CEILING} it reads at once, so Pane stopped watching it for an answer given in the terminal. Notify still takes the answer.`);
        return false;
      }
      const read = Buffer.alloc(length);
      await handle.read(read, 0, length, watch.offset);
      const end = read.lastIndexOf(0x0a) + 1;
      batchStart = watch.offset;
      watch.offset += end;
      buffer = read.subarray(0, end);
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
  let settled = false;
  for (let pos = 0; pos < buffer.length;) {
    const newline = buffer.indexOf(0x0a, pos);
    if (newline < 0) break;
    const lineEnd = batchStart + newline + 1;
    for (const block of transcriptBlocks(buffer.toString('utf8', pos, newline))) {
      if (block.type === 'tool_use') {
        if (sameCall(prompt, block.name, block.input)) watch.calls.add(block.id);
      } else if (block.type === 'tool_result') {
        if (lineEnd <= minAnswerOffset) watch.calls.delete(block.tool_use_id);
        else if (watch.calls.delete(block.tool_use_id)) settled = true;
      }
    }
    pos = newline + 1;
  }
  return settled;
}

/** Claude adds the plan to ExitPlanMode's input for hooks, so plan approvals match by tool alone. */
function sameCall(prompt: WaitingPrompt, toolName: string | undefined, toolInput: JsonObject | undefined): boolean {
  return toolName === prompt.toolName && (prompt.toolName === 'ExitPlanMode' || isDeepStrictEqual(toolInput, prompt.toolInput));
}

