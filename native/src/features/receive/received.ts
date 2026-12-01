import type { ReceivedFile, SharedContent } from '../../../modules/pane-content';
import { chatImageProblem, type ChatDraftImage } from '../chatTab/chatComposer';
import type { PickedChatImages } from '../chatTab/pickChatImages';

/** What the terminal's composer takes: any file. Text still goes to the text box. */
export const ANY_FILE = ['*/*'];
/** What a chat's composer takes. */
export const IMAGES_ONLY = ['image/*'];

/**
 * Received files as images for a chat message. A file an agent can't read as an
 * image, one over the size limit and one that can't be read are left out, and
 * `problem` names the last of them. `read` returns a file's bytes as base64.
 */
export async function chatImagesFrom(files: readonly ReceivedFile[], read: (uri: string) => Promise<string>, now = Date.now()): Promise<PickedChatImages> {
  const images: ChatDraftImage[] = [];
  let problem: string | undefined;
  for (const [index, file] of files.entries()) {
    const refused = chatImageProblem(file);
    if (refused) { problem = `${file.name} was not attached. ${refused}`; continue; }
    try {
      images.push({ key: `${file.uri}-${now}-${index}`, uri: file.uri, mimeType: file.mimeType, data: await read(file.uri) });
    } catch {
      problem = `${file.name} was not attached. Pane could not read it: try again, or attach it with the + button.`;
    }
  }
  return problem ? { images, problem } : { images };
}

/** The folder under the cache that holds every received copy, each in a folder of its own. */
export const RECEIVED_FOLDER = 'pane-received';

/** True for a copy this app made of something dropped, pasted or shared (not a file the person picked). */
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
