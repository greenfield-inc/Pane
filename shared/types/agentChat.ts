import type { JsonValue } from '../validation/boundaryDecoder';

export type AgentChatPart =
  | { type: 'text' | 'thought'; text: string }
  | { type: 'tool'; id: string; title: string; status: 'pending' | 'in_progress' | 'completed' | 'failed'; input?: JsonValue; output?: JsonValue; content?: JsonValue[]; kind?: string; locations?: JsonValue; terminal?: string;
      /** `pane`: Pane approved this step with the agent's "allow once", because the tab has full access. */
      approvedBy?: 'pane' }
  | { type: 'content'; content: JsonValue };

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: AgentChatPart[];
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
