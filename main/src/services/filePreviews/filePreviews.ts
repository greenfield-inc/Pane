import { createHash } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import type { AutopilotDocument } from '../../../../shared/types/autopilot';
import type { SessionFilePreview } from '../../../../shared/types/sessionFiles';
import { checkUnlessHung, readUnlessHung } from '../../utils/hungPath';
import { imageSize } from '../../../../shared/utils/imageSize';
import { withTimeout } from '../pageAssets/resize';
import { drawPage, PAGE_HEIGHT, shrinkImage } from './drawPage';

/** The largest picture sent, so eight stay near 1 MB. */
const PREVIEW_LIMIT_BYTES = 200 * 1024;
/** An image with more pixels than this isn't decoded. */
const PIXEL_LIMIT = 50_000_000;
/** An inline image in a page or an SVG, up to the part its size is read from. Every length is bounded: without that, a crafted page takes time that grows with the square of its size. */
const INLINE_IMAGE = /data:image\/([a-z.+-]{1,20})(?:;[^,;"'()<>\s]{0,100}){0,4};base64,([a-z0-9+/=]{0,1000000})/giu;
/** An image longer than this one way is drawn, not shrunk: its thumbnail would be large before it is cropped. */
const SHRINK_ASPECT_LIMIT = 3;
/** A request answers within this, inside the 8 seconds a phone waits. */
const ANSWER_MS = 7_000;
/** Kept previews, at least 80 and usually several hundred; the least recently used go first. In memory, so nothing is left on disk. */
const KEPT_BYTES = 16 * 1024 * 1024;
/** A file that gave no picture is tried again after this: the computer may only have been slow. */
const NO_PICTURE_MS = 10 * 60_000;

const NONE: SessionFilePreview = { kind: 'none' };
const BUSY: SessionFilePreview = { kind: 'none', busy: true };

const PREVIEWABLE = /\.(?:png|jpe?g|gif|webp|svg|html?)$/iu;

type Lane = 'image' | 'page';

/** Whether a page or an SVG holds an image of its own with too many pixels to decode. */
function holdsHugeImage(markup: string, depth = 0): boolean {
  for (const [, type, data] of markup.matchAll(INLINE_IMAGE)) {
    const bytes = Buffer.from(data, 'base64');
    if (type.toLowerCase() === 'svg+xml') {
      if (depth === 3 || holdsHugeImage(bytes.toString(), depth + 1)) return true;
      continue;
    }
    const size = imageSize(bytes);
    if (size && size.width * size.height > PIXEL_LIMIT) return true;
  }
  return false;
}

interface Kept { dataUrl?: string; at: number }

/** Stand-ins for tests. */
interface FilePreviewOptions {
  draw?: typeof drawPage;
  shrink?: typeof shrinkImage;
  keptBytes?: number;
  answerMs?: number;
}

export type FilePreviews = (file: string, read: () => Promise<AutopilotDocument>, dark: boolean) => Promise<SessionFilePreview>;

/**
 * Small pictures of files, each made only from what `read` (`autopilot:read-doc`'s own read) answers for it. A picture
 * is kept by the content it was made from, so a changed file, or a changed stylesheet or image in a page, gets a new one.
 */
export function createFilePreviews({ draw = drawPage, shrink = shrinkImage, keptBytes = KEPT_BYTES, answerMs = ANSWER_MS }: FilePreviewOptions = {}): FilePreviews {
  const kept = new Map<string, Kept>();
  let held = 0;
  /** One image is shrunk and one page drawn at a time, so a few pages don't hold up the images. */
  const lastTurn = new Map<Lane, Promise<unknown>>();
  let lastDraw: Promise<unknown> = Promise.resolve();

  function drop(key: string): void {
    held -= kept.get(key)?.dataUrl?.length ?? 0;
    kept.delete(key);
  }

  function keep(key: string, entry: Kept): void {
    drop(key);
    kept.set(key, entry);
    held += entry.dataUrl?.length ?? 0;
    for (const oldest of kept.keys()) {
      if (held <= keptBytes && kept.size <= 1_000) break;
      drop(oldest);
    }
  }

  async function imagePicture(dataUrl: string, dark: boolean): Promise<string | undefined> {
    const type = dataUrl.slice('data:'.length, dataUrl.indexOf(';'));
    if (type !== 'image/svg+xml') {
      const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
      const size = imageSize(bytes);
      if (!size?.width || !size.height || size.width * size.height > PIXEL_LIMIT) return undefined;
      const aspect = size.width / size.height;
      if ((type === 'image/png' || type === 'image/jpeg') && Math.max(aspect, 1 / aspect) <= SHRINK_ASPECT_LIMIT) {
        const small = await shrink(bytes, type, size).catch(() => undefined);
        if (small && small.bytes.length <= PREVIEW_LIMIT_BYTES) return `data:${small.type};base64,${small.bytes.toString('base64')}`;
      }
    }
    // A background: an image that doesn't decode leaves the page blank, with no broken-image mark.
    return pagePicture(`<!doctype html><meta name="viewport" content="width=device-width"><style>html{height:${PAGE_HEIGHT}px;background:#fff url("${dataUrl}") top/cover no-repeat}</style>`, dark);
  }

  async function pagePicture(html: string, dark: boolean): Promise<string | undefined> {
    if (holdsHugeImage(html)) return undefined;
    const drawing = lastDraw.then(() => draw(html, dark));
    lastDraw = drawing.catch(() => undefined);
    const picture = await drawing;
    return picture && picture.length <= PREVIEW_LIMIT_BYTES ? `data:image/jpeg;base64,${picture.toString('base64')}` : undefined;
  }

  async function preview(file: string, read: () => Promise<AutopilotDocument>, dark: boolean): Promise<SessionFilePreview> {
    const folder = path.dirname(file);
    const there = await checkUnlessHung(folder, () => fs.stat(file).then(stat => stat.isFile()));
    if (there !== true) return there === false ? NONE : BUSY;
    const doc = await readUnlessHung(`file preview: ${file}`, read);
    if (!doc) return BUSY;
    const source = doc.kind === 'image' ? doc.dataUrl : doc.kind === 'html' ? doc.html : undefined;
    if (!source) return NONE;
    const key = `${doc.kind} ${dark} ${createHash('sha256').update(source).digest('hex')}`;
    let entry = kept.get(key);
    if (!entry || (!entry.dataUrl && Date.now() - entry.at > NO_PICTURE_MS)) {
      entry = { dataUrl: await (doc.kind === 'image' ? imagePicture : pagePicture)(source, dark), at: Date.now() };
    }
    keep(key, entry);
    return entry.dataUrl ? { kind: 'image', dataUrl: entry.dataUrl } : NONE;
  }

  return (file, read, dark) => {
    if (!PREVIEWABLE.test(file)) return Promise.resolve(NONE);
    const deadline = Date.now() + answerMs;
    const lane: Lane = /\.(?:png|jpe?g)$/iu.test(file) ? 'image' : 'page';
    const turn = (lastTurn.get(lane) ?? Promise.resolve()).then(() => (Date.now() < deadline ? preview(file, read, dark) : BUSY)).catch(() => NONE);
    lastTurn.set(lane, turn);
    // One that runs over is still finished and kept, for the next time it is asked for.
    return withTimeout(turn, answerMs, BUSY);
  };
}
