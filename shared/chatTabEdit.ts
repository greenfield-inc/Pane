import type { AgentChatMessage } from './types/agentChat';
import type { ChatTabView } from './types/chatTab';
import { imageOf } from './chatTabPresentation';

export const EDIT_NOTICE = 'Your edit starts a new conversation with the messages before this one. Use /resume to reopen the original, including later messages. Files stay as they are. The agent can still change them when it responds.';

export function editGeneration(view: ChatTabView | undefined, generation: number | undefined) {
  if (view?.canEditMessages && view.status === 'idle' && view.generation === generation && !view.queue.length && !view.tasks?.length) return generation;
}

export function messageEdit(message: AgentChatMessage, generation: number) {
  const text = message.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
  const images = message.parts.some(part => part.type === 'content' && imageOf(part.content));
  return { generation, messageId: message.id, text, images };
}

export type MessageEdit = ReturnType<typeof messageEdit>;
