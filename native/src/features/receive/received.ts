import type { SharedContent } from '../../../modules/pane-content';
import { chatImageProblem, type ChatDraftImage } from '../chatTab/chatComposer';
import type { PickedFile } from '../upload/pickFiles';

/** What a composer that can copy files to the computer takes: any file. Text still goes to the text box. */
export const ANY_FILE = ['*/*'];
/** What a chat's composer takes when files can't be copied (the demo). */
export const IMAGES_ONLY = ['image/*'];

/** What a chat can take: `images` inside the message, `files` copied to its computer. */
export interface ChatTakes {
  images: boolean;
  files: boolean;
}

/**
 * Files for a chat message, however they came, as the desktop's composer takes them: an image the
 * agent reads goes in the message, and everything else is a file to copy. Without `takes.files` the
 * rest is left out, and `problem` names the last of them. `read` returns a file's bytes as base64.
 */
export async function chatAttachmentsFrom(picked: readonly PickedFile[], takes: ChatTakes, read: (uri: string) => Promise<string>, now = Date.now()): Promise<{ images: ChatDraftImage[]; files: PickedFile[]; problem?: string }> {
  const images: ChatDraftImage[] = [];
  const files: PickedFile[] = [];
  let problem: string | undefined;
  for (const [index, file] of picked.entries()) {
    const refused = !takes.images ? 'This agent can’t take images.' : file.size === 0 ? 'It is empty.' : chatImageProblem(file);
    if (refused) {
      if (takes.files) files.push(file);
      else problem = `${file.name} was not attached. ${refused}`;
      continue;
    }
    try {
      images.push({ key: `${file.uri}-${now}-${index}`, uri: file.uri, mimeType: file.mimeType, data: await read(file.uri) });
    } catch {
      problem = `${file.name} was not attached. Pane could not read it: try again, or attach it with the + button.`;
    }
  }
  return { images, files, problem };
}

/** The folder under the cache that holds every received copy, each in a folder of its own. */
export const RECEIVED_FOLDER = 'pane-received';

/** True for a copy this app made: of something dropped, pasted or shared, or of a file picked on Android. */
export function isReceivedCopy(uri: string): boolean {
  return uri.includes(`/${RECEIVED_FOLDER}/`);
}

/**
 * Shared text as it may go into a terminal's box: without the control characters a terminal would
 * act on (escape, carriage return and the rest). Line breaks and tabs stay.
 */
export function plainSharedText(text: string): string {
  return [...text.replace(/\r\n?/g, '\n')].filter(char => !isControl(char.charCodeAt(0))).join('');
}

/** A C0 control or DEL, other than line break and tab. */
function isControl(code: number): boolean {
  return code === 0x7f || (code < 0x20 && code !== 0x0a && code !== 0x09);
}

/** What a share holds, in a few words: "2 images", "1 file", "Text", "1 image and text". */
export function sharedLabel(shared: Pick<SharedContent, 'text' | 'files'>): string {
  const count = shared.files.length;
  if (!count) return 'Text';
  const noun = shared.files.every(file => file.mimeType.startsWith('image/')) ? 'image' : 'file';
  const files = `${count} ${noun}${count === 1 ? '' : 's'}`;
  return shared.text.trim() ? `${files} and text` : files;
}
