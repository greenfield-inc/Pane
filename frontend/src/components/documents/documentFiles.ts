import { DOCUMENT_BYTES_LIMIT, documentFileName } from '../../../../shared/utils/documentFile';
import { boundary, decodeBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { formatBytes } from '../../../../shared/utils/formatBytes';
import { nextZoom } from '../../../../shared/utils/zoomSteps';

/**
 * What the document surfaces share for a PDF or another file that isn't text: the words they say,
 * the bytes a computer sent as a file to save or share, and the PDF viewer's sizes.
 */

/**
 * True for a "text" document that is really a PDF: a computer running an older Pane read every
 * file it didn't know as text, so its PDF arrives as `%PDF-1.4…`. It is never shown as text.
 */
export function isPdfSentAsText(text: string): boolean {
  return text.startsWith('%PDF-');
}

/** The line shown in place of a PDF that came as text. */
export function outdatedPdfLine(label: string, machine: string): string {
  return `${label} is a PDF, and the Pane on ${machine} is too old to send one. Update Pane on ${machine}, then open it again.`;
}

/** The name a file is saved under: its own, or the link's label when the path has none. */
export function savedFileName(path: string | undefined, label: string): string {
  return (path && documentFileName(path)) || label;
}

/** Whether a computer sends a file of this size to another screen at all. */
export function fitsToSend(size: number): boolean {
  return size <= DOCUMENT_BYTES_LIMIT;
}

/** Why a file didn't come, and where to open it. `size` is unknown when only the refusal came back. */
export function tooBigToSendLine(name: string, machine: string, size?: number): string {
  const limit = formatBytes(DOCUMENT_BYTES_LIMIT);
  return size === undefined
    ? `${name} is more than Pane sends to another screen (${limit}). Open it on ${machine}.`
    : `${name} is ${formatBytes(size)}, more than Pane sends to another screen (${limit}). Open it on ${machine}.`;
}

/** The line a read that failed (the computer didn't answer, or refused) shows on the card. */
export function readFailedLine(name: string, machine: string): string {
  return `Couldn't read ${name} from ${machine}. Check the connection, then try again.`;
}

/** Base64 as bytes. Throws on text that isn't base64. */
export function base64ToBytes(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** A refused size has its own message. Missing files and malformed replies fail the read. */
export function downloadBytes(reply: JsonValue): string | undefined {
  const result = decodeBoundary(reply, boundary.union(
    boundary.object({ data: boundary.string }),
    boundary.object({ tooLarge: boundary.literal(true) }),
  ));
  return 'data' in result ? result.data : undefined;
}

/** A file a computer sent as base64, as a `File` the browser can save or share. */
export function fileFromBase64(data: string, name: string, mime: string): File {
  return new File([base64ToBytes(data)], name, { type: mime });
}

/** How long a download's object URL stays valid after the click: the browser has started reading it by then. */
const DOWNLOAD_URL_LIFE_MS = 10_000;

/** Saves a file through the browser's own download: a temporary link, clicked, and its object URL revoked afterwards. */
export function downloadFile(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFE_MS);
}

/** Whether this browser's share sheet takes a file of this name and type (a phone's does; most desktops' don't). */
export function canShareFile(name: string, mime: string): boolean {
  try {
    // Where there is no navigator at all, the read throws, and that is a "no" too.
    return 'share' in navigator && navigator.canShare?.({ files: [new File([], name, { type: mime })] }) === true;
  } catch {
    return false;
  }
}

/**
 * Opens the share sheet with the file. `shared`: sent or closed by the person (closing it is not a
 * failure). `tap-again`: the browser wants a fresh tap, since the read took longer than a tap
 * stays valid. `failed`: anything else.
 */
export async function shareFile(file: File): Promise<'shared' | 'tap-again' | 'failed'> {
  try {
    await navigator.share({ files: [file], title: file.name });
    return 'shared';
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'AbortError') return 'shared';
    return name === 'NotAllowedError' ? 'tap-again' : 'failed';
  }
}

/** The PDF viewer's zoom steps: 1 fits the page to the width. */
export const PDF_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

/** The next zoom step up or down from `zoom`; the same value at either end. */
export function nextPdfZoom(zoom: number, direction: 1 | -1): number {
  return nextZoom(PDF_ZOOM_STEPS, zoom, direction);
}

/** The widest a page is drawn at "fit": a wide desktop column doesn't blow a page up past reading size. */
const PDF_FIT_MAX_WIDTH = 980;
/** The most pixels one page's canvas holds: under the 16.7 million a phone's browser allows. */
const PDF_CANVAS_MAX_PIXELS = 12_000_000;

export interface PdfPageSize {
  /** The page on screen, in CSS pixels. */
  cssWidth: number;
  cssHeight: number;
  /** The scale pdf.js draws at, and the canvas it draws into (CSS size times the screen's pixel ratio, capped). */
  scale: number;
  canvasWidth: number;
  canvasHeight: number;
}

/**
 * How big a page is drawn: `available` is the column's width, `page` its size at scale 1 (PDF
 * points), `zoom` 1 for fit. The canvas has the screen's pixel ratio so text is crisp, less when
 * that would be more pixels than a canvas holds.
 */
export function pdfPageSize(page: { width: number; height: number }, available: number, zoom: number, pixelRatio: number): PdfPageSize {
  const fit = Math.max(1, Math.min(available, PDF_FIT_MAX_WIDTH));
  const cssWidth = Math.max(1, Math.floor(fit * zoom));
  const cssScale = cssWidth / page.width;
  const cssHeight = Math.max(1, Math.round(page.height * cssScale));
  const wanted = Math.max(1, pixelRatio);
  const ratio = Math.min(wanted, Math.sqrt(PDF_CANVAS_MAX_PIXELS / (cssWidth * cssHeight)));
  // Whole pixels: to the nearest at the screen's ratio, down when held under the cap.
  const whole = ratio < wanted ? Math.floor : Math.round;
  const canvasWidth = Math.max(1, whole(cssWidth * ratio));
  return { cssWidth, cssHeight, scale: canvasWidth / page.width, canvasWidth, canvasHeight: Math.max(1, whole(cssHeight * ratio)) };
}

/**
 * The page (from 1) "Page N of M" names: the one a third of the way down the viewport, given each
 * page's top in the column; the first page before any scrolling, and the last once the column is
 * scrolled to its end.
 */
export function pdfPageAt(tops: readonly number[], view: { scrollTop: number; height: number; scrollHeight: number }): number {
  if (view.scrollTop <= 0) return 1;
  if (tops.length > 0 && view.scrollTop + view.height >= view.scrollHeight - 1) return tops.length;
  const offset = view.scrollTop + view.height / 3;
  let page = 1;
  for (let index = 0; index < tops.length; index += 1) {
    if (tops[index] <= offset) page = index + 1;
    else break;
  }
  return page;
}
