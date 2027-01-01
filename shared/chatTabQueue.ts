import { PaneError } from './paneError';
import type { ChatTabClient, ChatTabQueuedPrompt } from './types/chatTab';

/** The computer's record of a message that was taken off the queue. A turn that failed is recorded as failed too, with another reason. */
export const REMOVED_FROM_QUEUE = 'Removed from the queue before it was sent.';

/** Nobody could say whether the message left the queue. Its words may be nowhere else by then: show this where the chat's next read doesn't clear it. */
export class QueuedWordsError extends PaneError {
  constructor(text: string) {
    super('CHAT_QUEUE_UNKNOWN', `Pane couldn’t tell whether this message left the queue. If it is no longer there, copy its words from here: ${text}`);
  }
}

/**
 * Takes a queued message off the queue, to edit it. One the agent has meanwhile taken is refused, so its
 * words can't be sent twice. When only the computer's answer got lost, its record of the message says it is off;
 * when that can't be read either, it throws a QueuedWordsError.
 */
export async function takeOffQueue(client: Pick<ChatTabClient, 'unqueue' | 'receipt'>, panelId: string, { operationId, text }: Pick<ChatTabQueuedPrompt, 'operationId' | 'text'>): Promise<void> {
  try {
    await client.unqueue(panelId, operationId);
  } catch (error) {
    const receipt = await client.receipt(panelId, operationId).catch(() => { throw new QueuedWordsError(text); });
    if (receipt?.state !== 'failed' || receipt.error !== REMOVED_FROM_QUEUE) throw error;
  }
}
