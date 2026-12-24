import type { ChatTabClient } from '../../../../shared/types/chatTab';
import { conversationMarkdown } from '../../../../shared/chatTabMarkdown';
import { chatTurns } from '../../../../shared/chatTabPresentation';
import { chatTabViewer } from '../../../../shared/chatTabViewer';
import { showActionError } from '../../stores/errorStore';
import { copyLoading } from '../../utils/copyText';

/** Copies a chat's whole conversation as Markdown, not only the messages on screen; the tab needn't be open. */
export async function copyConversation(client: ChatTabClient, panelId: string, agentName: string): Promise<void> {
  const load = async () => {
    const viewer = chatTabViewer(client, panelId);
    const messages = await viewer.allMessages();
    if (messages.length === 0) throw new Error('This chat has no messages yet.');
    const status = viewer.snapshot().view?.status;
    return conversationMarkdown(chatTurns(messages, { running: status === 'working' || status === 'blocked' }), agentName);
  };
  await copyLoading(load()).catch(error => showActionError('Could not copy the conversation', error));
}
