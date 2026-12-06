// The PDF page that runs inside the document WebView. `node scripts/build-pdf-web.mjs` bundles it, with
// pdf.js, into src/features/pages/pdfHtml.generated.ts, so the WebView needs no network.
import { AnnotationMode, getDocument, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
// pdf.js parses in a worker it loads from a URL; a page with no address has none to load. Bundled
// in, the worker's code runs on the page itself (pdf.js finds it on `globalThis.pdfjsWorker`).
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';

import type { PdfCommand, PdfPageEvent } from '../src/features/pages/pdfBridge';

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(message: string): void };
    panePdf: { receive(command: PdfCommand): void };
  }
}

const post = (event: PdfPageEvent) => window.ReactNativeWebView?.postMessage(JSON.stringify(event));

/** A canvas is drawn this many times sharper than the screen needs at most, however far the person zooms in. */
const MAX_SHARPNESS = 4;
/** The most pixels one page's canvas holds (a phone's WebView refuses, or runs out on, much more). */
const MAX_CANVAS_PIXELS = 12_000_000;
/** Pages this far above and below the screen stay drawn; the rest give their memory back. */
const KEEP_PAGES = 2;

const container = document.getElementById('pages')!;

interface PageSlot {
  number: number;
  element: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  /** The sharpness the canvas was drawn at; 0 when it holds nothing. */
  drawn: number;
  task: RenderTask | null;
}

let chunks: string[] = [];
let pdf: PDFDocumentProxy | null = null;
let slots: PageSlot[] = [];
let shown = 0;

/** How many canvas pixels a CSS pixel gets: the screen's own density times how far the person has zoomed in. */
function sharpness(): number {
  const zoom = window.visualViewport?.scale ?? 1;
  return (window.devicePixelRatio || 1) * Math.min(Math.max(zoom, 1), MAX_SHARPNESS);
}

function bytesOf(base64: string[]): Uint8Array {
  // Every chunk but the last is a whole number of 4-character groups, so each decodes alone.
  const parts = base64.map(chunk => atob(chunk));
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    for (let index = 0; index < part.length; index += 1) bytes[offset + index] = part.charCodeAt(index);
    offset += part.length;
  }
  return bytes;
}

async function draw(slot: PageSlot): Promise<void> {
  if (!pdf) return;
  const wanted = sharpness();
  // Already drawn at least this sharp, or being drawn.
  if (slot.task || slot.drawn >= wanted) return;
  const page = await pdf.getPage(slot.number);
  const base = page.getViewport({ scale: 1 });
  slot.element.style.aspectRatio = `${base.width} / ${base.height}`;
  const cssWidth = slot.element.clientWidth;
  if (cssWidth <= 0) return;
  let scale = (cssWidth * wanted) / base.width;
  const pixels = base.width * base.height * scale * scale;
  if (pixels > MAX_CANVAS_PIXELS) scale *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);
  const viewport = page.getViewport({ scale });
  // Drawn off the page and swapped in whole, so a sharper redraw never blanks what is on screen.
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  // Forms as they were filled in; no links, buttons or scripts from the file.
  const task = page.render({ canvas, viewport, annotationMode: AnnotationMode.ENABLE });
  slot.task = task;
  try {
    await task.promise;
  } catch {
    // Cancelled (the page left the screen) or a page pdf.js can't draw: it stays blank.
    canvas.width = 0;
    return;
  } finally {
    if (slot.task === task) slot.task = null;
  }
  release(slot);
  slot.canvas = canvas;
  slot.drawn = wanted;
  slot.element.appendChild(canvas);
}

function release(slot: PageSlot): void {
  slot.task?.cancel();
  slot.task = null;
  if (slot.canvas) {
    // A canvas keeps its pixels until it is resized, even once removed.
    slot.canvas.width = 0;
    slot.canvas.remove();
    slot.canvas = null;
  }
  slot.drawn = 0;
}

/** Draws the pages on and near the screen, frees the far ones, and says which page the person is on. */
function update(): void {
  if (!slots.length) return;
  const middle = window.innerHeight / 2;
  let current = slots[0];
  let first = -1;
  let last = -1;
  for (const slot of slots) {
    const box = slot.element.getBoundingClientRect();
    if (box.bottom > 0 && box.top < window.innerHeight) {
      if (first < 0) first = slot.number;
      last = slot.number;
    }
    if (box.top <= middle) current = slot;
  }
  if (first < 0) return;
  for (const slot of slots) {
    if (slot.number >= first - KEEP_PAGES && slot.number <= last + KEEP_PAGES) void draw(slot);
    else release(slot);
  }
  if (current.number !== shown) {
    shown = current.number;
    post({ type: 'page', page: shown });
  }
}

let frame = 0;
function schedule(): void {
  if (frame) return;
  frame = requestAnimationFrame(() => { frame = 0; update(); });
}

async function open(): Promise<void> {
  let bytes: Uint8Array;
  try {
    bytes = bytesOf(chunks);
  } catch {
    post({ type: 'error', reason: 'damaged' });
    return;
  } finally {
    chunks = [];
  }
  try {
    pdf = await getDocument({
      data: bytes,
      // Nothing in the file runs (pdf.js draws; it has no script engine here, and the page's policy
      // forbids eval), and nothing is fetched: the page has no network.
      enableXfa: false, useWorkerFetch: false, useWasm: false,
      stopAtErrors: false,
    }).promise;
  } catch (error) {
    post({ type: 'error', reason: error instanceof Error && error.name === 'PasswordException' ? 'password' : 'damaged' });
    return;
  }
  // Every page starts at the first page's shape; each takes its own when it is drawn.
  const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
  slots = Array.from({ length: pdf.numPages }, (_, index) => {
    const element = document.createElement('div');
    element.className = 'page';
    element.style.aspectRatio = `${first.width} / ${first.height}`;
    container.appendChild(element);
    return { number: index + 1, element, canvas: null, drawn: 0, task: null };
  });
  post({ type: 'loaded', pages: pdf.numPages });
  update();
}

let settle = 0;
window.addEventListener('scroll', schedule, { passive: true });
window.addEventListener('resize', schedule);
// A pinch ends: draw what is on screen again, sharp at the new size.
window.visualViewport?.addEventListener('resize', () => {
  clearTimeout(settle);
  settle = window.setTimeout(schedule, 180);
});
window.visualViewport?.addEventListener('scroll', schedule);

window.panePdf = {
  receive(command) {
    if (command.type === 'theme') {
      document.documentElement.style.setProperty('--backdrop', command.backdrop);
      document.documentElement.style.setProperty('--edge', command.edge);
    } else if (command.type === 'chunk') chunks.push(command.data);
    else void open();
  },
};

post({ type: 'ready' });
