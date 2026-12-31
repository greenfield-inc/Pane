import type { ChatTabViewer } from '@shared/chatTabViewer';
import type { ChatTabSend } from '@shared/types/chatTab';

import { insertAtSelection } from '../composer/insertText';
import type { ChatDraftImage } from './chatComposer';
import type { ChatDraftFile } from './chatFiles';

/** What another screen adds to a chat's unsent draft. */
export interface ChatDraftAddition {
  /** A first message that couldn't be sent (New Session). */
  text?: string;
  images: ChatDraftImage[];
  /** Files already on the chat's computer. */
  files?: ChatDraftFile[];
  /** A first message the computer never confirmed (New Session): the chat checks or retries it, under its own ID. */
  unconfirmed?: ChatTabSend;
  /** Open the keyboard on the box, for the person to go on typing (Ask about a file). */
  focus?: boolean;
}

/** Text, images and files other screens (the device tab's Screenshot to chat, New Session) added to a chat, waiting for its composer. */
const waiting = new Map<string, ChatDraftAddition>();
const listeners = new Set<() => void>();

/** Adds to a chat's unsent draft: its composer takes it when shown, now or later. */
export function addToChatDraft(chatPanelId: string, { text, images, files, unconfirmed = waiting.get(chatPanelId)?.unconfirmed, focus }: ChatDraftAddition): void {
  const before = waiting.get(chatPanelId);
  const words = [before?.text, text].filter(Boolean).join('\n');
  waiting.set(chatPanelId, { ...(words ? { text: words } : null), images: [...(before?.images ?? []), ...images], files: [...(before?.files ?? []), ...(files ?? [])], ...(unconfirmed && { unconfirmed }), ...(focus || before?.focus ? { focus: true } : null) });
  for (const listener of listeners) listener();
}

export function addChatImage(chatPanelId: string, image: ChatDraftImage): void {
  addToChatDraft(chatPanelId, { images: [image] });
}

/**
 * Takes what waits for `chatPanelId`. Its text goes to the end of the viewer's draft, which is saved
 * on the phone; the composer still has to show that `draft`, and take the images and files. An
 * unconfirmed message becomes the viewer's pending send, or waits until the one it has is settled.
 */
export function takeChatDraftAddition(viewer: Pick<ChatTabViewer, 'snapshot' | 'setDraft' | 'setPendingDelivery'>, chatPanelId: string): { draft?: string; images: ChatDraftImage[]; files: ChatDraftFile[]; focus?: boolean } {
  const { text, images, files = [], unconfirmed, focus } = waiting.get(chatPanelId) ?? { images: [] };
  waiting.delete(chatPanelId);
  if (unconfirmed && viewer.snapshot().pendingDelivery) waiting.set(chatPanelId, { images: [], unconfirmed });
  else if (unconfirmed) viewer.setPendingDelivery(unconfirmed);
  if (!text) return { images, files, focus };
  const draft = insertAtSelection(viewer.snapshot().draft, null, text).text;
  viewer.setDraft(draft);
  return { draft, images, files, focus };
}

/** Calls `listener` whenever something is added; returns the unsubscribe. */
export function onChatDraftAdded(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
