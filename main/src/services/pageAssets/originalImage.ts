import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { PageImageRead } from '../../../../shared/types/approvalPage';
import { NOTIFY_PAGE_LIMIT_BYTES } from '../../../../shared/types/notify';
import { pageRoot } from './inline';
import { probe, readInside } from './safeRead';

/**
 * The original of an image an approval's page shows shrunk (D-680, question 4). When a page would
 * pass the page limit, the machine that holds it sends its largest PNG and JPEG images shrunk to
 * 1600 px and marks each one with the reference the page used (`data-pane-original`). Pane's image
 * viewer asks for the original here, one image at a time.
 *
 * Only what the page itself could load is served: the reference is resolved against the page's file
 * and read through the same checks as the page's own assets (inside the page's root, which the
 * approval's scope widens; a regular file; bound to the file that was checked), and only an image
 * of a type Pane shrinks. An original bigger than a page is too big to send.
 */

const ORIGINAL_TYPES = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg']]);
/** The largest original sent: as much as a whole page. */
const ORIGINAL_LIMIT_BYTES = NOTIFY_PAGE_LIMIT_BYTES;

/** `ref` as the page's file would load it, or why it can't be read. */
export function resolveImageRef(pagePath: string, ref: string): { file: string } | { refused: string } {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.startsWith('#') || /^[a-z][a-z0-9+.-]*:/iu.test(trimmed)) return { refused: 'Only an image beside the page can be read.' };
  let url: URL;
  try {
    url = new URL(trimmed, pathToFileURL(pagePath));
  } catch {
    return { refused: 'The image reference could not be read.' };
  }
  if (url.protocol !== 'file:' || (url.host && url.host !== 'localhost')) return { refused: 'Only an image beside the page can be read.' };
  url.hash = '';
  url.search = '';
  return { file: fileURLToPath(url) };
}

/** The original image `ref` names in the page at `pagePath`, as a data URL, or why not. */
export async function readOriginalImage(pagePath: string, ref: string, scopes: readonly string[] = []): Promise<PageImageRead> {
  const resolved = resolveImageRef(pagePath, ref);
  if ('refused' in resolved) return { kind: 'missing', message: resolved.refused };
  const type = ORIGINAL_TYPES.get(path.extname(resolved.file).toLowerCase());
  if (!type) return { kind: 'missing', message: `${path.basename(resolved.file)} is not an image Pane shrinks, so it has no original to send.` };
  const root = await pageRoot(pagePath, scopes);
  const read = await readInside(await probe(resolved.file, root), root, ORIGINAL_LIMIT_BYTES);
  if ('refused' in read) {
    if (read.refused === 'too-large') return { kind: 'missing', message: `${path.basename(resolved.file)} is larger than ${ORIGINAL_LIMIT_BYTES / (1024 * 1024)} MiB, too large to send.` };
    if (read.refused === 'outside') return { kind: 'missing', message: `${path.basename(resolved.file)} is outside the folders this page may load from.` };
    return { kind: 'missing', message: `${path.basename(resolved.file)} isn't there anymore.` };
  }
  return { kind: 'image', dataUrl: `data:${type};base64,${read.bytes.toString('base64')}` };
}
