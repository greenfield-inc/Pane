import type { AppendMessage, Attachment, AttachmentAdapter, CreateAttachment } from '@assistant-ui/react-native';

import type { AgentChatMessage } from '@shared/types/agentChat';
import type { ChatTabSend } from '@shared/types/chatTab';

import { chatSendRequest, type ChatDraftImage } from './chatComposer';
import { textWithPaths, type ChatDraftFile } from './chatFiles';

/**
 * The bridge between a chat and assistant-ui's external-store runtime. The host owns the
 * conversation; the runtime only owns the composer (text and attachments) until a
 * message is confirmed.
 */

/** A picked image as a ready composer attachment: no upload step, the bytes travel with the message. */
export function chatImageAttachment(image: ChatDraftImage): CreateAttachment {
  return {
    id: image.key,
    type: 'image',
    name: image.uri.split('/').pop() || 'image',
    contentType: image.mimeType,
    content: [{ type: 'image', image: `data:${image.mimeType};base64,${image.data}` }],
  };
}

const FILE_PART = 'pane-file';

/** A file already on the chat's computer as a ready composer attachment: the message carries its path. */
export function chatFileAttachment(file: ChatDraftFile): CreateAttachment {
  return { id: file.key, type: 'file', name: file.name, contentType: file.mimeType, content: [{ type: 'data', name: FILE_PART, data: file }] };
}

/** The file a composer attachment's chip shows, when it is one. */
export function attachedFile({ content = [] }: Pick<Attachment, 'content'>): ChatDraftFile | undefined {
  for (const part of content) if (part.type === 'data' && part.name === FILE_PART) return part.data;
  return undefined;
}

/** The image a composer attachment shows as its thumbnail. */
export function attachmentPreview(attachment: Pick<Attachment, 'content'>): string | undefined {
  for (const part of attachment.content ?? []) if (part.type === 'image') return part.image;
  return undefined;
}

/**
 * The runtime's attachment adapter. React Native has no File: useChatAttachments adds
 * ready attachments, so this only tells the runtime to take every type.
 */
export const chatAttachmentAdapter: AttachmentAdapter = {
  accept: '*',
  add: () => Promise.reject(new Error('Attach a file with the + button.')),
  remove: () => Promise.resolve(),
  send: () => Promise.reject(new Error('Attach a file with the + button.')),
};

type ComposedMessage = Pick<AppendMessage, 'content' | 'attachments'>;

const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/s;

/** The text the person typed, as one string. */
export function composedText(message: ComposedMessage): string {
  return message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
}

/** The text the message carries: what was typed, then the paths of its files. */
export function sentText(message: ComposedMessage): string {
  return textWithPaths(composedText(message), (message.attachments ?? []).flatMap(attachment => attachedFile(attachment)?.path ?? []));
}

/**
 * The host request for a message the composer sent, or undefined when it holds
 * neither text nor an attachment. Throws when an attached image cannot be read.
 */
export function chatSendFromComposer(operationId: string, message: ComposedMessage): ChatTabSend | undefined {
  const parts = [...message.content, ...(message.attachments ?? []).flatMap(attachment => attachment.content ?? [])];
  const images = parts.flatMap(part => {
    if (part.type !== 'image') return [];
    const match = DATA_URL.exec(part.image);
    if (!match) throw new Error('An attached image could not be read. Remove it and attach it again.');
    return [{ mimeType: match[1], data: match[2] }];
  });
  return chatSendRequest(operationId, sentText(message), images);
}

/** The attachments to put back in a composer: one that detached them for a message that can't be sent, or a new one for the same chat. */
export function restorableAttachments(message: { attachments?: readonly Attachment[] }): CreateAttachment[] {
  return (message.attachments ?? []).map(attachment => ({
    id: attachment.id, type: attachment.type, name: attachment.name, contentType: attachment.contentType, content: attachment.content ?? [],
  }));
}

/** The photos of a send whose text went back in the box, each under an ID of that send's own. */
export function returnedImages({ operationId, images = [] }: ChatTabSend): (CreateAttachment & { id: string })[] {
  return images.map((image, index) => {
    const id = `returned:${operationId}:${index}`;
    return { ...chatImageAttachment({ key: id, uri: 'image', ...image }), id };
  });
}

/** A message on its way as the conversation will show it, under the ID the computer gives it: its row stays when the real one arrives. */
export function sendingMessage({ operationId, text, images = [] }: ChatTabSend): AgentChatMessage {
  return {
    id: `user:${operationId}`, role: 'user',
    parts: [...(text ? [{ type: 'text' as const, text }] : []), ...images.map(image => ({ type: 'content' as const, content: { type: 'image', ...image } }))],
  };
}
