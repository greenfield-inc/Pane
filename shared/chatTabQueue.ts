import type { ChatTabClient } from './types/chatTab';

/**
 * Takes a queued message off the queue, to edit it. One the agent has meanwhile taken is refused, so its
 * words can't be sent twice. When only the computer's answer got lost, its record of the message says it is off.
 */
export async function takeOffQueue(client: Pick<ChatTabClient, 'unqueue' | 'receipt'>, panelId: string, operationId: string): Promise<void> {
  try {
    await client.unqueue(panelId, operationId);
  } catch (error) {
    const receipt = await client.receipt(panelId, operationId).catch(() => undefined);
    if (receipt?.state !== 'failed') throw error;
  }
}
