import type { NotifyItem } from './types/notify';

/** A file sent with an approval's comment, on the computer that asked. */
export interface AttachedFile {
  path: string;
  /** Its own name; one Pane renamed when it landed is "Image.png" or "File.pdf". */
  name: string;
  /** A picture Pane can show (COMMENT_IMAGE_CHANNEL reads it). */
  image: boolean;
}

/**
 * Where a sent file lands (main/src/ipc/panels.ts, landPastedFile and landPastedImage): in Pane's `files` or `images`
 * folder, under a name Pane made from the Pane's id, the time in milliseconds and a few random letters. That
 * name is the folder's when the file keeps its own (`…/files/<made>/photo.png`), else the file's (`…/images/<made>.png`).
 */
const ATTACHED_PATH = /^(?:\/|[A-Za-z]:\\|\\\\).*[\\/](files|images)[\\/][^\\/]+_\d{13}_[a-z0-9]{0,7}(?:[\\/]([^\\/]+)|(\.[a-z0-9]+))$/u;
const IMAGE_NAME = /\.(?:png|jpe?g|gif|webp)$/iu;

function attachedFile(line: string): AttachedFile | undefined {
  const [, folder, kept, extension] = ATTACHED_PATH.exec(line) ?? [];
  if (!folder) return undefined;
  const name = kept ?? `${folder === 'images' ? 'Image' : 'File'}${extension}`;
  return { path: line, name, image: IMAGE_NAME.test(name) };
}

/**
 * A comment as people read it: its words, and the files sent with it, which the stored text carries as a path on
 * a line each. Several comments read as one text have such lines in the middle too. For showing only: the agent
 * gets the text as it is, and a path inside a sentence stays in it.
 */
export function splitAttached(text: string): { words: string; files: AttachedFile[] } {
  const files = new Map<string, AttachedFile>();
  const words = text.split('\n').filter(line => {
    const file = attachedFile(line.trim());
    if (file) files.set(file.path, file);
    return !file;
  });
  return files.size === 0 ? { words: text, files: [] } : { words: words.join('\n').trim(), files: [...files.values()] };
}

/** Whether one of the person's own comments on this approval carries the file at `path`. */
export function commentCarries(item: NotifyItem, path: string): boolean {
  const said = [
    ...(item.talk ?? []).filter(entry => entry.by === undefined).map(entry => entry.text),
    item.reply?.text,
    ...[...item.versions ?? [], item].map(version => version.revision?.replied),
  ];
  return said.some(text => text !== undefined && splitAttached(text).files.some(file => file.path === path));
}
