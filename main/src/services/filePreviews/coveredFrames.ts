import type { NativeImage } from 'electron';

/** How long a frame that still shows some of the cover waits for a better one. */
export const COVER_LEFT_MS = 250;

/** A frame cut to the preview's tile, and its pixels: four bytes each, blue, green, red and alpha. */
export interface Tile {
  tile: Pick<NativeImage, 'toJPEG'>;
  pixels: Buffer;
}

/** One colour throughout: an empty page, one only scripts fill in, or an image that didn't decode. */
export function isBlank(pixels: Buffer): boolean {
  for (let index = 4; index < pixels.length; index++) {
    if (Math.abs(pixels[index] - pixels[index % 4]) > 2) return false;
  }
  return true;
}

/** Whether a frame is nothing but the cover: magenta, or green when the page inverts its colours. */
function isCovered(pixels: Buffer): boolean {
  const [blue, green, red] = pixels;
  return isBlank(pixels) && Math.abs(red - blue) < 60 && Math.abs(red - green) > 100;
}

/** Whether any of a frame still shows the cover, whose colour this page's covered frame gave. */
function hasCoverLeft(pixels: Buffer, cover: Buffer): boolean {
  for (let index = 0; index < pixels.length; index += 4) {
    if (Math.abs(pixels[index] - cover[0]) <= 2 && Math.abs(pixels[index + 1] - cover[1]) <= 2 && Math.abs(pixels[index + 2] - cover[2]) <= 2) return true;
  }
  return false;
}

/** Calls back with each frame a page paints from now on; the result stops that. */
export type WatchFrames = (onFrame: (frame: Tile) => void) => () => void;

/** The first frame from now on that is nothing but the cover. */
export function coveredFrame(watch: WatchFrames): Promise<Tile> {
  return new Promise((resolve) => {
    const stop = watch((frame) => {
      if (!isCovered(frame.pixels)) return;
      stop();
      resolve(frame);
    });
  });
}

/**
 * The first frame from now on without the cover. The cover can go piece by piece, so a frame that shows some of it
 * waits for a better one, but COVER_LEFT_MS at most: a page can show that colour itself, and may never stop moving.
 */
export function uncoveredFrame(watch: WatchFrames, cover: Buffer): Promise<Tile> {
  return new Promise((resolve) => {
    let latest: Tile | undefined;
    const finish = (frame: Tile) => {
      stop();
      resolve(frame);
    };
    const stop = watch((frame) => {
      if (isCovered(frame.pixels)) return;
      if (!hasCoverLeft(frame.pixels, cover)) {
        finish(frame);
        return;
      }
      if (!latest) setTimeout(() => { if (latest) finish(latest); }, COVER_LEFT_MS);
      latest = frame;
    });
  });
}
