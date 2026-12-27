import type { NotifyItem } from './types/notify';

/** A file sent with a comment or answer on an approval, on the computer that asked. */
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

/** What comes between an answer's pick and the note sent with it: `Approved — "Looks right"` (notifyQueue.ts). */
const NOTE = ' — "';

/**
 * A comment or answer as people read it: its words, and the files sent with it, which the stored text carries as a
 * path on a line each. Several comments read as one text have such lines in the middle too. For showing only: the
 * agent gets the text as it is, and a path inside a sentence stays in it.
 */
export function splitAttached(text: string): { words: string; files: AttachedFile[] } {
  let best = splitLines(text);
  if (!text.endsWith('"')) return best;
  // A note's quotes share a line with its first and last path. The pick may hold the same marks, so each place is
  // tried; on a tie the note wins, as its closing quote would otherwise pass for the end of a file's name.
  for (let at = text.indexOf(NOTE); at >= 0; at = text.indexOf(NOTE, at + 1)) {
    const { words, files } = splitLines(text.slice(at + NOTE.length, -1));
    if (files.length > 0 && files.length >= best.files.length) best = { words: text.slice(0, at) + (words && `${NOTE}${words}"`), files };
  }
  return best;
}

function splitLines(text: string): { words: string; files: AttachedFile[] } {
  const files = new Map<string, AttachedFile>();
  const words = text.split('\n').filter(line => {
    const file = attachedFile(line.trim());
    if (file) files.set(file.path, file);
    return !file;
  });
  return files.size === 0 ? { words: text, files: [] } : { words: words.join('\n').trim(), files: [...files.values()] };
}

/** A comment or answer quoted in a line that has no room for chips: its words, or its files' names when it has none. */
export function withoutPaths(text: string): string {
  const { words, files } = splitAttached(text);
  return words || files.map(file => file.name).join(', ');
}

/** Whether the person's own words on this approval, in a comment or an answer, carry the file at `path`. */
export function personSent(item: NotifyItem, path: string): boolean {
  // The agent wrote these, so picking one doesn't make a path in it the person's.
  const offered = [...item.suggestions ?? [], ...[item, ...item.questions ?? []].flatMap(asked => asked.choices ?? []).map(choice => choice.label)];
  const said = [
    ...(item.talk ?? []).filter(entry => entry.by === undefined).map(entry => entry.text),
    item.reply?.text,
    ...[...item.versions ?? [], item].map(version => version.revision?.replied),
  ].filter(text => text !== undefined && !offered.includes(text));
  // These hold the pick too.
  const answers = offered.some(text => text.includes(path)) ? [] : [
    item.answeredBy?.by === 'you' ? item.answerSummary : undefined,
    ...(item.corrections ?? []).filter(({ by }) => by === 'you').map(({ summary }) => summary),
  ];
  return [...said, ...answers].some(text => text !== undefined && splitAttached(text).files.some(file => file.path === path));
}
