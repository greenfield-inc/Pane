import type { PickedFile } from '../upload/pickFiles';
import { CHAT_IMAGE_MAX_BYTES, chatImageProblem, type ChatDraftImage } from './chatComposer';

/** A file copied to the chat's computer for a message: what its chip shows, and the path the message carries. */
export interface ChatDraftFile {
  key: string;
  name: string;
  size: number;
  mimeType: string;
  path: string;
}

/** What was picked, dropped, pasted or shared, as a chat takes it. */
export interface SortedForChat {
  /** Travel inside the message. */
  images: ChatDraftImage[];
  /** Have to be copied to the computer first, their paths sent with the message. */
  copies: PickedFile[];
  /** Names a file that could not be read. */
  problem?: string;
}

/**
 * Splits files the way the desktop's chat does: an image the agent reads (chatImageProblem) goes
 * inside the message when the agent `takesImages`; any other file, a larger image too, is copied. So is
 * an image that no longer fits beside the `inside` bytes of images the message already carries.
 */
export async function sortForChat(files: readonly PickedFile[], takesImages: boolean, inside: number, now = Date.now()): Promise<SortedForChat> {
  const sorted: SortedForChat = { images: [], copies: [] };
  let room = CHAT_IMAGE_MAX_BYTES - inside;
  for (const [index, file] of files.entries()) {
    if (!takesImages || chatImageProblem(file) || file.size > room) { sorted.copies.push(file); continue; }
    try {
      sorted.images.push({ key: `${file.uri}-${now}-${index}`, uri: file.uri, mimeType: file.mimeType, data: await file.read(0, file.size) });
      room -= file.size;
    } catch {
      sorted.problem = `${file.name} was not attached. Pane could not read it: try again, or attach it with the + button.`;
    }
  }
  return sorted;
}

/** The bytes of base64-encoded images, as `sortForChat` counts them. */
export function imageBytes(encoded: readonly string[]): number {
  return encoded.reduce((sum, data) => sum + Math.floor(data.length * 3 / 4), 0);
}

export function copiedFile({ name, size, mimeType }: PickedFile, path: string): ChatDraftFile {
  return { key: path, name, size, mimeType, path };
}

/** A message's text with the paths of its files, a line each, as the desktop sends them. */
export function textWithPaths(text: string, paths: readonly string[]): string {
  return paths.length ? [...(text.trim() ? [text] : []), ...paths].join('\n') : text;
}
