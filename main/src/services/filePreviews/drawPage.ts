import { appendFileSync } from 'fs';
import { nativeImage, session, WebContentsView, type Event, type NativeImage, type Rectangle, type Session, type WebContents } from 'electron';
import type { JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { NOTIFY_SUMMARY_CSP } from '../../../../shared/types/notify';
import { attachDebugger } from '../debuggerLifetime';
import { isTurned } from '../../../../shared/utils/imageSize';
import { isThumbnailOf, systemThumbnail, withTimeout } from '../pageAssets/resize';

/** A preview's pixels: the phone's Files grid tile (171 × 128 points) at 3x. */
const PREVIEW_WIDTH = 513;
const PREVIEW_HEIGHT = 384;
/** The width a page is laid out at: a phone's, as the approved design draws it. */
const PAGE_WIDTH = 390;
const SCALE = PREVIEW_WIDTH / PAGE_WIDTH;
/** How much of a page's height, in its own pixels, a preview shows. */
export const PAGE_HEIGHT = PREVIEW_HEIGHT / SCALE;
/** How long one page may take to load and draw. */
const DRAW_LIMIT_MS = 4_000;
const JPEG_QUALITY = 80;
/** How long a frame that still shows some of the cover waits for the next one. */
const COVER_LEFT_MS = 250;

const SCHEME = 'pane-preview:';
/** The policy Pane's phone viewer shows a page under. `sandbox` also stops scripts, forms, popups and refreshes. */
const HEADERS = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `${NOTIFY_SUMMARY_CSP}; sandbox` };

const pages = new Map<string, string>();
/** No policy or request filter stops a page's `<link rel="dns-prefetch">` from looking up its host; this does. */
const NO_DNS_PREFETCH = ['--blink-settings=dnsPrefetchingEnabled=false'];

/**
 * Magenta over everything a page shows, at any zoom or scroll. It is put on once the page has loaded and taken off
 * again, so the frame after it is of the finished page and not an early or blank one. `user` styles win over the page's.
 */
const COVER = 'html::after{content:""!important;display:block!important;position:fixed!important;inset:-9999px!important;width:auto!important;height:auto!important;max-width:none!important;max-height:none!important;margin:0!important;border:0!important;opacity:1!important;visibility:visible!important;transform:none!important;filter:none!important;animation:none!important;transition:none!important;clip-path:none!important;mask:none!important;mix-blend-mode:normal!important;z-index:2147483647!important;background:#f0f!important}';
/** Added, rather than taking COVER away: removing a style didn't always repaint the page. */
const UNCOVER = 'html::after{content:none!important}';

let sealed: Session | undefined;
let nextPage = 0;

/** A browser session of its own, in memory, that loads only the page being drawn and what is inline in it. */
function sealedSession(): Session {
  if (sealed) return sealed;
  sealed = session.fromPartition('pane-file-previews', { cache: false });
  sealed.protocol.handle(SCHEME.slice(0, -1), (request) => {
    const html = pages.get(request.url);
    return html === undefined ? new Response(null, { status: 404 }) : new Response(html, { headers: HEADERS });
  });
  sealed.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: !url.startsWith('data:') && !pages.has(url) }));
  return sealed;
}

/** One colour throughout: an empty page, one only scripts fill in, or an image that didn't decode. */
function isBlank(pixels: Buffer): boolean {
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
export function hasCoverLeft(pixels: Buffer, cover: Buffer): boolean {
  for (let index = 0; index < pixels.length; index += 4) {
    if (Math.abs(pixels[index] - cover[0]) <= 2 && Math.abs(pixels[index + 1] - cover[1]) <= 2 && Math.abs(pixels[index + 2] - cover[2]) <= 2) return true;
  }
  return false;
}

/**
 * The page's finished frame, cut to the tile. It comes from the offscreen view's own `paint`: ending a page's process,
 * or the process dying, while a DevTools screenshot is in flight crashes Electron 43, all of Pane with it.
 */
async function capture(contents: WebContents, url: string, dark: boolean): Promise<Buffer | undefined> {
  // Load-bearing: Electron 43 crashes, all of Pane with it, when a page is given a size before it holds a document.
  await contents.loadURL('about:blank');
  attachDebugger(contents);
  const send = (method: string, parameters: Record<string, JsonValue>) => contents.debugger.sendCommand(method, parameters);
  // An offscreen view in no window has no size of its own.
  await send('Emulation.setDeviceMetricsOverride', { width: PAGE_WIDTH, height: Math.ceil(PAGE_HEIGHT), deviceScaleFactor: SCALE, mobile: true });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  await contents.loadURL(url);
  /**
   * The first frame from now on that `accept` takes; `later` says another may follow that is better. That one is
   * waited for, and the last frame stands when none comes in COVER_LEFT_MS.
   */
  const nextFrame = (accept: (pixels: Buffer) => boolean, later: (pixels: Buffer) => boolean = () => false) => new Promise<{ tile: NativeImage; pixels: Buffer }>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const began = Date.now();
    const look = (_event: Event, dirty: Rectangle, frame: NativeImage) => {
      const tile = frame.crop({ x: 0, y: 0, width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT });
      const pixels = tile.toBitmap();
      if (!accept(pixels)) return;
      clearTimeout(timer);
      const finish = () => { contents.off('paint', look); resolve({ tile, pixels }); };
      const left = later(pixels);
      let share = 0;
      for (let index = 0; index < pixels.length; index += 4) if (pixels[index] > 250 && pixels[index + 1] < 5 && pixels[index + 2] > 250) share += 1;
      const last = pixels.length - 4;
      if (process.env.PROBE_FILE) appendFileSync(process.env.PROBE_FILE, `${left || timer ? 'LEFT' : 'clean'} ${JSON.stringify({ left, coverPercent: Math.round(share / pixels.length * 400), corner: [pixels[last + 2], pixels[last + 1], pixels[last]], dirty, ms: Date.now() - began })}\n`);
      if (left) timer = setTimeout(finish, COVER_LEFT_MS);
      else finish();
    };
    contents.on('paint', look);
  });
  const cover = nextFrame(isCovered);
  await contents.insertCSS(COVER, { cssOrigin: 'user' });
  const covered = (await cover).pixels;
  // The cover can go piece by piece. A page that really shows its colour only waits COVER_LEFT_MS longer.
  const finished = nextFrame(pixels => !isCovered(pixels), pixels => hasCoverLeft(pixels, covered));
  await contents.insertCSS(UNCOVER, { cssOrigin: 'user' });
  const { tile, pixels } = await finished;
  return isBlank(pixels) ? undefined : tile.toJPEG(JPEG_QUALITY);
}

/** Ends the page's process and waits for that: the next page may be given the same process until it is gone. */
async function endProcess(contents: WebContents): Promise<void> {
  const gone = new Promise<void>(resolve => { contents.once('render-process-gone', () => resolve()); });
  contents.forcefullyCrashRenderer();
  await withTimeout(gone, 1_000, undefined);
}

/**
 * A JPEG of the top of an untrusted page, or undefined when it can't be drawn in DRAW_LIMIT_MS or comes out blank.
 * It is drawn in a process of its own with scripts and network off, and in no window, so nothing shows and
 * nothing counts it as one of Pane's. Callers draw one page at a time.
 */
export async function drawPage(html: string, dark: boolean): Promise<Buffer | undefined> {
  const url = `${SCHEME}//page-${++nextPage}/`;
  // The view is held until its page is closed: garbage collection of a view ends its page mid-draw.
  let view: WebContentsView | undefined;
  try {
    view = new WebContentsView({ webPreferences: { session: sealedSession(), sandbox: true, contextIsolation: true, javascript: false, offscreen: { deviceScaleFactor: SCALE }, backgroundThrottling: false, additionalArguments: NO_DNS_PREFETCH } });
    const contents = view.webContents;
    pages.set(url, html);
    const died = new Promise<undefined>(resolve => { contents.once('render-process-gone', () => resolve(undefined)); });
    const picture = await withTimeout<Buffer | undefined | 'late'>(Promise.race([capture(contents, url, dark).catch(() => undefined), died]), DRAW_LIMIT_MS, 'late');
    if (picture !== 'late') return picture;
    // A page stuck in layout answers nothing, not even a close.
    if (!contents.isDestroyed()) await endProcess(contents);
    return undefined;
  } catch {
    return undefined;
  } finally {
    pages.delete(url);
    // Undefined, whatever its type says, once the page is destroyed, as when Pane quits.
    view?.webContents?.close();
  }
}

/**
 * A PNG or JPEG of `size` as a picture of the tile, through the system's thumbnailer; undefined when the platform has
 * none (Linux) or it gives nothing to see. Nothing is decoded on the main thread but the thumbnail.
 */
export async function shrinkImage(bytes: Buffer, type: string, size: { width: number; height: number }): Promise<{ bytes: Buffer; type: string } | undefined> {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return undefined;
  // macOS stretches a thumbnail to the box it is asked for, so the box has the shape the image is shown in.
  const [width, height] = isTurned(bytes) ? [size.height, size.width] : [size.width, size.height];
  const fit = Math.max(PREVIEW_WIDTH / width, PREVIEW_HEIGHT / height);
  const thumbnail = await systemThumbnail((file, box) => nativeImage.createThumbnailFromPath(file, box), bytes, type, { width: Math.ceil(width * fit), height: Math.ceil(height * fit) });
  if (!thumbnail || thumbnail.isEmpty() || !isThumbnailOf(thumbnail.toJPEG(JPEG_QUALITY), bytes)) return undefined;
  const given = thumbnail.getSize();
  const scale = Math.max(PREVIEW_WIDTH / given.width, PREVIEW_HEIGHT / given.height);
  const cover = { width: Math.ceil(given.width * scale), height: Math.ceil(given.height * scale) };
  const tile = thumbnail.resize(cover).crop({ x: Math.floor((cover.width - PREVIEW_WIDTH) / 2), y: 0, width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT });
  const pixels = tile.toBitmap();
  if (isBlank(pixels)) return undefined;
  for (let alpha = 3; alpha < pixels.length; alpha += 4) {
    // A JPEG would turn see-through parts black.
    if (pixels[alpha] < 255) return { bytes: tile.toPNG(), type: 'image/png' };
  }
  return { bytes: tile.toJPEG(JPEG_QUALITY), type: 'image/jpeg' };
}
