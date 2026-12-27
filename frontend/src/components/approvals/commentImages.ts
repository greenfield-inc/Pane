import { useEffect, useState } from 'react';
import type { AttachedFile } from '../../../../shared/attachedFiles';
import { COMMENT_IMAGE_CHANNEL, isImageDataUrl, type CommentImageRead } from '../../../../shared/types/approvalPage';
import type { NotifyItem } from '../../../../shared/types/notify';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { notifyApi } from '../../stores/notifyStore';
import { ipcErrorCode } from '../../utils/ipcErrorMessage';
import type { ReplyAttachment } from './replyAttachments';
import { hostItemId } from './summaryPage';

type Asker = Pick<NotifyItem, 'id' | 'machineId' | 'machine' | 'unreachable'>;

/** A picture sent with a comment, as its chip shows it. */
export type ChipPicture =
  | { kind: 'reading' }
  /** `src` or `file` to draw; neither when the computer had no small copy to give. */
  | { kind: 'ready'; src?: string; file?: File }
  /** `why` in a word or two; none when an older Pane there can't say. */
  | { kind: 'none'; why?: 'Deleted' | 'Can’t be shown' | 'offline' };

const readSchema = boundary.union(
  boundary.object({ kind: boundary.literal('image'), dataUrl: boundary.string }),
  boundary.object({ kind: boundary.literal('large') }),
  boundary.object({ kind: boundary.literal('missing'), message: boundary.string, deleted: boundary.optional(boundary.boolean) }),
);

/** How long a computer gets to send one picture. */
const READ_TIMEOUT_MS = 10_000;

/** Files sent from this window, by path: their pictures show while the comment is on its way, before its computer can be asked. */
const sentFiles = new Map<string, File>();
/** Small pictures already read, by approval and path: a chat draws its messages again as it scrolls. */
const kept = new Map<string, ChipPicture>();

function keep<T>(map: Map<string, T>, key: string, value: T, most: number): void {
  map.set(key, value);
  const oldest = map.keys().next().value;
  if (map.size > most && oldest !== undefined) map.delete(oldest);
}

export function noteSentFiles(attachments: readonly ReplyAttachment[]): void {
  for (const { path, file } of attachments) if (path && file.type.startsWith('image/')) keep(sentFiles, path, file, 20);
}

async function read(item: Asker, path: string, small: boolean): Promise<CommentImageRead | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('No answer.')), READ_TIMEOUT_MS); });
  const reading = notifyApi()?.read(item.machineId ?? 'local', COMMENT_IMAGE_CHANNEL, [hostItemId(item), path, { small }]);
  const { data } = await Promise.race([reading, timeout]).finally(() => clearTimeout(timer)) ?? {};
  const answer = decodeOptionalBoundary(data, readSchema);
  return answer?.kind === 'image' && !isImageDataUrl(answer.dataUrl) ? undefined : answer;
}

async function readSmall(item: Asker, path: string): Promise<ChipPicture> {
  try {
    const answer = await read(item, path, true);
    if (answer?.kind === 'image') return { kind: 'ready', src: answer.dataUrl };
    if (answer?.kind === 'large') return { kind: 'ready' };
    return { kind: 'none', why: answer?.deleted ? 'Deleted' : answer && 'Can’t be shown' };
  } catch (error) {
    const outdated = ['ERR_HOST_OUTDATED', 'ERR_UNKNOWN_CHANNEL'].includes(ipcErrorCode(error) ?? '');
    return { kind: 'none', why: outdated ? undefined : item.machine ? 'offline' : 'Can’t be shown' };
  }
}

/** The whole picture, for the viewer. Never rejects. */
export async function readCommentImage(item: Asker, path: string): Promise<Extract<CommentImageRead, { kind: 'image' | 'missing' }>> {
  const file = sentFiles.get(path);
  if (file) return { kind: 'image', dataUrl: await dataUrlOf(file) };
  const machine = item.machine ?? 'this computer';
  const answer = await read(item, path, false).catch(() => undefined);
  return answer && answer.kind !== 'large' ? answer : { kind: 'missing', message: `Couldn’t read the picture from ${machine}.` };
}

function dataUrlOf(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('The picture could not be read.'));
    reader.readAsDataURL(file);
  });
}

/** The small picture of each image in `files`, by path, read from the computer that holds the approval. Without `item`, none. */
export function useCommentPictures(item: Asker | undefined, files: readonly AttachedFile[]): ReadonlyMap<string, ChipPicture> {
  const [pictures, setPictures] = useState<ReadonlyMap<string, ChipPicture>>(new Map());
  const keyOf = (path: string) => `${item?.id}\0${path}`;
  const paths = files.filter((file) => file.image).map((file) => file.path);
  useEffect(() => {
    if (!item || item.unreachable) return;
    let live = true;
    for (const path of paths) {
      if (sentFiles.has(path) || kept.has(keyOf(path))) continue;
      void readSmall(item, path).then((picture) => {
        if (picture.kind === 'ready') keep(kept, keyOf(path), picture, 200);
        if (live) setPictures((now) => new Map(now).set(path, picture));
      });
    }
    return () => { live = false; };
  }, [item?.id, item?.unreachable, paths.join('\n')]); // oxlint-disable-line react/exhaustive-deps -- read again only for another file, or once its computer is back
  return new Map(paths.map((path): [string, ChipPicture] => {
    const file = sentFiles.get(path);
    if (file) return [path, { kind: 'ready', file }];
    const known = kept.get(keyOf(path));
    if (known) return [path, known];
    if (!item) return [path, { kind: 'none' }];
    return [path, item.unreachable ? { kind: 'none', why: 'offline' } : pictures.get(path) ?? { kind: 'reading' }];
  }));
}
