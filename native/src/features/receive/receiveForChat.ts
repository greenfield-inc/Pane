import { File } from 'expo-file-system';

import type { ReceivedContent } from '../../../modules/pane-content';
import { routeAttachments, type AttachmentRoutes, type ChatAttachments } from '../chatTab/routeAttachments';
import { toPickedFile } from '../upload/pickFiles';
import { discardReceived } from './discard';

/**
 * What was dropped, pasted or shared, split for a chat. Only the copies its files still need are kept
 * (an image's bytes are in the message by then), and `problem` says both what the phone couldn't copy
 * and what the chat can't take.
 */
export async function receiveForChat(content: ReceivedContent, routes: AttachmentRoutes): Promise<ChatAttachments> {
  let kept: readonly string[] = [];
  try {
    const split = await routeAttachments(content.files.map(file => ({
      ...file, id: file.uri, read: () => new File(file.uri).base64(), upload: () => toPickedFile(file.uri, file.name, file.mimeType),
    })), routes);
    kept = split.files.map(file => file.uri);
    return { ...split, problem: [content.error, split.problem].filter(Boolean).join(' ') || undefined };
  } finally {
    for (const { uri } of content.files) if (!kept.includes(uri)) discardReceived(uri);
  }
}
