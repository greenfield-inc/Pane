/**
 * The first message New sent with a Session, by its chat's panel. The computer starts the agent before
 * it hands the message over, so until the chat holds it, the screen shows it from here rather than
 * an empty conversation. Kept in memory only.
 */
const messages = new Map<string, string>();

export function noteFirstMessage(panelId: string, text: string): void {
  messages.set(panelId, text);
}

/** The message still on its way into this chat; nothing once the conversation or its queue has begun. */
export function firstMessageWaiting(panelId: string, chat: { rows: number; queued: number }): string | undefined {
  if (chat.rows === 0 && chat.queued === 0) return messages.get(panelId);
  messages.delete(panelId);
  return undefined;
}
