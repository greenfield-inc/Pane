import { nativeImage, session, WebContentsView, type Session, type WebContents } from 'electron';
import { boundary, decodeBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { NOTIFY_SUMMARY_CSP } from '../../../../shared/types/notify';
import { attachDebugger } from '../debuggerLifetime';
import { systemThumbnail, withTimeout } from '../pageAssets/resize';

/** A preview's pixels: the phone's Files grid tile (171 × 128 points) at 3x. */
const PREVIEW_WIDTH = 513;
const PREVIEW_HEIGHT = 384;
/** The width a page is laid out at: a phone's, as the approved design draws it. */
const PAGE_WIDTH = 390;
const SCALE = PREVIEW_WIDTH / PAGE_WIDTH;
/** How long one page may take to load and draw. */
const DRAW_LIMIT_MS = 4_000;
const JPEG_QUALITY = 80;

const SCHEME = 'pane-preview:';
/** The policy Pane's phone viewer shows a page under. `sandbox` also stops scripts, forms, popups and refreshes. */
const HEADERS = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `${NOTIFY_SUMMARY_CSP}; sandbox` };

const pages = new Map<string, string>();
/** No policy or request filter stops a page's `<link rel="dns-prefetch">` from looking up its host; this does. */
const NO_DNS_PREFETCH = ['--blink-settings=dnsPrefetchingEnabled=false'];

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

async function capture(contents: WebContents, url: string, dark: boolean): Promise<Buffer | undefined> {
  // Load-bearing: Electron 43 crashes, all of Pane with it, when a page is given a size before it holds a document.
  await contents.loadURL('about:blank');
  attachDebugger(contents);
  const send = (method: string, parameters: Record<string, JsonValue>) => contents.debugger.sendCommand(method, parameters);
  // An offscreen view in no window has no size of its own.
  await send('Emulation.setDeviceMetricsOverride', { width: PAGE_WIDTH, height: Math.round(PREVIEW_HEIGHT / SCALE), deviceScaleFactor: SCALE, mobile: true });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  await contents.loadURL(url);
  const shoot = () => send('Page.captureScreenshot', { format: 'jpeg', quality: JPEG_QUALITY });
  let shot = await shoot().catch(() => undefined);
  // Chromium refuses until a loaded page has drawn its first frame. A few more asks, then it is given up.
  for (let again = 0; !shot && again < 10 && !contents.isDestroyed(); again++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    shot = await shoot().catch(() => undefined);
  }
  const { data } = decodeBoundary(shot, boundary.object({ data: boundary.string }));
  const picture = Buffer.from(data, 'base64');
  return isBlank(nativeImage.createFromBuffer(picture).toBitmap()) ? undefined : picture;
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
    view = new WebContentsView({ webPreferences: { session: sealedSession(), sandbox: true, contextIsolation: true, javascript: false, offscreen: true, backgroundThrottling: false, additionalArguments: NO_DNS_PREFETCH } });
    pages.set(url, html);
    const picture = await withTimeout<Buffer | undefined | 'late'>(capture(view.webContents, url, dark).catch(() => undefined), DRAW_LIMIT_MS, 'late');
    if (picture !== 'late') return picture;
    // A page stuck in layout answers nothing, not even a close.
    await endProcess(view.webContents);
    return undefined;
  } catch {
    return undefined;
  } finally {
    pages.delete(url);
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  }
}

/**
 * A PNG or JPEG of `size` as a picture of the tile, through the system's thumbnailer; undefined when the platform has
 * none (Linux) or it gives nothing to see. Nothing is decoded on the main thread but the thumbnail.
 */
export async function shrinkImage(bytes: Buffer, type: string, size: { width: number; height: number }): Promise<{ bytes: Buffer; type: string } | undefined> {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return undefined;
  const scale = Math.max(PREVIEW_WIDTH / size.width, PREVIEW_HEIGHT / size.height);
  const cover = { width: Math.ceil(size.width * scale), height: Math.ceil(size.height * scale) };
  const thumbnail = await systemThumbnail((file, fit) => nativeImage.createThumbnailFromPath(file, fit), bytes, type, cover);
  if (!thumbnail || thumbnail.isEmpty()) return undefined;
  // macOS gives it at the screen's scale, so twice the pixels on a Retina one.
  const tile = thumbnail.resize(cover).crop({ x: Math.floor((cover.width - PREVIEW_WIDTH) / 2), y: 0, width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT });
  const pixels = tile.toBitmap();
  if (isBlank(pixels)) return undefined;
  for (let alpha = 3; alpha < pixels.length; alpha += 4) {
    // A JPEG would turn see-through parts black.
    if (pixels[alpha] < 255) return { bytes: tile.toPNG(), type: 'image/png' };
  }
  return { bytes: tile.toJPEG(JPEG_QUALITY), type: 'image/jpeg' };
}
