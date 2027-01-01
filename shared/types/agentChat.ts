import type { JsonValue } from '../validation/boundaryDecoder';

export type AgentChatPart =
  | { type: 'text' | 'thought'; text: string }
  | { type: 'tool'; id: string; title: string; status: 'pending' | 'in_progress' | 'completed' | 'failed'; input?: JsonValue; output?: JsonValue; content?: JsonValue[]; kind?: string; locations?: JsonValue; terminal?: string;
      /** `pane`: Pane approved this step with the agent's "allow once", because the tab has full access. */
      approvedBy?: 'pane' | 'you' }
  | { type: 'content'; content: JsonValue };

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: AgentChatPart[];
  /** The agent offers a fork immediately before this user message. */
  editable?: true;
}

export interface AgentChatTranscript {
  panelId: string;
  generation: number;
  revision: number;
  messages: AgentChatMessage[];
}

export interface AgentChatEvent {
  panelId: string;
  generation: number;
  revision: number;
  change:
    | { type: 'append'; id: string; role: AgentChatMessage['role']; part: AgentChatPart }
    | { type: 'replace'; message: AgentChatMessage };
}

/** The message with a streamed part added: text joins a last part of its kind. The message, its parts list and that part are new objects; every other part is kept. */
export function withStreamedPart(message: AgentChatMessage, part: AgentChatPart): AgentChatMessage {
  const parts = [...message.parts];
  const last = parts.at(-1);
  if ((part.type === 'text' || part.type === 'thought') && last?.type === part.type) parts[parts.length - 1] = { ...last, text: last.text + part.text };
  else parts.push(structuredClone(part));
  return { ...message, parts };
}

export interface AgentChatApplyResult { transcript: AgentChatTranscript; resync: boolean }

/** A gap requires a host snapshot. Replayed events never append text twice. */
export function applyAgentChatEvent(transcript: AgentChatTranscript, event: AgentChatEvent): AgentChatApplyResult {
  if (event.panelId !== transcript.panelId || event.generation < transcript.generation) return { transcript, resync: false };
  if (event.generation > transcript.generation || event.revision > transcript.revision + 1) return { transcript, resync: true };
  if (event.revision <= transcript.revision) return { transcript, resync: false };
  const messages = [...transcript.messages];
  const change = event.change;
  const id = change.type === 'replace' ? change.message.id : change.id;
  const index = messages.findIndex(message => message.id === id);
  if (change.type === 'replace') {
    if (index === -1) messages.push(structuredClone(change.message));
    else messages[index] = structuredClone(change.message);
  } else {
    const message = withStreamedPart(index === -1 ? { id, role: change.role, parts: [] } : messages[index], change.part);
    if (index === -1) messages.push(message);
    else messages[index] = message;
  }
  return { transcript: { ...transcript, revision: event.revision, messages }, resync: false };
}

export type AgentInterface = 'terminal' | 'chat';
export interface AgentConversationRecord {
  panelId: string;
  workspaceId: string;
  provider: 'claude' | 'codex';
  nativeSessionId: string;
  generation: number;
  active: AgentInterface | 'stopped';
  preferred: AgentInterface;
  recovery?: string;
}

export interface AgentChatPermission {
  id: string;
  generation: number;
  title: string;
  toolCall: JsonValue;
  options: Array<{ optionId: string; name: string; kind: string }>;
}

/** An agent setting (an ACP select config option). `category` is ACP's hint: mode, model, thought_level, model_config or the adapter's own. */
export interface AgentChatConfigOption { id: string; name: string; category?: string; currentValue: string; options: Array<{ value: string; name: string }> }

export interface AgentChatView {
  panelId: string;
  conversation?: AgentConversationRecord;
  available: boolean;
  unavailableReason?: string;
  setupRequired: boolean;
  running: boolean;
  canAttachImages?: boolean;
  controls?: AgentChatConfigOption[];
  permissions: AgentChatPermission[];
  transcript?: AgentChatTranscript;
  configuration?: JsonValue;
  error?: string;
}

export interface AgentChatSend {
  generation: number;
  operationId: string;
  text: string;
  images?: Array<{ mimeType: string; data: string }>;
}

export interface AgentChatReceipt {
  operationId: string;
  generation: number;
  fingerprint: string;
  state: 'accepted' | 'completed' | 'failed';
  error?: string;
}

export interface AgentChatClient {
  onReconnect?(callback: () => void): () => void;
  get(panelId: string): Promise<AgentChatView>;
  setup(): Promise<{ installed: boolean }>;
  send(panelId: string, request: AgentChatSend): Promise<AgentChatReceipt>;
  receipt(panelId: string, operationId: string): Promise<AgentChatReceipt | undefined>;
  configure?(panelId: string, generation: number, configId: string, value: string): Promise<void>;
  cancel(panelId: string, generation: number): Promise<void>;
  permission(panelId: string, generation: number, requestId: string, optionId: string): Promise<void>;
  stop(panelId: string): Promise<void>;
  onEvent(callback: (event: AgentChatEvent) => void): () => void;
  onState(callback: (state: AgentChatView) => void): () => void;
}
