import { realpathSync } from 'fs';
import path from 'path';
import {
  client, methods, RequestError, type AvailableCommand, type ClientConnection, type ContentBlock, type CreateElicitationRequest, type CreateElicitationResponse,
  type ClientCapabilities, type InitializeResponse, type LoadSessionRequest, type LoadSessionResponse, type NewSessionRequest, type NewSessionResponse,
  type PromptResponse, type AnyMessage, type Stream, type RequestPermissionRequest, type SessionInfo, type SessionNotification, type RequestPermissionResponse, type SessionConfigOption, type SessionUpdate,
} from '@agentclientprotocol/sdk/unstable';
import type { AgentChatConfigOption } from '../../../../shared/types/agentChat';
import { CHAT_CONVERSATION_LIMIT, type ChatTabCommand, type ChatTabContextUsage, type ChatTabTask } from '../../../../shared/types/chatTab';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema } from '../../../../shared/validation/boundaryDecoder';
import { AgentProcess, type AgentCommand } from './agentProcess';

/** The agent's terminal sign-in: arguments for its own command, and variables to set. */
export interface TerminalSignIn { args: string[]; env?: Record<string, string> }

export interface PendingPermission { id: string; request: RequestPermissionRequest }
export interface PendingQuestion { id: string; request: CreateElicitationRequest }
export interface RuntimeExit { expected: boolean; message: string; stderr: string }

export interface ChatTabRuntimeOptions {
  command: AgentCommand;
  generation: number;
  requestTimeoutMs?: number;
  onUpdate: (update: SessionUpdate) => void;
  onState: (answeredPrompt?: string) => void;
  /** The agent started or ended a turn of its own; ending says how. */
  onOwnTurn?: (outcome: 'started' | 'end_turn' | 'cancelled' | 'error') => void;
  onExit: (exit: RuntimeExit) => void;
  /**
   * Full access through Pane (D-16): answer each approval with the agent's own "allow once"
   * option, never "allow always", and report it. A request with no such option shows as usual.
   */
  approveOnce?: () => boolean;
  /** Tell the agent Pane can run its terminal sign-in (ACP `auth.terminal`); only for agents launched as their own CLI. */
  terminalAuth?: boolean;
  /** How the agent's command list marks a skill (the agents config's `chat.skills`). */
  skills?: 'meta' | 'dollar';
  /** Advertise text-only follow-ups to agents that support ACP's draft capability. */
  promptSuggestions?: boolean;
  onApproved?: (request: RequestPermissionRequest, actor: 'pane' | 'you') => void;
}

/** ACP quota errors may carry a reset even when the adapter supplies no human-readable notice. */
export class ChatQuotaError extends PaneError {
  constructor(message: string, readonly resetsAt?: string) {
    super('CHAT_QUOTA_EXCEEDED', message, 'Wait for the limit to reset or switch agents.');
  }
}

/** ACP's JSON-RPC code for "authentication required". */
const AUTH_REQUIRED = RequestError.authRequired().code;
/** ACP's JSON-RPC code for "resource not found": a load of a conversation the agent doesn't have. */
const RESOURCE_NOT_FOUND = RequestError.resourceNotFound().code;
/** ACP's JSON-RPC code for "invalid params": a mode the agent does not offer in this session. */
const INVALID_PARAMS = RequestError.invalidParams().code;
const terminalSignIn = boundary.object({ args: boundary.optional(boundary.array(boundary.string)), env: boundary.optional(boundary.record(boundary.string)) });
const rpcError = boundary.object({ code: boundary.number, message: boundary.optional(boundary.string), data: boundary.optional(boundary.json) });
const missingResource = boundary.object({ sessionId: boundary.string, uri: boundary.optional(boundary.string) });
const endedSession = RequestError.internalError(undefined, 'The Claude Agent session has ended. Please start a new session.');

/**
 * Every failure that leaves the runtime is a PaneError. An ACP authRequired
 * error becomes CHAT_NOT_SIGNED_IN, which the tab shows as its sign-in state.
 */
export function chatFailure(cause: unknown, fallback: { code: string; next: string } = { code: 'CHAT_AGENT_FAILED', next: 'Press Restart.' }): PaneError {
  if (cause instanceof PaneError) return cause;
  const rpc = decodeOptionalBoundary(cause, rpcError);
  if (rpc?.code === -32003) {
    const resetsAt = decodeOptionalBoundary(rpc.data, boundary.object({ resetsAt: boundary.string }))?.resetsAt;
    return new ChatQuotaError(rpc.message ?? 'Quota exceeded', resetsAt);
  }
  if (rpc?.code === AUTH_REQUIRED) return new PaneError('CHAT_NOT_SIGNED_IN', 'The agent is not signed in on this machine.', 'Sign in with the agent\'s own login in a terminal tab, then press Retry.');
  // An agent's JSON-RPC `data` often says what is wrong (a missing provider, a bad setting).
  const detail = decodeOptionalBoundary(rpc?.data, boundary.string) ?? decodeOptionalBoundary(rpc?.data, boundary.object({ message: boundary.string }))?.message;
  return new PaneError(fallback.code, `The agent reported an error: ${reasonOf(cause)}${detail ? ` (${detail})` : ''}.`, fallback.next);
}

export function isAuthRequired(error: PaneError): boolean { return error.code === 'CHAT_NOT_SIGNED_IN'; }

/** claude-agent-acp's extension: stops a task; for the task of an agent's own turn, it interrupts the turn. */
const ASYNC_TASK_STOP = '_session/async_task/stop';
const OWN_TURN_ENDS = new Set(['completed', 'failed', 'stopped']);
const asyncTaskUpdate = boundary.object({
  sessionUpdate: boundary.enumeration('async_task_spawned', 'async_task_progress', 'async_task_state_update'),
  asyncTaskId: boundary.string, taskType: boundary.optional(boundary.string), state: boundary.optional(boundary.string),
  name: boundary.optional(boundary.string), description: boundary.optional(boundary.string), canStop: boundary.optional(boundary.boolean),
});
/** claude-agent-acp's mark on a skill, for a client that announced the air extension. Its SKILL.md path stays here. */
const skillMeta = boundary.object({ jetbrains: boundary.object({ air: boundary.object({ kind: boundary.literal('skill') }) }) });
const stopResult = boundary.object({ stopped: boundary.optional(boundary.boolean) });
/**
 * ACP's steering extension (claude-agent-acp, codex-acp): delivers a message into the running turn,
 * so the turn, its subagents and its background tasks go on. Advertised in `initialize`'s `_meta.steering`.
 */
const STEER = '_session/steering';
const steeringMeta = boundary.object({ steering: boundary.object({ supported: boundary.optional(boundary.boolean) }) });
const steerResult = boundary.object({ outcome: boundary.string });
/** The bundled adapters send this on session_info_update, alongside unrelated session metadata. */
const suggestionMeta = boundary.object({
  promptSuggestions: boundary.object({ suggestions: boundary.array(boundary.object({ text: boundary.string })) }),
});
const ignoredValue: BoundarySchema<undefined> = { decode: () => undefined };
const textSuggestion = boundary.object({ prompt: boundary.array(boundary.object({ type: boundary.literal('text'), text: boundary.string })) });
/** ACP's draft format. Never offer part of a prompt that also needs a file, image or other block. */
const suggestionUpdate = boundary.object({
  sessionUpdate: boundary.literal('prompt_suggestions_update'),
  suggestions: boundary.array(boundary.union(textSuggestion, ignoredValue)),
});
/** Live conversation updates that supersede any earlier prediction candidate. */
const TURN_PROGRESS_UPDATES = new Set<SessionUpdate['sessionUpdate']>([
  'user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan',
]);
/**
 * The pinned SDK rejects async tasks and draft prompt suggestions. Route them under
 * a method of Pane's own, in order with the updates around them, checking only shallow
 * discriminators so deeply nested or malformed metadata never breaks the stream.
 */
const EXTENSION_NOTIFICATION = '_pane/session_extension';
const extensionHeader = boundary.object({
  method: boundary.literal('session/update'),
  params: boundary.object({
    sessionId: boundary.string,
    update: boundary.object({
      sessionUpdate: boundary.enumeration('async_task_spawned', 'async_task_progress', 'async_task_state_update', 'prompt_suggestions_update'),
    }),
  }),
});
const extensionParams = boundary.object({ sessionId: boundary.string, update: boundary.union(asyncTaskUpdate, suggestionUpdate) });
function withSessionExtensions(stream: Stream): Stream {
  return {
    writable: stream.writable,
    readable: stream.readable.pipeThrough(new TransformStream<AnyMessage, AnyMessage>({
      transform(message, controller) {
        // SAFETY: only the method changes, on a message just checked to be a notification.
        controller.enqueue(decodeOptionalBoundary(message, extensionHeader) ? { ...message, method: EXTENSION_NOTIFICATION } as AnyMessage : message);
      },
    })),
  };
}
type AsyncTaskUpdate = { sessionUpdate: string; asyncTaskId: string; taskType?: string; state?: string; name?: string; description?: string; canStop?: boolean };

function normalizeFolder(folder: string): string {
  try { folder = realpathSync.native(folder); }
  catch { folder = path.resolve(folder); }
  return process.platform === 'win32' ? folder.toLowerCase() : folder;
}

/**
 * One chat tab's ACP client connection to its adapter process. It never holds
 * a terminal and never hands its session to one (D-20).
 */
export class ChatTabRuntime {
  private readonly process: AgentProcess;
  private connection?: ClientConnection;
  private initialization?: InitializeResponse;
  private sessionId?: string;
  private sessionRequest?: NewSessionRequest;
  private configOptions: SessionConfigOption[] = [];
  private availableCommands: ChatTabCommand[] = [];
  /** The adapter's last `usage_update`; a new conversation has none until it reports. */
  private contextUsage?: ChatTabContextUsage;
  private suggestion?: string;
  /** False after a turn ends cancelled or failed so late predictions never surface until the next turn. */
  private acceptSuggestions = true;
  /** Background work beside the turns (claude-agent-acp's async tasks other than a turn of its own). */
  private readonly backgroundTasks = new Map<string, ChatTabTask>();
  private readonly permissionRequests = new Map<string, { permission: PendingPermission; resolve: (response: RequestPermissionResponse) => void }>();
  private readonly questionRequests = new Map<string, { question: PendingQuestion; resolve: (response: CreateElicitationResponse) => void }>();
  private running = false;
  /** A turn the agent started by itself, with no prompt open (D-193). */
  private ownTurn?: string;
  private opening = false;
  private early: SessionNotification[] = [];
  private stopping = false;
  private sequence = 0;

  constructor(private readonly options: ChatTabRuntimeOptions) {
    this.process = new AgentProcess(options.command, output => this.checkWorkerExit(output));
  }

  /** claude-agent-acp reports a worker exit even when idle and keeps serving ACP. */
  private checkWorkerExit(output: string): void {
    if (!this.sessionId || this.stopping || this.initialization?.agentInfo?.name !== '@agentclientprotocol/claude-agent-acp') return;
    if (('\n' + output).includes(`\nSession ${this.sessionId}: Claude Agent process died:`)) this.sessionExited();
  }

  private sessionExited(): void {
    if (!this.isAlive()) return;
    this.options.onExit({ expected: false, message: 'The agent process exited.', stderr: '' });
  }

  get generation(): number { return this.options.generation; }
  get pid(): number | undefined { return this.process.pid; }
  get session(): string | undefined { return this.sessionId; }
  isRunning(): boolean { return this.running; }
  /** The agent is working on a turn of its own, for example after a background task finished. */
  isWorkingAlone(): boolean { return this.ownTurn !== undefined; }
  isAlive(): boolean { return this.process.running && !this.stopping; }
  supportsImages(): boolean { return this.initialization?.agentCapabilities?.promptCapabilities?.image === true; }
  canLoad(): boolean { return this.initialization?.agentCapabilities?.loadSession === true; }
  canList(): boolean { return Boolean(this.initialization?.agentCapabilities?.sessionCapabilities?.list); }
  canSteer(): boolean { return decodeOptionalBoundary(this.initialization?._meta, steeringMeta)?.steering.supported === true; }

  /**
   * The agent's saved conversations in `cwd` (ACP session/list), following its cursor to the end.
   * `complete` is false when Pane stopped at `limit` conversations, so later ones were not listed (review F-4).
   */
  async list(cwd: string, limit = CHAT_CONVERSATION_LIMIT): Promise<{ sessions: SessionInfo[]; complete: boolean }> {
    if (!this.canList()) throw new PaneError('CHAT_LIST_UNSUPPORTED', 'This agent adapter cannot list saved conversations.', 'Update Pane, or keep working in this conversation.');
    const target = normalizeFolder(cwd);
    const sessions: SessionInfo[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    // Every page is asked for at most once; an adapter that repeats a cursor has nothing further to give.
    do {
      if (cursor) seen.add(cursor);
      const response = await this.bounded(this.agent().request(methods.agent.session.list, cursor ? { cwd, cursor } : { cwd })).catch(error => { throw chatFailure(error, { code: 'CHAT_LIST_FAILED', next: 'Try again, or keep working in this conversation.' }); });
      for (const session of response.sessions) {
        // Native ACP servers such as `agy acp` return conversations across all folders even when `cwd` is sent.
        if (!session.cwd || normalizeFolder(session.cwd) === target) sessions.push(session);
      }
      cursor = response.nextCursor ?? undefined;
    } while (cursor && !seen.has(cursor) && sessions.length < limit);
    const complete = !(cursor && !seen.has(cursor)) && sessions.length <= limit;
    return { sessions: sessions.slice(0, limit), complete };
  }

  async start(): Promise<InitializeResponse> {
    await this.process.started();
    this.connection = client({ name: 'pane' })
      .onNotification(methods.client.session.update, ({ params }) => {
        // An adapter may send updates (its command list) before Pane has read the
        // session/new reply that names the session; hold them until it has.
        if (this.opening && !this.sessionId) { this.early.push(params); return; }
        this.receive(params);
      })
      .onRequest(methods.client.session.requestPermission, ({ params, signal }) => {
        if (params.sessionId !== this.sessionId || signal.aborted) return { outcome: { outcome: 'cancelled' } };
        const once = this.options.approveOnce?.() ? params.options.find(option => option.kind === 'allow_once') : undefined;
        if (once) {
          this.options.onApproved?.(params, 'pane');
          return { outcome: { outcome: 'selected', optionId: once.optionId } };
        }
        const id = `${this.options.generation}:p${++this.sequence}`;
        return new Promise<RequestPermissionResponse>(resolve => {
          const abort = () => { this.permissionRequests.delete(id); resolve({ outcome: { outcome: 'cancelled' } }); this.options.onState(); };
          signal.addEventListener('abort', abort, { once: true });
          this.permissionRequests.set(id, { permission: { id, request: params }, resolve: response => { signal.removeEventListener('abort', abort); resolve(response); } });
          this.options.onState();
        });
      })
      .onRequest(methods.client.elicitation.create, ({ params, signal }) => {
        if (params.mode !== 'form' || ('sessionId' in params && params.sessionId !== this.sessionId) || signal.aborted) return { action: 'decline' };
        const id = `${this.options.generation}:q${++this.sequence}`;
        return new Promise<CreateElicitationResponse>(resolve => {
          const abort = () => { this.questionRequests.delete(id); resolve({ action: 'cancel' }); this.options.onState(); };
          signal.addEventListener('abort', abort, { once: true });
          this.questionRequests.set(id, { question: { id, request: params }, resolve: response => { signal.removeEventListener('abort', abort); resolve(response); } });
          this.options.onState();
        });
      })
      .onNotification(EXTENSION_NOTIFICATION, { parse: value => decodeOptionalBoundary(value, extensionParams) }, ({ params }) => {
        if (!params || params.sessionId !== this.sessionId || this.stopping) return;
        const { update } = params;
        if (update.sessionUpdate !== 'prompt_suggestions_update') return this.asyncTask(update);
        for (const entry of update.suggestions) {
          const text = entry?.prompt.map(block => block.text).join('\n').trim();
          if (text) return this.setSuggestion(text);
        }
        this.setSuggestion(undefined);
      })
      .connect(withSessionExtensions(this.process.stream));
    void this.process.exited.then(exit => {
      this.withdraw();
      this.running = false;
      this.suggestion = undefined;
      this.ownTurn = undefined;
      this.backgroundTasks.clear();
      const expected = this.stopping;
      const reason = exit.error ? exit.error.message : exit.signal ? `was stopped by ${exit.signal}` : `exited with code ${exit.code}`;
      this.options.onExit({ expected, message: `The agent ${reason}.`, stderr: this.process.stderrTail() });
    });
    try {
      const clientCapabilities: ClientCapabilities = { elicitation: { form: {} }, _meta: { terminal_output_delta: true, jetbrains: { air: { version: 1, capabilities: ['asyncTasks'] } } } };
      clientCapabilities.session = { cursors: {}, ...(this.options.promptSuggestions !== false && { promptSuggestions: {} }) };
      if (this.options.terminalAuth) clientCapabilities.auth = { terminal: true };
      this.initialization = await this.bounded(this.connection.agent.request(methods.agent.initialize, {
        protocolVersion: 1,
        clientInfo: { name: 'pane', version: '1' },
        // Form elicitation lets Claude ask AskUserQuestion and plan questions as cards.
        // terminal_output_delta: claude-agent-acp streams command output into the step's row.
        // asyncTasks: ACP has no session state, so this is the only sign that claude-agent-acp works on a turn of its own.
        clientCapabilities,
      }));
    } catch (error) {
      const stderr = this.process.stderrTail().split('\n').filter(Boolean).at(-1);
      const failure = chatFailure(error, { code: 'CHAT_ADAPTER_START_FAILED', next: 'Press Restart. If it fails again, check that the agent is installed on this machine.' });
      throw stderr && failure.code === 'CHAT_ADAPTER_START_FAILED' ? new PaneError(failure.code, `${failure.message} Last output: ${stderr}`, failure.next) : failure;
    }
    return this.initialization;
  }

  /** The agent's reply to initialize: its capabilities, sign-in methods and name. */
  get initialized(): InitializeResponse | undefined { return this.initialization; }

  /** The agent's terminal sign-in (ACP terminal auth method): arguments for its own command. */
  terminalSignIn(): TerminalSignIn | undefined {
    for (const method of this.initialization?.authMethods ?? []) {
      // Checked here: an agent's reply is untrusted, and a malformed one falls back to the config's sign-in.
      if (!('type' in method) || method.type !== 'terminal') continue;
      const decoded = decodeOptionalBoundary(method, terminalSignIn);
      if (!decoded) return undefined;
      const signIn: TerminalSignIn = { args: decoded.args ?? [] };
      if (decoded.env) signIn.env = decoded.env;
      return signIn;
    }
    return undefined;
  }

  async create(request: NewSessionRequest): Promise<NewSessionResponse> {
    this.acceptSuggestions = true;
    this.setSuggestion(undefined);
    this.opening = true;
    let response: NewSessionResponse;
    try {
      response = await this.bounded(this.agent().request(methods.agent.session.new, request)).catch(error => { throw chatFailure(error); });
    } finally { this.opening = false; }
    this.sessionRequest = request;
    this.sessionId = response.sessionId;
    // The exit on stderr can arrive before session/new names the session on stdout.
    this.checkWorkerExit(this.process.stderrTail());
    this.configOptions = response.configOptions ?? [];
    for (const params of this.early.splice(0)) this.receive(params);
    this.options.onState();
    return response;
  }

  /** Loads a saved conversation; the agent replays its history as updates before this resolves. */
  async load(request: LoadSessionRequest, forEdit = false): Promise<LoadSessionResponse> {
    if (!this.canLoad()) throw new PaneError('CHAT_LOAD_UNSUPPORTED', 'This agent adapter cannot reopen a saved conversation.', 'Start a new chat tab, or update the adapter.');
    this.acceptSuggestions = true;
    this.setSuggestion(undefined);
    this.sessionRequest = request;
    this.sessionId = request.sessionId;
    this.opening = true;
    // Ordinary history replay can take as long as necessary. A modal edit waits for the load.
    const loading = this.agent().request(methods.agent.session.load, request);
    const response = await (forEdit ? this.bounded(loading) : loading).catch(error => {
      throw chatFailure(error, decodeOptionalBoundary(error, rpcError)?.code === RESOURCE_NOT_FOUND ? { code: 'CHAT_CONVERSATION_NOT_FOUND', next: 'Press Restart.' } : undefined);
    }).finally(() => { this.opening = false; });
    this.configOptions = response.configOptions ?? [];
    this.options.onState();
    return response;
  }

  canFork(): boolean {
    return !!this.initialization?.agentCapabilities?.sessionCapabilities?.fork && this.canLoad();
  }

  /** ACP copies the history before the cursor. The source stays open until the host switches. */
  async fork(cursorId: string): Promise<string> {
    if (!this.canFork() || !this.sessionId || !this.sessionRequest || !cursorId) {
      throw new PaneError('CHAT_EDIT_UNAVAILABLE', 'This agent cannot continue from that message.', 'Keep working in this conversation.');
    }
    const result = await this.bounded(this.agent().request(methods.agent.session.fork, {
      ...this.sessionRequest, sessionId: this.sessionId, cursorId,
    })).catch(error => { throw chatFailure(error, { code: 'CHAT_FORK_FAILED', next: 'Try editing again or continue in the original conversation.' }); });
    if (!result.sessionId || result.sessionId === this.sessionId) throw new PaneError('CHAT_FORK_FAILED', 'The agent did not create a new conversation.', 'Try editing again.');
    return result.sessionId;
  }

  async prompt(content: ContentBlock[]): Promise<PromptResponse> {
    if (!this.sessionId) throw new PaneError('CHAT_NOT_READY', 'The conversation has not started yet. Nothing was sent.', 'Wait for the tab to finish starting.');
    if (this.running) throw new PaneError('CHAT_TURN_RUNNING', 'The agent is already working. Nothing was sent.', 'Wait for the turn to end, or press Stop.');
    this.running = true;
    this.suggestion = undefined;
    this.acceptSuggestions = true;
    this.options.onState();
    let succeeded = false;
    try {
      const response = await this.agent().request(methods.agent.session.prompt, { sessionId: this.sessionId, prompt: content }).catch(error => {
        // An adapter can also close the query without logging a crash. Only a missing
        // session ends the chat. A missing file or other resource fails just this turn.
        const rpc = decodeOptionalBoundary(error, rpcError);
        const missing = rpc?.code === RESOURCE_NOT_FOUND && decodeOptionalBoundary(rpc.data, missingResource);
        if ((missing && missing.uri === undefined && missing.sessionId === this.sessionId)
          || (rpc?.code === endedSession.code && rpc.message === endedSession.message)) this.sessionExited();
        throw chatFailure(error, { code: 'CHAT_TURN_FAILED', next: 'Send the message again, or press Restart if the agent stopped.' });
      });
      succeeded = response.stopReason !== 'cancelled';
      return response;
    } finally {
      this.running = false;
      if (!succeeded) {
        this.suggestion = undefined;
        this.acceptSuggestions = false;
      }
      this.options.onState();
    }
  }

  /**
   * Delivers `content` into the running turn: `injected`. `promptRequired` when no turn is running,
   * so the caller sends it as a prompt; anything else (codex-acp's `failed`) delivered nothing.
   */
  async steer(content: ContentBlock[]): Promise<string> {
    if (!this.sessionId) throw new PaneError('CHAT_NOT_READY', 'The conversation has not started yet. Nothing was sent.', 'Wait for the tab to finish starting.');
    const result = await this.bounded(this.agent().request(STEER, { sessionId: this.sessionId, prompt: content, _meta: { steering: { idleBehavior: 'promptRequired' } } }))
      .catch(error => { throw chatFailure(error, { code: 'CHAT_STEER_FAILED', next: 'The message stays queued and is sent when the turn ends.' }); });
    const { outcome } = decodeBoundary(result, steerResult);
    if (outcome === 'injected') this.setSuggestion(undefined);
    return outcome;
  }

  async cancel(): Promise<void> {
    this.withdraw();
    this.setSuggestion(undefined);
    if (!this.sessionId || !this.process.running) return;
    if (this.ownTurn && !this.running) { await this.bounded(this.agent().request(ASYNC_TASK_STOP, { sessionId: this.sessionId, asyncTaskId: this.ownTurn })).catch(error => { throw chatFailure(error); }); return; }
    await this.agent().notify(methods.agent.session.cancel, { sessionId: this.sessionId });
  }

  permissions(): PendingPermission[] { return [...this.permissionRequests.values()].map(entry => entry.permission); }
  questions(): PendingQuestion[] { return [...this.questionRequests.values()].map(entry => entry.question); }

  answerPermission(id: string, optionId: string): void {
    const pending = this.permissionRequests.get(id);
    if (!pending) throw new PaneError('CHAT_PERMISSION_ALREADY_ANSWERED', 'This approval was already answered or withdrawn. Nothing was sent.', 'Look at the conversation for the agent\'s current request.');
    const selected = pending.permission.request.options.find(option => option.optionId === optionId);
    if (!selected) {
      throw new PaneError('CHAT_PERMISSION_OPTION_INVALID', 'That answer is not one of the choices the agent offered. Nothing was sent.', 'Pick one of the shown choices.');
    }
    if (selected.kind.startsWith('allow')) this.options.onApproved?.(pending.permission.request, 'you');
    this.permissionRequests.delete(id);
    pending.resolve({ outcome: { outcome: 'selected', optionId } });
    this.options.onState(id);
  }

  answerQuestion(id: string, response: CreateElicitationResponse): void {
    const pending = this.questionRequests.get(id);
    if (!pending) throw new PaneError('CHAT_QUESTION_ALREADY_ANSWERED', 'This question was already answered or withdrawn. Nothing was sent.', 'Look at the conversation for the agent\'s current question.');
    this.questionRequests.delete(id);
    pending.resolve(response);
    this.options.onState(response.action === 'cancel' ? undefined : id);
  }

  async configure(configId: string, value: string): Promise<void> {
    if (!this.sessionId) throw new PaneError('CHAT_NOT_READY', 'The conversation has not started yet. Nothing changed.', 'Wait for the tab to finish starting.');
    const option = this.configOptions.find(entry => entry.id === configId);
    const values = option?.type === 'select' ? option.options.flatMap(entry => 'group' in entry ? entry.options.map(choice => choice.value) : [entry.value]) : [];
    if (!values.includes(value)) throw new PaneError('CHAT_CONFIG_UNSUPPORTED', `The agent does not offer "${value}" for ${option?.name ?? configId}. Nothing changed.`, 'Pick one of the listed choices.');
    const result = await this.bounded(this.agent().request(methods.agent.session.setConfigOption, { sessionId: this.sessionId, configId, value }));
    this.configOptions = result.configOptions;
    this.options.onState();
  }

  /** Selects a session mode (ACP session/set_mode), such as a profile's bypassPermissions. */
  async setMode(modeId: string): Promise<void> {
    if (!this.sessionId) throw new PaneError('CHAT_NOT_READY', 'The conversation has not started yet. The mode was not set.', 'Wait for the tab to finish starting.');
    await this.bounded(this.agent().request(methods.agent.session.setMode, { sessionId: this.sessionId, modeId })).catch(error => {
      const unavailable = decodeOptionalBoundary(error, rpcError)?.code === INVALID_PARAMS;
      throw chatFailure(error, { code: unavailable ? 'CHAT_MODE_UNAVAILABLE' : 'CHAT_MODE_REFUSED', next: 'Press Restart. If it fails again, check the profile\'s permission mode.' });
    });
    this.options.onState();
  }

  controls(): AgentChatConfigOption[] {
    return this.configOptions.flatMap(option => {
      if (option.type !== 'select') return [];
      const control: AgentChatConfigOption = {
        id: option.id, name: option.name, currentValue: option.currentValue,
        options: option.options.flatMap(entry => 'group' in entry ? entry.options : [entry]).map(choice => ({ value: choice.value, name: choice.name })),
      };
      // The composer places mode, model and effort by ACP's category.
      if (option.category) control.category = option.category;
      return [control];
    });
  }

  commands(): ChatTabCommand[] { return this.availableCommands; }
  promptSuggestion(): string | undefined { return this.suggestion; }
  usage(): ChatTabContextUsage | undefined { return this.contextUsage ? { ...this.contextUsage } : undefined; }
  tasks(): ChatTabTask[] { return [...this.backgroundTasks.values()].map(task => ({ ...task })); }

  /** Stops one background task (claude-agent-acp's `_session/async_task/stop`); the turn goes on. */
  async stopTask(taskId: string): Promise<void> {
    if (!this.backgroundTasks.has(taskId) || !this.sessionId) throw new PaneError('CHAT_TASK_NOT_RUNNING', 'That background task is no longer running; it already finished or was stopped.', 'Look at the conversation for what it did.');
    const result = await this.bounded(this.agent().request(ASYNC_TASK_STOP, { sessionId: this.sessionId, asyncTaskId: taskId })).catch(error => { throw chatFailure(error); });
    if (decodeOptionalBoundary(result, stopResult)?.stopped === false) {
      throw new PaneError('CHAT_TASK_NOT_STOPPED', 'The agent did not stop that background task; it may be finishing, or it cannot be stopped from here.', 'Wait for it to end, or ask the agent to stop it.');
    }
  }

  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.setSuggestion(undefined);
    this.withdraw();
    try {
      if (this.sessionId && this.process.running && this.initialization?.agentCapabilities?.sessionCapabilities?.close) {
        await this.bounded(this.agent().request(methods.agent.session.close, { sessionId: this.sessionId }), 2000).catch(() => undefined);
      }
    } finally {
      this.connection?.close();
      await this.process.stop();
    }
  }

  stderr(): string { return this.process.stderrTail(); }

  /** Whether the adapter process ends within `ms`: a turn that fails as its process dies stopped because it exited. */
  async exitsWithin(ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exited = await Promise.race([this.process.exited.then(() => true), new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), ms); })]);
    if (timer) clearTimeout(timer);
    return exited;
  }

  private setSuggestion(text: string | undefined): void {
    // A prediction belongs to the live turn, never to a replay during session/load or after a cancelled/failed turn.
    if (this.opening || (text !== undefined && !this.acceptSuggestions) || this.suggestion === text) return;
    this.suggestion = text;
    this.options.onState();
  }

  private receive(params: SessionNotification): void {
    if (params.sessionId !== this.sessionId || this.stopping) return;
    const update = params.update;
    if (update.sessionUpdate === 'cursor_update' && !this.canFork()) return;
    if (update.sessionUpdate === 'session_info_update') {
      const meta = decodeOptionalBoundary(update._meta, suggestionMeta);
      if (meta) this.setSuggestion(meta.promptSuggestions.suggestions[0]?.text.trim() || undefined);
      return;
    }
    if (TURN_PROGRESS_UPDATES.has(update.sessionUpdate)) this.setSuggestion(undefined);
    if (update.sessionUpdate === 'config_option_update') { this.configOptions = update.configOptions; this.options.onState(); }
    if (update.sessionUpdate === 'usage_update') { this.contextUsage = { used: update.used, size: update.size }; this.options.onState(); }
    if (update.sessionUpdate === 'available_commands_update') {
      this.availableCommands = update.availableCommands.map(command => {
        const entry: ChatTabCommand = { name: command.name, description: command.description, hint: command.input && 'hint' in command.input ? command.input.hint : undefined };
        if (this.marksSkill(command)) entry.skill = true;
        return entry;
      });
      this.options.onState();
    }
    this.options.onUpdate(update);
  }

  private marksSkill(command: AvailableCommand): boolean {
    if (this.options.skills === 'dollar') return command.name.startsWith('$');
    return this.options.skills === 'meta' && decodeOptionalBoundary(command._meta, skillMeta) !== undefined;
  }

  /**
   * Background work has its own lifecycle and no row in the conversation: a turn of the agent's
   * own gates the queue, and any other task is listed beside the conversation until it ends.
   */
  private asyncTask(task: AsyncTaskUpdate): void {
    if (task.sessionUpdate === 'async_task_spawned' && task.taskType === 'turn') {
      this.ownTurn = task.asyncTaskId;
      this.suggestion = undefined;
      this.acceptSuggestions = true;
      this.options.onOwnTurn?.('started');
    } else if (task.sessionUpdate === 'async_task_state_update' && task.asyncTaskId === this.ownTurn && OWN_TURN_ENDS.has(task.state ?? '')) {
      this.ownTurn = undefined;
      const outcome = task.state === 'completed' ? 'end_turn' : task.state === 'stopped' ? 'cancelled' : 'error';
      if (outcome !== 'end_turn') {
        this.suggestion = undefined;
        this.acceptSuggestions = false;
      }
      this.options.onOwnTurn?.(outcome);
    } else if (task.sessionUpdate === 'async_task_spawned' && !OWN_TURN_ENDS.has(task.state ?? '')) {
      const entry: ChatTabTask = { id: task.asyncTaskId, kind: task.taskType ?? 'task', startedAt: new Date().toISOString() };
      const title = task.description ?? task.name;
      if (title) entry.title = title;
      if (task.canStop === false) entry.canStop = false;
      this.backgroundTasks.set(task.asyncTaskId, entry);
      this.options.onState();
    } else if (task.sessionUpdate === 'async_task_progress') {
      const known = this.backgroundTasks.get(task.asyncTaskId);
      if (!known || !task.description || known.title === task.description) return;
      this.backgroundTasks.set(task.asyncTaskId, { ...known, title: task.description });
      this.options.onState();
    } else if (task.sessionUpdate === 'async_task_state_update' && OWN_TURN_ENDS.has(task.state ?? '') && this.backgroundTasks.delete(task.asyncTaskId)) {
      this.options.onState();
    }
  }

  private agent(): ClientConnection['agent'] {
    if (!this.connection) throw new PaneError('CHAT_NOT_READY', 'The agent adapter has not started.', 'Press Restart.');
    return this.connection.agent;
  }

  private withdraw(): void {
    for (const entry of this.permissionRequests.values()) entry.resolve({ outcome: { outcome: 'cancelled' } });
    for (const entry of this.questionRequests.values()) entry.resolve({ action: 'cancel' });
    const changed = this.permissionRequests.size + this.questionRequests.size > 0;
    this.permissionRequests.clear();
    this.questionRequests.clear();
    if (changed) this.options.onState();
  }


  private async bounded<T>(operation: Promise<T>, ms = this.options.requestTimeoutMs ?? 60_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([operation, new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new PaneError('CHAT_ADAPTER_TIMEOUT', 'The agent adapter did not answer in time.', 'Press Restart to start it again.')), ms);
      })]);
    } finally { if (timer) clearTimeout(timer); }
  }
}
