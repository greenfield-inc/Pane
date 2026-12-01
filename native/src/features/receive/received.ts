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

/** What a share holds, in a few words: "2 images", "1 file", "Text", "1 image and text". */
export function sharedLabel(shared: Pick<SharedContent, 'text' | 'files'>): string {
  const count = shared.files.length;
  if (!count) return 'Text';
  const noun = shared.files.every(file => file.mimeType.startsWith('image/')) ? 'image' : 'file';
  const files = `${count} ${noun}${count === 1 ? '' : 's'}`;
  return shared.text.trim() ? `${files} and text` : files;
}
