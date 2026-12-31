import { appendFileSync, closeSync, mkdirSync, openSync, readSync, rmSync, truncateSync } from 'fs';
import path from 'path';
import type { ContentBlock, CursorUpdate, SessionUpdate } from '@agentclientprotocol/sdk/unstable';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { CHAT_TERMINAL_LIMIT } from '../../../../shared/types/chatTab';

const cursorAnchor = boundary.object({
  type: boundary.string, position: boundary.string, messageId: boundary.optional(boundary.string),
  toolCallId: boundary.optional(boundary.string), compactionId: boundary.optional(boundary.string),
});
const terminalMeta = boundary.object({ terminal_output_delta: boundary.optional(boundary.string), terminal_output: boundary.optional(boundary.string) });
import type { AgentChatMessage, AgentChatPart } from '../../../../shared/types/agentChat';
import { chatMessageSchema } from '../../../../shared/types/chatTabDecoders';
import { dividerMessageId, replayedId, steeredMessageId } from '../../../../shared/chatTabPresentation';
import { contentTexts } from './skillDispatch';
import type { SentMessage } from './sentMessages';
import { patchTool, type ChatDivider, type ChatDividerContent, type ChatTabChange, type ChatTabEvent, type ChatTabTranscript, type ChatToolPatch, type ChatTurnTime } from '../../../../shared/types/chatTab';

/** The most messages one spool write holds. */
const SPOOL_BATCH = 256;
/** While history replays, updates evict only once memory is this far past the window, so a long conversation is not one file write per message. Reads evict first. */
const REPLAY_SLACK = { messages: SPOOL_BATCH, bytes: 2 * 1024 * 1024 };

export interface ChatTranscriptOptions {
  /** Where messages that leave the memory window are kept for paging. */
  spoolFile: string;
  windowMessages?: number;
  windowBytes?: number;
  /** Time rows saved by earlier generations; history replay puts each back after the message it followed. */
  turnTimes?: readonly ChatTurnTime[];
  /** Messages of the loaded conversation the agent was sent in another form; history replay shows them as typed. */
  sentMessages?: readonly SentMessage[];
  /** This conversation's profile dividers (T-63), put back the same way; see `ChatDivider`. */
  dividers?: readonly ChatDivider[];
}

/** Marks the end of a live turn, for the folded turn line (duration and how it ended). */
export interface TurnMarker { type: 'pane_turn'; stopReason: string; startedAt: string; endedAt: string }

/** A live turn's end: the time row to show, and the same row to save when a replay can put it back. */
/**
 * A live turn's end: the time row to show, the same row to save when a replay can put it back, and
 * the message the turn ended with, when it ended with text the person can read (it bolds an unread
 * Session, T-117, and is its latest message).
 */
export interface TurnEnd { event?: ChatTabEvent; saved?: ChatTurnTime; text?: string }

/**
 * The ACP-to-view mapping for one chat tab generation. There is no cap that
 * stops a conversation: the newest messages stay in memory, and older ones are
 * written to a per-tab file and paged in when a viewer scrolls back. The agent's
 * own session store stays authoritative; this file is rebuilt at every start.
 */
export class ChatTranscript {
  private revision = 0;
  /** Global index of `resident[0]`. */
  private base = 0;
  private readonly residentMessages: AgentChatMessage[] = [];
  private readonly residentSizes: number[] = [];
  private residentBytes = 0;
  private readonly offsets: Array<{ at: number; length: number }> = [];
  private spoolBytes = 0;
  /** The spool file could not be repaired after a failed write; messages stay in memory until the next start. */
  private spoolBroken = false;
  /** The last spool write failed: the next one tries a single message, so a full disk doesn't serialize the whole backlog on every update. */
  private spoolFailing = false;
  private replaying = false;
  private readonly indexes = new Map<string, number>();
  private chunk?: { id: string; role: AgentChatMessage['role']; agentId?: string };
  private echo?: { text: string; received: string };
  private sequence = 0;
  private lastEntity?: string;
  private livePrompt?: { id: string; after?: string };
  private readonly cursorMessages = new Map<string, string>();
  private readonly forks = new Map<string, string>();
  private readonly windowMessages: number;
  private readonly windowBytes: number;
  private readonly turnTimes: Map<string, ChatTurnTime>;
  /** The newest message created, when the agent gives its id again on replay. */
  private anchor?: string;
  /** A saved time row whose message just replayed; it goes in before the next new message. */
  private restore?: ChatTurnTime;
  private readonly awaited: SentMessage[];
  /** Positions of typed skill messages, in the same order as SentMessages. */
  private readonly typedRows: number[] = [];
  private readonly replayedUser = new Set<string>();
  /** Saved dividers by the message they follow. */
  private readonly dividersAfter = new Map<string, ChatDivider[]>();
  /** Dividers that go before the first message, then those for the end of the replay. */
  private leading: ChatDivider[] = [];
  private trailing: ChatDivider[] = [];
  /** Dividers whose message just replayed; they go in after its time row. */
  private restoreDividers: ChatDivider[] = [];

  constructor(readonly panelId: string, readonly generation: number, private readonly options: ChatTranscriptOptions) {
    this.windowMessages = options.windowMessages ?? 1000;
    this.windowBytes = options.windowBytes ?? 24 * 1024 * 1024;
    this.awaited = [...options.sentMessages ?? []];
    this.turnTimes = new Map((options.turnTimes ?? []).map(turn => [turn.after, turn]));
    for (const divider of options.dividers ?? []) {
      if (divider.after) this.dividersAfter.set(divider.after, [...this.dividersAfter.get(divider.after) ?? [], divider]);
      else if (divider.leading) this.leading.push(divider);
      else this.trailing.push(divider);
    }
    mkdirSync(path.dirname(options.spoolFile), { recursive: true, mode: 0o700 });
    rmSync(options.spoolFile, { force: true });
  }

  count(): number { return this.base + this.residentMessages.length; }
  resident(): number { return this.residentMessages.length; }
  /** Estimated bytes of the messages held in memory. */
  residentSize(): number { return this.residentBytes; }
  currentRevision(): number { return this.revision; }

  snapshot(limit: number): ChatTabTranscript {
    this.evict();
    const count = Math.min(limit, this.residentMessages.length);
    const messages = this.residentMessages.slice(this.residentMessages.length - count);
    return { panelId: this.panelId, generation: this.generation, revision: this.revision, start: this.count() - count, messages: structuredClone(messages) };
  }

  /** Messages in [before - limit, before), oldest first. */
  history(before: number, limit: number): AgentChatMessage[] {
    this.evict();
    const end = Math.max(0, Math.min(before, this.count()));
    const start = Math.max(0, end - Math.max(0, limit));
    const result: AgentChatMessage[] = [];
    const spooled = Math.min(end, this.base);
    if (start < spooled) result.push(...this.readSpool(start, spooled));
    for (let index = Math.max(start, this.base); index < end; index++) result.push(structuredClone(this.residentMessages[index - this.base]));
    for (const message of result) {
      if (message.role !== 'user') continue;
      if (this.forks.has(message.id)) message.editable = true;
      else delete message.editable;
    }
    return result;
  }

  /** Every message's text, for runpane screen/output. Reads spooled messages one page at a time. */
  *all(): Generator<AgentChatMessage> {
    this.evict();
    for (let start = 0; start < this.base; start += 200) yield* this.readSpool(start, Math.min(this.base, start + 200));
    yield* this.residentMessages;
  }

  /** The newest message of a role, without copying the conversation. */
  last(role: AgentChatMessage['role'], accept: (message: AgentChatMessage) => boolean = () => true): AgentChatMessage | undefined {
    for (let index = this.residentMessages.length - 1; index >= 0; index--) {
      const message = this.residentMessages[index];
      if (message.role === role && accept(message)) return structuredClone(message);
    }
    return undefined;
  }

  /**
   * Ends a live turn. With a marker, also returns the time row to save, keyed by the turn's last
   * message the agent replays with the same id; none when the turn made no such message.
   */
  endTurn(marker?: TurnMarker): TurnEnd {
    this.chunk = undefined;
    this.echo = undefined;
    this.livePrompt = undefined;
    const after = this.anchor;
    this.anchor = undefined;
    // Read before the marker row goes in: the marker is the turn's own last row.
    const text = this.turnEndingText();
    if (!marker) return { text };
    const event = this.commit({ type: 'replace', message: { id: `turn:${++this.sequence}`, role: 'assistant', parts: [{ type: 'content', content: { ...marker } }] } });
    return { event, saved: after ? { after, stopReason: marker.stopReason, startedAt: marker.startedAt, endedAt: marker.endedAt } : undefined, text };
  }

  /**
   * The text the turn ending now ended with: its newest assistant message's (after the last user
   * message or turn marker), when that ends, past its thinking and Pane's rows, with non-blank text.
   * Undefined for progress text before a tool call, a tool-only turn and a turn with no reply.
   */
  private turnEndingText(): string | undefined {
    for (let index = this.residentMessages.length - 1; index >= 0; index--) {
      const message = this.residentMessages[index];
      if (message.role === 'user' || message.id.startsWith('turn:')) return undefined;
      const last = [...message.parts].reverse().find(part => part.type !== 'thought' && part.type !== 'content');
      if (!last) continue;
      if (last.type !== 'text' || last.text.trim() === '') return undefined;
      return message.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
    }
    return undefined;
  }

  /**
   * The id of the newest message the agent gives again when it replays the conversation, for a divider
   * to follow; undefined when the window holds none.
   */
  lastReplayedId(): string | undefined {
    for (let index = this.residentMessages.length - 1; index >= 0; index--) {
      const id = this.residentMessages[index].id;
      if (replayedId(id)) return id;
    }
    return undefined;
  }

  /** Draws a profile divider at the end of the conversation now (T-63). */
  divider(divider: Pick<ChatDivider, 'text' | 'at' | 'profile' | 'previous'>): ChatTabEvent | undefined {
    this.chunk = undefined;
    this.echo = undefined;
    this.anchor = undefined;
    return this.commitDivider(divider);
  }

  /** The agent is about to replay the conversation's history; `replayed` ends it. */
  startReplay(): void { this.replaying = true; }

  /** History replay finished (or a new conversation began): the last replayed turn's time row goes in now, and dividers left over. */
  replayed(): void {
    this.replaying = false;
    this.evict();
    this.showAsTyped();
    this.anchor = undefined;
    this.insertRestored();
    for (const divider of [...this.leading.splice(0), ...this.trailing.splice(0)]) this.commitDivider(divider);
  }

  /** The prompt as typed; `steered` when Send now delivered it into the running turn. An echo from the agent of the text it was `sent` is folded into it. */
  userMessage(operationId: string, content: ContentBlock[], steered = false, sent: ContentBlock[] = content): ChatTabEvent[] {
    this.chunk = undefined;
    this.anchor = undefined;
    this.sequence++; // The next to-do list is this prompt's own.
    const events: ChatTabEvent[] = [];
    const id = steered ? steeredMessageId(operationId) : `user:${operationId}`;
    if (!steered) this.livePrompt = { id, after: this.lastEntity };
    for (const block of content) {
      const part: AgentChatPart = block.type === 'text' ? { type: 'text', text: block.text } : { type: 'content', content: decodeBoundary(block, boundary.json) };
      const event = this.commit({ type: 'append', id, role: 'user', part });
      if (event) events.push(event);
    }
    this.echo = { text: contentTexts(sent).join(''), received: '' };
    return events;
  }

  /** A replay names the user message. A live ACP v1 prompt has no echo, so its
   * cursor names the entity immediately before the prompt instead. An end
   * cursor after the new reply must never be offered for the prompt itself. */
  private cursor({ cursorId, anchor: raw, capabilities }: CursorUpdate): ChatTabEvent | undefined {
    const anchor = decodeOptionalBoundary(raw, cursorAnchor);
    if (!this.cursorMessages.has(cursorId) && anchor) {
      if (anchor.type === 'user_message' && anchor.position === 'before' && anchor.messageId) {
        this.cursorMessages.set(cursorId, anchor.messageId);
      } else if (anchor.position === 'after' && this.livePrompt?.after) {
        const id = anchor.messageId ?? anchor.toolCallId ?? anchor.compactionId;
        if (id && this.livePrompt.after === anchor.type + ':' + id) this.cursorMessages.set(cursorId, this.livePrompt.id);
      }
    }
    const id = this.cursorMessages.get(cursorId);
    if (!id || capabilities === undefined) return;
    if (capabilities?.fork) this.forks.set(id, cursorId);
    else if (this.forks.get(id) === cursorId) this.forks.delete(id);
    else return;
    const index = this.indexes.get(id);
    const message = index === undefined ? undefined : this.residentMessages[index - this.base];
    if (message?.role !== 'user' || !!message.editable === this.forks.has(id)) return;
    return this.commit({ type: 'replace', message: { ...message, editable: this.forks.has(id) ? true : undefined } });
  }

  /** Called just before recording a live message kept in SentMessages. */
  rememberTyped(): void { this.typedRows.push(this.count()); }

  editPoint(id: string) {
    const cursorId = this.forks.get(id);
    const index = this.indexes.get(id);
    if (!cursorId || index === undefined) return;
    const [message] = this.history(index + 1, 1);
    if (message?.role === 'user') return { cursorId, message, omittedSkills: this.typedRows.filter(row => row >= index).length };
  }

  accept(update: SessionUpdate): ChatTabEvent | undefined {
    switch (update.sessionUpdate) {
      case 'cursor_update': return this.cursor(update);
      case 'compaction_update':
        this.lastEntity = 'compaction:' + update.compactionId;
        return;
      case 'user_message_chunk':
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (update.messageId) this.lastEntity = update.sessionUpdate.replace(/_chunk$/, '') + ':' + update.messageId;
        const role = update.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant';
        if (role === 'user' && this.echo && update.content.type === 'text') {
          const received = this.echo.received + update.content.text;
          if (this.echo.text.startsWith(received)) { this.echo.received = received; return undefined; }
        }
        if (role === 'assistant') this.echo = undefined;
        const id = this.chunkId(role, update.messageId ?? undefined);
        if (role === 'user' && this.awaited.length && update.content.type === 'text') this.replayedUser.add(id);
        const part: AgentChatPart = update.content.type === 'text'
          ? { type: update.sessionUpdate === 'agent_thought_chunk' ? 'thought' : 'text', text: update.content.text }
          : { type: 'content', content: decodeBoundary(update.content, boundary.json) };
        return this.commit({ type: 'append', id, role, part });
      }
      case 'tool_call': {
        this.chunk = undefined;
        const id = `tool:${update.toolCallId}`;
        this.lastEntity = 'tool_call:' + update.toolCallId;
        const part: Extract<AgentChatPart, { type: 'tool' }> = { type: 'tool', id: update.toolCallId, title: update.title, status: update.status ?? 'pending' };
        if (update.kind) part.kind = update.kind;
        if (update.rawInput !== undefined) part.input = decodeBoundary(update.rawInput, boundary.json);
        if (update.rawOutput !== undefined) part.output = decodeBoundary(update.rawOutput, boundary.json);
        if (update.content?.length) part.content = decodeBoundary(update.content, boundary.array(boundary.json));
        if (update.locations?.length) part.locations = decodeBoundary(update.locations, boundary.json);
        return this.commit({ type: 'replace', message: { id, role: 'assistant', parts: [part] } });
      }
      case 'tool_call_update': {
        this.chunk = undefined;
        const id = `tool:${update.toolCallId}`;
        const patch: ChatToolPatch = {};
        if (update.title != null) patch.title = update.title;
        if (update.status != null) patch.status = update.status;
        if (update.kind != null) patch.kind = update.kind;
        if (update.rawInput !== undefined) patch.input = decodeBoundary(update.rawInput, boundary.json);
        if (update.rawOutput !== undefined) patch.output = decodeBoundary(update.rawOutput, boundary.json);
        if (update.content != null) patch.content = decodeBoundary(update.content, boundary.array(boundary.json));
        if (update.locations != null) patch.locations = decodeBoundary(update.locations, boundary.json);
        // claude-agent-acp's terminal extension: live command output for the step's own row.
        const terminal = decodeOptionalBoundary(update._meta, terminalMeta);
        if (terminal?.terminal_output_delta) patch.terminalAppend = terminal.terminal_output_delta;
        else if (terminal?.terminal_output !== undefined) patch.terminal = terminal.terminal_output.slice(-CHAT_TERMINAL_LIMIT);
        if (!this.indexes.has(id)) {
          return this.commit({ type: 'replace', message: { id, role: 'assistant', parts: [{ type: 'tool', id: update.toolCallId, title: patch.title ?? 'Tool', status: patch.status ?? 'pending', ...patch }] } });
        }
        return this.commit({ type: 'tool', id, patch });
      }
      case 'plan': {
        // One todo list per turn: each update replaces it.
        const id = `plan:${this.sequence}`;
        return this.commit({ type: 'replace', message: { id, role: 'assistant', parts: [{ type: 'content', content: decodeBoundary({ type: 'plan', entries: update.entries }, boundary.json) }] } });
      }
      case 'available_commands_update':
      case 'config_option_update':
      case 'current_mode_update':
      case 'usage_update':
      case 'session_info_update':
        return undefined;
      default:
        this.chunk = undefined;
        // Unknown or extension updates render as a plain row rather than breaking the tab.
        return this.commit({ type: 'replace', message: { id: `update:${this.generation}:${++this.sequence}`, role: 'assistant', parts: [{ type: 'content', content: decodeBoundary(update, boundary.json) }] } });
    }
  }

  approved(toolCallId: string, title: string, approvedBy: 'pane' | 'you'): ChatTabEvent | undefined {
    const id = `tool:${toolCallId}`;
    if (!this.indexes.has(id)) return this.commit({ type: 'replace', message: { id, role: 'assistant', parts: [{ type: 'tool', id: toolCallId, title, status: 'pending', approvedBy }] } });
    return this.commit({ type: 'tool', id, patch: { approvedBy } });
  }

  /**
   * The row a chunk belongs to. Chunks of the message being written join it. A message
   * the agent returns to after a step gets a new row below that step: Claude's id is
   * its API message's, which spans text and steps, and rows stay in the order things happened.
   */
  private chunkId(role: AgentChatMessage['role'], agentId: string | undefined): string {
    if (this.chunk?.role === role && this.chunk.agentId === agentId) return this.chunk.id;
    if (role === 'user') this.sequence++; // A replayed prompt starts a turn: the next to-do list is its own.
    // An agent's message never takes the ID of a row Pane draws, so it can't pass for a divider (#1789 review F-8).
    const own = agentId && !this.indexes.has(agentId) && !agentId.startsWith(dividerMessageId(''));
    const id = own ? agentId : `${role}:${this.generation}:${++this.sequence}`;
    this.chunk = { id, role, agentId };
    return id;
  }

  private commit(change: ChatTabChange): ChatTabEvent | undefined {
    const id = change.type === 'replace' ? change.message.id : change.id;
    let index = this.indexes.get(id);
    if (index !== undefined && index < this.base) return undefined; // Already paged out; the agent's store keeps it.
    let message: AgentChatMessage;
    let size: number | undefined;
    if (index === undefined) {
      if (change.type === 'tool') return undefined;
      if ((this.restore || this.restoreDividers.length) && !id.startsWith('turn:')) this.insertRestored();
      if (this.leading.length && !id.startsWith('divider:')) for (const divider of this.leading.splice(0)) this.commitDivider(divider);
      index = this.count();
      message = change.type === 'replace' ? structuredClone(change.message) : { id, role: change.role, parts: [structuredClone(change.part)] };
      if (message.role === 'user' && this.forks.has(id)) message.editable = true;
      this.indexes.set(id, index);
      this.residentMessages.push(message);
      this.residentSizes.push(0);
      // Only a turn whose last message replays with the same id can find its place again.
      this.anchor = replayedId(id) ? id : undefined;
      if (this.anchor) {
        this.restore = this.turnTimes.get(this.anchor);
        this.restoreDividers = this.dividersAfter.get(this.anchor) ?? [];
        this.dividersAfter.delete(this.anchor);
      }
    } else {
      const local = index - this.base;
      message = this.residentMessages[local];
      const before = this.residentSizes[local];
      if (change.type === 'replace') message = structuredClone(change.message);
      else if (change.type === 'append') {
        const last = message.parts.at(-1);
        size = before + partSize(change.part);
        if ((change.part.type === 'text' || change.part.type === 'thought') && last?.type === change.part.type) last.text += change.part.text;
        else message.parts.push(structuredClone(change.part));
      } else {
        const part = message.parts[0];
        if (part?.type === 'tool') {
          const terminal = part.terminal?.length ?? 0;
          patchTool(part, change.patch);
          // Live command output changes only the terminal text; anything else measures the step again.
          if (Object.keys(change.patch).every(key => key === 'terminalAppend')) size = before + ((part.terminal?.length ?? 0) - terminal) * 2;
        }
      }
      this.residentMessages[local] = message;
    }
    const local = index - this.base;
    size ??= estimateSize(message);
    this.residentBytes += size - this.residentSizes[local];
    this.residentSizes[local] = size;
    this.revision++;
    // The transcript keeps its own copy of everything in `change`, so the event can carry it as it is.
    const event: ChatTabEvent = { panelId: this.panelId, generation: this.generation, revision: this.revision, index, change };
    if (!this.replaying || this.residentMessages.length >= this.windowMessages + REPLAY_SLACK.messages || this.residentBytes >= this.windowBytes + REPLAY_SLACK.bytes) this.evict();
    return event;
  }

  /**
   * Puts back what was typed where the agent replayed only the parts it was sent. The agent may keep the
   * newest messages alone, so both lists are matched from their ends.
   */
  private showAsTyped(): void {
    const ids = [...this.replayedUser];
    this.replayedUser.clear();
    for (const sent of this.awaited.splice(0).reverse()) {
      const forms = [sent.parts.join(''), sent.parts.at(-1) ?? ''].map(form => form.trim());
      for (let at = ids.length - 1; at >= 0; at -= 1) {
        const index = this.indexes.get(ids[at]);
        // Paged out of memory: its replayed form stays.
        if (index === undefined || index < this.base) continue;
        const message = this.residentMessages[index - this.base];
        const text = message?.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('').trim();
        if (!message || text === undefined || !forms.includes(text)) continue;
        this.commit({ type: 'replace', message: { ...message, parts: [{ type: 'text', text: sent.text }, ...message.parts.filter(part => part.type !== 'text')] } });
        this.typedRows.unshift(index);
        ids.splice(at);
        break;
      }
    }
  }

  private insertRestored(): void {
    const turn = this.restore;
    const dividers = this.restoreDividers;
    this.restore = undefined;
    this.restoreDividers = [];
    if (turn) {
      const marker: TurnMarker = { type: 'pane_turn', stopReason: turn.stopReason, startedAt: turn.startedAt, endedAt: turn.endedAt };
      this.commit({ type: 'replace', message: { id: `turn:${turn.after}`, role: 'assistant', parts: [{ type: 'content', content: { ...marker } }] } });
    }
    for (const divider of dividers) this.commitDivider(divider);
  }

  private commitDivider(divider: Pick<ChatDivider, 'text' | 'at' | 'profile' | 'previous'>): ChatTabEvent | undefined {
    const content: ChatDividerContent = { type: 'pane_divider', text: divider.text, at: divider.at };
    if (divider.profile) content.profile = divider.profile;
    if (divider.previous) content.previous = divider.previous;
    return this.commit({ type: 'replace', message: { id: dividerMessageId(`${divider.at}:${++this.sequence}`), role: 'assistant', parts: [{ type: 'content', content: { ...content } }] } });
  }

  private evict(): void {
    while (!this.spoolBroken) {
      const lines: string[] = [];
      let bytes = this.residentBytes;
      // Keep at least the newest message resident, so a streaming reply is never paged out mid-turn.
      for (let left = this.residentMessages.length; left > 1 && (left > this.windowMessages || bytes > this.windowBytes) && lines.length < (this.spoolFailing ? 1 : SPOOL_BATCH); left--) {
        bytes -= this.residentSizes[lines.length];
        lines.push(`${JSON.stringify(this.residentMessages[lines.length])}\n`);
      }
      if (!lines.length) return;
      // Written before they leave memory: a failed write keeps every message resident and the indexes unchanged.
      try { appendFileSync(this.options.spoolFile, lines.join(''), { mode: 0o600 }); }
      catch (error) { this.spoolFailed(error instanceof Error ? error.message : String(error)); return; }
      this.spoolFailing = false;
      this.residentMessages.splice(0, lines.length);
      this.residentSizes.splice(0, lines.length);
      this.residentBytes = bytes;
      this.base += lines.length;
      for (const line of lines) {
        const length = Buffer.byteLength(line);
        this.offsets.push({ at: this.spoolBytes, length });
        this.spoolBytes += length;
      }
    }
  }

  /** Cuts a partly written line off, then tries again on the next eviction; holds everything in memory if even that fails. */
  private spoolFailed(reason: string): void {
    this.spoolFailing = true;
    console.warn(`[ChatTabs] Older messages of ${this.panelId} could not be written to disk; they stay in memory: ${reason}`);
    try { truncateSync(this.options.spoolFile, this.spoolBytes); }
    catch { this.spoolBroken = true; }
  }

  private readSpool(start: number, end: number): AgentChatMessage[] {
    if (start >= end) return [];
    const first = this.offsets[start];
    const last = this.offsets[end - 1];
    const messages: AgentChatMessage[] = [];
    try {
      const buffer = Buffer.alloc(last.at + last.length - first.at);
      const descriptor = openSync(this.options.spoolFile, 'r');
      let bytes: number;
      try { bytes = readSync(descriptor, buffer, 0, buffer.length, first.at); }
      finally { closeSync(descriptor); }
      for (let index = start; index < end; index++) {
        const { at, length } = this.offsets[index];
        const from = at - first.at;
        if (from + length > bytes) break;
        try {
          messages.push(decodeBoundary(JSON.parse(buffer.toString('utf8', from, from + length)), chatMessageSchema));
        } catch { /* The next message has its own offset. */ }
      }
    } catch (error) {
      console.warn(`[ChatTabs] Could not read older messages for ${this.panelId}: ${String(error)}`);
    }
    return messages;
  }

  /** Best-effort: a spool file left behind is only wasted space, and the next start replaces it, so it never stops a tab from closing. */
  dispose(): void {
    this.evict();
    try { rmSync(this.options.spoolFile, { force: true }); }
    catch (error) { console.warn(`[ChatTabs] A chat tab's transcript spool was not deleted (${this.options.spoolFile}): ${error instanceof Error ? error.message : String(error)}.`); }
  }
}

function estimateSize(message: AgentChatMessage): number {
  return message.parts.reduce((size, part) => size + partSize(part), 64);
}

function partSize(part: AgentChatPart): number {
  if (part.type === 'tool') {
    const { terminal = '', ...step } = part;
    return (JSON.stringify(step).length + terminal.length) * 2;
  }
  return (part.type === 'content' ? JSON.stringify(part).length : part.text.length) * 2;
}
