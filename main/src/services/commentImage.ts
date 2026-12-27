import fsp from 'fs/promises';
import path from 'path';
import { personSent } from '../../../shared/attachedFiles';
import type { CommentImageRead } from '../../../shared/types/approvalPage';
import { NOTIFY_PAGE_LIMIT_BYTES, type NotifyItem } from '../../../shared/types/notify';
import { imageSize } from '../../../shared/utils/imageSize';
import { nativeImageResizer, type ImageResizer } from './pageAssets/resize';
import { probe, readInside } from './pageAssets/safeRead';

const TYPES = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'], ['.webp', 'image/webp']]);
/** Wide enough for a chip's picture on any screen. */
const SMALL_WIDTH = 160;
/** The most sent for a chip. */
const SMALL_LIMIT_BYTES = 200 * 1024;
/** An image with more pixels than this isn't decoded. */
const PIXEL_LIMIT = 50_000_000;

/**
 * A picture the person sent with a comment or answer on `item`, as a data URL, or why not. `folders` are where Pane keeps sent
 * files: the file must be in one of them once its links are followed, whatever path the text gives.
 */
export async function readCommentImage(item: NotifyItem | undefined, file: string, folders: readonly string[], small = false, resize: ImageResizer = nativeImageResizer()): Promise<CommentImageRead> {
  if (!item || !personSent(item, file)) return { kind: 'missing', message: 'That file was not sent with a comment or answer on this approval.' };
  const name = path.basename(file);
  const type = TYPES.get(path.extname(file).toLowerCase());
  const notAnImage: CommentImageRead = { kind: 'missing', message: `${name} is not a picture Pane can show.` };
  if (!type) return notAnImage;
  for (const folder of folders) {
    const root = await fsp.realpath(folder).catch(() => undefined);
    const found = root && await probe(file, root);
    if (!root || !found || found.state === 'outside') continue;
    const read = await readInside(found, root, NOTIFY_PAGE_LIMIT_BYTES);
    if ('refused' in read) {
      if (read.refused === 'missing') return { kind: 'missing', message: `${name} was deleted.`, deleted: true };
      if (read.refused === 'too-large') return { kind: 'missing', message: `${name} is larger than ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB, too large to show.` };
      return { kind: 'missing', message: `${name} can't be read.` };
    }
    // A name can say .png over anything: the bytes have to be an image's too.
    const size = imageSize(read.bytes);
    if (!size) return notAnImage;
    let shown = { bytes: read.bytes, type };
    if (small) {
      if (size.width * size.height <= PIXEL_LIMIT) shown = await resize(read.bytes, type, SMALL_WIDTH).catch(() => null) ?? shown;
      if (shown.bytes.length > SMALL_LIMIT_BYTES) return { kind: 'large' };
    }
    return { kind: 'image', dataUrl: `data:${shown.type};base64,${shown.bytes.toString('base64')}` };
  }
  return { kind: 'missing', message: `${name} is outside the folders Pane keeps sent files in.` };
}
