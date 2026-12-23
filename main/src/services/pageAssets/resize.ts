import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { imageSize, isTurned } from '../../../../shared/utils/imageSize';

/**
 * How long the system thumbnailer may take before the image is decoded here instead: short, so
 * the fallback still ends inside the serving request's time (inline.ts SERVE_BUDGET_MS).
 */
const THUMBNAIL_TIMEOUT_MS = 2_500;

/** `work`'s value, or `fallback` once `ms` pass first. The work itself isn't stopped; nothing waits on it. */
export async function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Downscales an image wider than `width`: the smaller encoding, or null when it can't. */
export type ImageResizer = (bytes: Buffer, type: string, width: number) => Promise<{ bytes: Buffer; type: string } | null>;

interface NativeImageLike {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width: number; quality?: string }): NativeImageLike;
  toPNG(): Buffer;
  toJPEG(quality: number): Buffer;
}
export interface NativeImageModule {
  createFromBuffer(buffer: Buffer): NativeImageLike;
  createThumbnailFromPath?(file: string, size: { width: number; height: number }): Promise<NativeImageLike>;
}

/** The system's thumbnail of an image, decoded off the main thread from a private copy; undefined when it has none to give in time. */
export async function systemThumbnail<Image>(create: (file: string, size: { width: number; height: number }) => Promise<Image>, bytes: Buffer, type: string, size: { width: number; height: number }, timeoutMs = THUMBNAIL_TIMEOUT_MS): Promise<Image | undefined> {
  const folder = await fsp.mkdtemp(path.join(os.tmpdir(), 'pane-page-image-'));
  try {
    const file = path.join(folder, type === 'image/png' ? 'image.png' : 'image.jpg');
    await fsp.writeFile(file, bytes, { mode: 0o600 });
    return await withTimeout(create(file, size).catch(() => undefined), timeoutMs, undefined);
  } finally {
    await fsp.rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Whether an encoded thumbnail is of `original`. When macOS can't make one it answers, with no error, a generic file
 * icon of 1024 × 1024. Only the encoding tells: on macOS a thumbnail's getSize() is the box that was asked for.
 */
export function isThumbnailOf(thumbnail: Buffer, original: Buffer): boolean {
  const given = imageSize(thumbnail);
  const stored = imageSize(original);
  if (!given || !stored || (given.width === 1024 && given.height === 1024)) return false;
  const [width, height] = isTurned(original) ? [stored.height, stored.width] : [stored.width, stored.height];
  return Math.abs((given.width * height) / (given.height * width) - 1) < 0.02;
}

/** Tests: a stand-in nativeImage, whether the system thumbnailer is used, and how long it may take. */
interface ResizerOptions {
  native?: NativeImageModule;
  thumbnails?: boolean;
  thumbnailTimeoutMs?: number;
}

function nativeImageModule(): NativeImageModule | undefined {
  try {
    // In plain Node, require('electron') is the binary's path, a string: no nativeImage there.
    // oxlint-disable-next-line typescript/no-require-imports -- a static import of electron fails in plain Node, where it is the binary's path
    const electron: unknown = require('electron');
    if (decodeOptionalBoundary(electron, boundary.string) !== undefined) return undefined;
    // SAFETY: Electron's runtime module exposes nativeImage with this shape; plain Node's string was excluded above.
    return (electron as { nativeImage?: NativeImageModule }).nativeImage;
  } catch {
    return undefined;
  }
}

/** The smaller of PNG and JPEG (quality 85) of an image already at its new size. */
function smallerEncoding(image: NativeImageLike): { bytes: Buffer; type: string } {
  const png = image.toPNG();
  const jpeg = image.toJPEG(85);
  return jpeg.length < png.length ? { bytes: jpeg, type: 'image/jpeg' } : { bytes: png, type: 'image/png' };
}

/**
 * Electron's nativeImage. On macOS and Windows the decode and downscale run off the main thread,
 * through the system's thumbnailer on a private copy; elsewhere (or when that fails) the image is
 * decoded here, which the caller only asks for within its pixel limits.
 */
export function nativeImageResizer(options: ResizerOptions = {}): ImageResizer {
  const native = options.native ?? nativeImageModule();
  const thumbnails = options.thumbnails ?? (process.platform === 'darwin' || process.platform === 'win32');
  const timeoutMs = options.thumbnailTimeoutMs ?? THUMBNAIL_TIMEOUT_MS;
  return async (bytes, type, width) => {
    if (!native) return null;
    const { createThumbnailFromPath } = native;
    if (createThumbnailFromPath && thumbnails) {
      // A thumbnailer that never answers doesn't hold the pass: past the timeout the image is decoded here.
      const thumbnail = await systemThumbnail((file, size) => createThumbnailFromPath(file, size), bytes, type, { width, height: width * 4 }, timeoutMs).catch(() => undefined);
      const size = !thumbnail || thumbnail.isEmpty() ? undefined : thumbnail.getSize();
      if (thumbnail && size && size.width <= width && size.width >= width / 2) {
        const smaller = smallerEncoding(thumbnail);
        if (isThumbnailOf(smaller.bytes, bytes)) return smaller;
      }
    }
    try {
      const image = native.createFromBuffer(bytes);
      if (image.isEmpty() || image.getSize().width <= width) return null;
      return smallerEncoding(image.resize({ width, quality: 'good' }));
    } catch {
      return null;
    }
  };
}
