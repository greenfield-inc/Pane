import type { ChatTabViewer } from '@shared/chatTabViewer';

import { insertAtSelection } from '../composer/insertText';
import type { PickedFile } from '../upload/pickFiles';
import type { ChatDraftFile, ChatDraftImage } from './chatComposer';

/** What another screen adds to a chat's unsent draft. */
export interface ChatDraftAddition {
  /** A first message that couldn't be sent (New Session). */
  text?: string;
  images: ChatDraftImage[];
  /** Files already copied to the chat's computer. */
  files?: ChatDraftFile[];
  /** Files still on the phone, for the chat's screen to copy. */
  uploads?: PickedFile[];
  /** Open the keyboard on the box, for the person to go on typing (Ask about a file). */
  focus?: boolean;
}

/** What other screens (the device tab's Screenshot to chat, New Session) and finished uploads added to a chat, waiting for its composer. */
const waiting = new Map<string, ChatDraftAddition>();
const listeners = new Set<() => void>();

/** Adds to a chat's unsent draft: its composer takes it when shown, now or later. */
export function addToChatDraft(chatPanelId: string, { text, images, files = [], uploads = [], focus }: ChatDraftAddition): void {
  const before = waiting.get(chatPanelId);
  const words = [before?.text, text].filter(Boolean).join('\n');
  waiting.set(chatPanelId, {
    ...(words ? { text: words } : null), images: [...(before?.images ?? []), ...images],
    files: [...(before?.files ?? []), ...files], uploads: [...(before?.uploads ?? []), ...uploads],
    ...(focus || before?.focus ? { focus: true } : null),
  });
  for (const listener of listeners) listener();
}

export function addChatImage(chatPanelId: string, image: ChatDraftImage): void {
  addToChatDraft(chatPanelId, { images: [image] });
}

/**
 * Takes what waits for `chatPanelId`. Its text goes to the end of the viewer's draft, which is saved
 * on the phone; the composer still has to show that `draft`, and take the images and files.
 */
export function takeChatDraftAddition(viewer: Pick<ChatTabViewer, 'snapshot' | 'setDraft'>, chatPanelId: string): { draft?: string } & Required<Pick<ChatDraftAddition, 'images' | 'files' | 'uploads'>> & Pick<ChatDraftAddition, 'focus'> {
  const { text, images, files = [], uploads = [], focus } = waiting.get(chatPanelId) ?? { images: [] };
  waiting.delete(chatPanelId);
  if (!text) return { images, files, uploads, focus };
  const draft = insertAtSelection(viewer.snapshot().draft, null, text).text;
  viewer.setDraft(draft);
  return { draft, images, files, uploads, focus };
}

/** How many picks, drops and shares are still being read for each chat, whether or not it is shown. */
const reading = new Map<string, number>();
const readers = new Set<() => void>();

/** Runs `read`, which picks or reads what goes in a chat's draft; `chatIsReading` until it ends, however it ends. */
export async function readForChat(chatPanelId: string, read: () => Promise<void>): Promise<void> {
  const count = (by: number) => {
    reading.set(chatPanelId, (reading.get(chatPanelId) ?? 0) + by);
    for (const listener of readers) listener();
  };
  count(1);
  try {
    await read();
  } finally {
    count(-1);
  }
}

export const chatIsReading = (chatPanelId: string): boolean => (reading.get(chatPanelId) ?? 0) > 0;

/** Calls `listener` whenever a read starts or ends; returns the unsubscribe. */
export function onChatReading(listener: () => void): () => void {
  readers.add(listener);
  return () => { readers.delete(listener); };
}

/** Calls `listener` whenever something is added; returns the unsubscribe. */
export function onChatDraftAdded(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
