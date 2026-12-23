import type { ChatTabViewer } from '@shared/chatTabViewer';

import { insertAtSelection } from '../composer/insertText';
import type { ChatDraftImage } from './chatComposer';

/** What another screen adds to a chat's unsent draft. */
export interface ChatDraftAddition {
  /** A first message that couldn't be sent (New Session). */
  text?: string;
  images: ChatDraftImage[];
  /** Open the keyboard on the box, for the person to go on typing (Ask about a file). */
  focus?: boolean;
}

/** Text and images other screens (the device tab's Screenshot to chat, New Session) added to a chat, waiting for its composer. */
const waiting = new Map<string, ChatDraftAddition>();
const listeners = new Set<() => void>();

/** Adds to a chat's unsent draft: its composer takes it when shown, now or later. */
export function addToChatDraft(chatPanelId: string, { text, images, focus }: ChatDraftAddition): void {
  const before = waiting.get(chatPanelId);
  const words = [before?.text, text].filter(Boolean).join('\n');
  waiting.set(chatPanelId, { ...(words ? { text: words } : null), images: [...(before?.images ?? []), ...images], ...(focus || before?.focus ? { focus: true } : null) });
  for (const listener of listeners) listener();
}

export function addChatImage(chatPanelId: string, image: ChatDraftImage): void {
  addToChatDraft(chatPanelId, { images: [image] });
}

/**
 * Takes what waits for `chatPanelId`. Its text goes to the end of the viewer's draft, which is saved
 * on the phone; the composer still has to show that `draft`, and take the images.
 */
export function takeChatDraftAddition(viewer: Pick<ChatTabViewer, 'snapshot' | 'setDraft'>, chatPanelId: string): { draft?: string; images: ChatDraftImage[]; focus?: boolean } {
  const { text, images, focus } = waiting.get(chatPanelId) ?? { images: [] };
  waiting.delete(chatPanelId);
  if (!text) return { images, focus };
  const draft = insertAtSelection(viewer.snapshot().draft, null, text).text;
  viewer.setDraft(draft);
  return { draft, images, focus };
}

/** Calls `listener` whenever something is added; returns the unsubscribe. */
export function onChatDraftAdded(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
