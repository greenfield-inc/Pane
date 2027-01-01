import { firstPaintWindow, type ChatTabViewer } from '@shared/chatTabViewer';
import type { ChatTabView } from '@shared/types/chatTab';

/** How many chats read before anyone opened them keep their newest messages. */
const KEPT = 5;

/** By computer and panel, the most recently read last. Memory only: they go when the app quits, or with their computer. */
const chats = new Map<string, { view: ChatTabView; readAt: number }>();

const key = (hostId: string, panelId: string) => `${hostId}:${panelId}`;

/**
 * Keeps a chat's newest messages for when it opens. What it was asking is left out: by then it can be
 * answered, and the read that opening makes brings what still is.
 */
export function keepChatAhead(hostId: string, view: ChatTabView): void {
  const id = key(hostId, view.panelId);
  chats.delete(id);
  chats.set(id, { view: { ...firstPaintWindow(view), permissions: [], questions: [] }, readAt: performance.now() });
  for (const oldest of chats.keys()) {
    if (chats.size <= KEPT) break;
    chats.delete(oldest);
  }
}

/** Paints a chat that is opening with what was read ahead, once; messages it already holds stay. */
export function paintChatAhead(hostId: string, viewer: ChatTabViewer): void {
  const id = key(hostId, viewer.panelId);
  const ahead = chats.get(id);
  if (!ahead) return;
  chats.delete(id);
  viewer.prime(ahead.view, ahead.readAt);
}

/** Drops every chat of a computer that was removed or signed out. */
export function forgetChatsAhead(hostId: string): void {
  for (const id of chats.keys()) if (id.startsWith(`${hostId}:`)) chats.delete(id);
}
