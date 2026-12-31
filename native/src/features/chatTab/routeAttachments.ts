import type { PickedFile } from '../upload/pickFiles';
import { chatImageProblem, type ChatDraftImage } from './chatComposer';

/** One file picked, dropped, pasted or shared for a chat, before it is known how it travels. */
export interface AttachmentCandidate {
  /** Starts the draft image's key: the asset's id, or its path. */
  id: string;
  uri: string;
  name: string;
  mimeType: string;
  size: number;
  /** The file's bytes, base64-encoded. */
  read: () => Promise<string>;
  /** The same file, ready to copy to the host. Absent: it can only go in the message. */
  upload?: () => PickedFile;
}

/** What this chat can take. */
export interface AttachmentRoutes {
  /** Its agent reads images in the message. */
  inlineImages: boolean;
  /** Files can be copied to its computer. */
  files: boolean;
}

/** What any attach source can produce for a chat: images inline, and files to upload. */
export interface ChatAttachments {
  images: ChatDraftImage[];
  files: PickedFile[];
  /** Why the last file left out was. */
  problem?: string;
}

/**
 * Splits attachments the way desktop's chat does: an image the agent can read goes in the message,
 * and everything else (documents, videos, large, empty or unreadable images) is a file to copy to
 * the host. Where the chat can't take files, those are left out and `problem` says why.
 */
export async function routeAttachments(candidates: readonly AttachmentCandidate[], { inlineImages, files }: AttachmentRoutes, now = Date.now()): Promise<ChatAttachments> {
  const routed: ChatAttachments = { images: [], files: [] };
  for (const [index, candidate] of candidates.entries()) {
    const { id, uri, name, mimeType, size } = candidate;
    let refused = chatImageProblem({ mimeType, size }) ?? (size === 0 ? EMPTY : undefined);
    if (inlineImages && !refused) {
      try {
        const data = await candidate.read();
        if (data) {
          routed.images.push({ key: `${id}-${now}-${index}`, uri, mimeType, data });
          continue;
        }
        refused = EMPTY;
      } catch {
        refused = 'Pane could not read it: try again, or attach it with the + button.';
      }
    }
    if (files && candidate.upload) routed.files.push(candidate.upload());
    else routed.problem = `${name} was not attached. ${refused ?? 'This chat can’t take files.'}`;
  }
  return routed;
}

/** A message can't carry an image without bytes: the whole draft would fail to send. */
const EMPTY = 'It is empty.';
