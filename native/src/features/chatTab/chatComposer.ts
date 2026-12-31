import { sendShows, type ChatTabViewerState } from '@shared/chatTabViewer';
import type { AgentChatMessage } from '@shared/types/agentChat';
import type { ChatTabQueuedPrompt, ChatTabSend } from '@shared/types/chatTab';

/** The same limits desktop's composer puts on an attached image. */
export const CHAT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** The image types an agent reads, as desktop's composer accepts them. */
export const CHAT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

/** An image attached to the draft: what the thumbnail shows and what the message carries. */
export interface ChatDraftImage {
  key: string;
  uri: string;
  mimeType: string;
  /** The image's bytes, base64-encoded. */
  data: string;
}

/** A file on the chat's computer, attached to the draft: the message carries its path. */
export interface ChatDraftFile {
  name: string;
  mimeType: string;
  size: number;
  path: string;
}

/** The message's text with the paths of its files under it, as the desktop sends them. */
export function textWithPaths(text: string, paths: readonly string[]): string {
  return [text.trim() ? text : '', ...paths].filter(Boolean).join('\n');
}

/** Why an image can't be attached, or undefined when it can. */
export function chatImageProblem(image: { mimeType: string; size: number }): string | undefined {
  if (!(CHAT_IMAGE_TYPES as readonly string[]).includes(image.mimeType)) return 'Choose a PNG, JPEG, WebP or GIF image.';
  if (image.size > CHAT_IMAGE_MAX_BYTES) return 'Choose an image smaller than 5 MiB.';
  return undefined;
}

/** The message to send, or undefined when the draft has neither text nor an image. */
export function chatSendRequest(operationId: string, draft: string, images: readonly { mimeType: string; data: string }[]): ChatTabSend | undefined {
  const text = draft.trim() ? draft : '';
  if (!text && !images.length) return undefined;
  return images.length
    ? { operationId, text, images: images.map(({ mimeType, data }) => ({ mimeType, data })) }
    : { operationId, text };
}

/** What a queued message shows: its text preview, or its images when it has no text. */
export function queuedLabel(item: Pick<ChatTabQueuedPrompt, 'text' | 'images' | 'imageCount'>): string {
  if (item.text) return item.text;
  const count = item.imageCount ?? item.images?.length ?? 0;
  if (count === 1) return '1 image';
  return count > 1 ? `${count} images` : 'Image';
}

/** What Send now does while a turn runs (ChatTabView.sendNowSteers), in the desktop's words (its chatKeys.ts). */
export function sendNowEffect(steers: boolean | undefined): string {
  return steers ? 'gives your message to the agent now; its work and subagents keep running' : 'stops this turn, then sends your message';
}

/** The queue without what the conversation already shows: a message is in both for a moment as the host sends it. */
export function stillQueued(queue: readonly ChatTabQueuedPrompt[], messages: readonly Pick<AgentChatMessage, 'id'>[]): ChatTabQueuedPrompt[] {
  return queue.filter(item => !messages.some(message => message.id === `user:${item.operationId}`));
}

/**
 * The message to show as sending: the one this screen just sent (`leaving`), or one still being
 * confirmed as the screen opens. None once the chat holds it, or once it was `returned` to the box.
 * An idle chat passes a message through its queue on the way in, so there only the conversation counts.
 */
export function messageOnItsWay(
  { view, transcript, pendingDelivery, confirmingDelivery }: Pick<ChatTabViewerState, 'view' | 'transcript' | 'pendingDelivery' | 'confirmingDelivery'>,
  { leaving, returned, working }: { leaving?: ChatTabSend; returned?: ChatTabSend; working: boolean },
): ChatTabSend | undefined {
  const request = leaving ?? (confirmingDelivery ? pendingDelivery : undefined);
  if (!request || request === returned) return undefined;
  return sendShows({ view: working ? view : undefined, transcript }, request.operationId) ? undefined : request;
}

/** A message on its way to a working agent, as the queue entry it becomes. */
export function sendingPrompt({ operationId, text, images }: ChatTabSend): ChatTabQueuedPrompt {
  return { operationId, text, queuedAt: '', ...(images ? { imageCount: images.length } : null) };
}

/** How long after a send iOS may still put its correction in the emptied box. */
const CORRECTION_MS = 500;

/**
 * Whether `text`, the first change to a box a send just emptied, is iOS applying the correction it was
 * offering for the last word, not typing: a whole word at once, or that word again.
 */
export function isLateCorrection(text: string, { sent, sinceMs }: { sent: string; sinceMs: number }): boolean {
  const word = text.trim();
  return sinceMs < CORRECTION_MS && word !== '' && (word.length > 1 || sent.split(/\s/).at(-1)?.toLowerCase() === word.toLowerCase());
}
