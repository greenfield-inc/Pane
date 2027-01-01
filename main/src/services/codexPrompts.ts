import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import type { NotifySource } from '../../../shared/types/notify';
import type { ChatPromptQueue } from './chatTabs/notifyBridge';
import type { TranscriptLocator } from './agentTranscript';
import { codexTranscriptFiles } from './agentTranscript/codex';
import { decodeJsonLine } from './agentTranscript/tail';
import { detectAgentState } from './agentStatus/manifestEngine';
import { CODEX_MANIFEST } from './agentStatus/manifests';

const row = boundary.object({
  type: boundary.string,
  payload: boundary.object({
    type: boundary.string, call_id: boundary.optional(boundary.string), name: boundary.optional(boundary.string),
    namespace: boundary.optional(boundary.string), arguments: boundary.optional(boundary.string),
  }),
});

const sensitive = /password|passwd|passphrase|secret|token|api[-_ ]?key|authorization|cookie|credential|private[-_ ]?key|access[-_ ]?key|signature/i;

/** Codex shows only three parameters. Read the one outstanding call for this server and tool in the current turn. */
async function pendingCall(locator: TranscriptLocator, server: string, tool: string) {
  const [file] = await codexTranscriptFiles(locator.cwd, locator.sessionId, locator.notBeforeMs ?? 0, locator.otherTabs);
  if (!file) return;
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size, 512 * 1024));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, size - buffer.length);
    const calls = new Map<string, string>();
    for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
      const entry = decodeJsonLine(line, row);
      if (!entry) continue;
      const { type, call_id: id, name, namespace, arguments: args } = entry.payload;
      if (entry.type === 'event_msg' && ['task_started', 'task_complete', 'turn_aborted', 'user_message'].includes(type)) calls.clear();
      if (entry.type !== 'response_item' || !id) continue;
      if (type === 'function_call_output') calls.delete(id);
      if (type === 'function_call' && args && (name === 'mcp__' + server + '__' + tool || (namespace === 'mcp__' + server && name === tool))) {
        calls.set(id, args);
      }
    }
    if (calls.size !== 1) return;
    const [[id, args]] = calls;
    const input = decodeJsonLine(args, boundary.jsonObject);
    if (!input) return;
    const detail = JSON.stringify(input, (key, value) => {
      if (sensitive.test(key)) return '[REDACTED]';
      const header = decodeOptionalBoundary(value, boundary.object({ name: boundary.string, value: boundary.json }));
      if (header && sensitive.test(header.name)) return { ...decodeOptionalBoundary(value, boundary.jsonObject), value: '[REDACTED]' };
      const text = decodeOptionalBoundary(value, boundary.string);
      if (text && /(?:\b(?:bearer|basic)\s+|-----BEGIN .*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)|(?:password|token|secret|api[-_]?key|signature|authorization)\s*["']?\s*[:=]|:\/\/[^/\s]+:[^/\s]+@)/i.test(text)) return '[REDACTED]';
      return value;
    }, 2);
    if (detail.length <= 32_000) return { file, id, detail };
  } finally {
    await handle.close();
  }
}

interface CodexTab {
  source: NotifySource;
  locator?: TranscriptLocator;
  screen: string;
}

interface Prompt {
  id: string;
  screen: string;
  abort: AbortController;
  openedAt: number;
  thread?: string;
}

export class CodexPromptBridge {
  private readonly pending = new Map<string, Prompt>();

  constructor(
    private readonly queue: ChatPromptQueue,
    private readonly tab: (panelId: string) => CodexTab | undefined,
    private readonly write: (panelId: string, key: string) => void,
  ) {}

  async observe(panelId: string, blocked: boolean, viewerDecidedSince: (openedAt: number) => boolean = () => false): Promise<void> {
    const tab = blocked ? this.tab(panelId) : undefined;
    const previous = this.pending.get(panelId);
    if (previous && tab?.screen === previous.screen && tab.locator?.sessionId === previous.thread) return;
    if (previous) {
      this.pending.delete(panelId);
      this.queue.settle(previous.id, 'The Codex prompt ended in the terminal', viewerDecidedSince(previous.openedAt) ? 'you' : 'pane');
      previous.abort.abort();
    }
    if (!tab || detectAgentState(CODEX_MANIFEST, { screen: tab.screen, oscTitle: '', oscProgress: '' }).matchedRuleId !== 'mcp_tool_approval') return;
    const prompt = { thread: tab.locator?.sessionId, openedAt: Date.now(), id: randomUUID(), screen: tab.screen, abort: new AbortController() };
    this.pending.set(panelId, prompt);
    await this.ask(panelId, tab, prompt).catch(() => prompt.abort.abort());
  }

  releaseAll(): void {
    for (const panelId of this.pending.keys()) void this.observe(panelId, false);
  }

  private async ask(panelId: string, tab: CodexTab, prompt: Prompt): Promise<void> {
    const form = tab.screen.slice(tab.screen.lastIndexOf('Field 1/1')).trim();
    const match = /^Field 1\/1 Allow the ([\w.-]+) MCP server to run tool "([\w.-]+)"\?/u.exec(form.replace(/\s+/gu, ' '));
    const read = (locator?: TranscriptLocator) => match && locator ? pendingCall(locator, match[1], match[2]).catch(() => undefined) : undefined;
    const live = () => {
      const now = this.tab(panelId);
      return now?.screen === prompt.screen && now.locator?.sessionId === prompt.thread ? now : undefined;
    };
    const refresh = () => {
      if (this.pending.get(panelId) !== prompt) return;
      this.pending.delete(panelId);
      void this.observe(panelId, true);
    };
    const call = await read(tab.locator);
    if (prompt.abort.signal.aborted) return;
    if (!live()) return refresh();
    // Enter must mean Allow once, never a remembered choice. Unverified prompts stay actionable only in the terminal.
    const selected = form.split('\n').filter(line => /^\s*\u203a/u.test(line)).at(-1);
    const canAnswer = call && selected?.trim().match(/^\u203a 1\. Allow\s+Run the tool and continue$/u);
    const answer = await this.queue.ask({
      id: prompt.id, source: tab.source,
      question: {
        ui: 'options', title: match ? match[0].slice('Field 1/1 '.length) : 'Codex requests permission to run an MCP tool',
        context: call?.detail, choices: [{ label: 'Allow once' }, { label: 'Cancel' }],
        agentPrompt: { yes: 'Allow once', no: 'Cancel', inTerminal: !canAnswer },
      },
    }, prompt.abort.signal);
    if (!canAnswer || !('answer' in answer) || (answer.answer !== 'Allow once' && answer.answer !== 'Cancel')) return;
    // An answer can arrive after Undo, a redraw, a new call with identical visible arguments, or the tab closing.
    const current = await read(live()?.locator);
    if (prompt.abort.signal.aborted) return;
    if (!live() || current?.file !== call.file || current.id !== call.id || current.detail !== call.detail) return refresh();
    this.write(panelId, answer.answer === 'Allow once' ? '\r' : '\x1b');
  }
}
