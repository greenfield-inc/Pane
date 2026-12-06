/**
 * Messages between the native screen and the PDF page inside the document WebView. The page lives
 * in `native/pdf-web/` and is bundled into `pdfHtml.generated.ts` by `node scripts/build-pdf-web.mjs`.
 */

/** Native → page. */
export type PdfCommand =
  /** The colour behind the pages and of the line around each. */
  | { type: 'theme'; backdrop: string; edge: string }
  /** The next part of the file, in base64 (see {@link base64Chunks}). */
  | { type: 'chunk'; data: string }
  /** Every part has arrived: draw the file. */
  | { type: 'open' };

/** Page → native. */
export type PdfPageEvent =
  /** The page is listening. */
  | { type: 'ready' }
  | { type: 'loaded'; pages: number }
  /** The page at the middle of the screen. */
  | { type: 'page'; page: number }
  /** pdf.js couldn't open the file: it asks for a password, or isn't a PDF it can read. */
  | { type: 'error'; reason: 'password' | 'damaged' };

export function parsePdfEvent(raw: string): PdfPageEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const event = value as { type?: unknown; pages?: unknown; page?: unknown; reason?: unknown };
  const count = (candidate: unknown): candidate is number => typeof candidate === 'number' && Number.isInteger(candidate) && candidate > 0;
  if (event.type === 'ready') return { type: 'ready' };
  if (event.type === 'loaded' && count(event.pages)) return { type: 'loaded', pages: event.pages };
  if (event.type === 'page' && count(event.page)) return { type: 'page', page: event.page };
  if (event.type === 'error') return { type: 'error', reason: event.reason === 'password' ? 'password' : 'damaged' };
  return null;
}

/** One call into the page carries this much base64 at most: a WebView takes a long script badly. */
const CHUNK_CHARS = 256 * 1024;

/**
 * A file's base64 in parts the page can decode one at a time: each but the last is a whole number
 * of 4-character groups.
 */
export function base64Chunks(data: string, size = CHUNK_CHARS): string[] {
  const step = Math.max(4, size - (size % 4));
  const chunks: string[] = [];
  for (let start = 0; start < data.length; start += step) chunks.push(data.slice(start, start + step));
  return chunks;
}

/** The script that hands the page one command. */
export function pdfCommandScript(command: PdfCommand): string {
  // JSON is a JavaScript expression once these two line separators are escaped.
  const json = JSON.stringify(command).replace(/[\u2028\u2029]/gu, separator => (separator === '\u2028' ? '\\u2028' : '\\u2029'));
  return `window.panePdf.receive(${json});true;`;
}
