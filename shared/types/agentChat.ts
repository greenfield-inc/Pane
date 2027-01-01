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

/** The message with a streamed part added: text joins a last part of its kind. The message, its parts list and that part are new objects; every other part is kept. */
export function withStreamedPart(message: AgentChatMessage, part: AgentChatPart): AgentChatMessage {
  const parts = [...message.parts];
  const last = parts.at(-1);
  if ((part.type === 'text' || part.type === 'thought') && last?.type === part.type) parts[parts.length - 1] = { ...last, text: last.text + part.text };
  else parts.push(structuredClone(part));
  return { ...message, parts };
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

export interface AgentChatReceipt {
  operationId: string;
  generation: number;
  fingerprint: string;
  state: 'accepted' | 'completed' | 'failed';
  error?: string;
}
