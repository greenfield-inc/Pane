import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Download, Maximize2, Share2, ZoomIn, ZoomOut, type LucideIcon } from 'lucide-react';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFWorker, RenderTask } from 'pdfjs-dist';
import { cn } from '../../utils/cn';
import { Bone, LoadingStatus, Skeleton, SkeletonSwap } from '../ui/Skeleton';
import { RemoteFileCard } from './FileCard';
import { usePdfFind, type PageMatches } from './pdfFind';
import { showHighlights, scrollRangeIntoView } from '../find/pageTextFinder';
import './pdfHighlights.css';
import { useFileSave } from './useFileSave';
import { PDF_ZOOM_STEPS, base64ToBytes, nextPdfZoom, pdfPageAt, pdfPageSize, savedFileName } from './documentFiles';

type PdfLibrary = typeof import('pdfjs-dist');

let library: Promise<{ lib: PdfLibrary; PdfWorker: new () => Worker }> | undefined;

/**
 * pdf.js, loaded the first time a PDF opens, so it is its own chunk and never part of the app's
 * start. The legacy build: the same viewer for a phone whose browser is a few years old. Its
 * worker is built by Vite into a `.js` file of the app's own origin: the web app's server sends
 * `.mjs` as a download, and its policy allows no blob workers.
 */
function loadPdfLibrary() {
  library ??= Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker')])
    .then(([lib, worker]) => ({ lib, PdfWorker: worker.default }))
    .catch((error: Error) => { library = undefined; throw error; });
  return library;
}

interface PageDimensions { width: number; height: number }

// pdf.js only requests ranges for HTTP URLs. Keep pane-media's grants and read
// each range through the same endpoint as other file previews.
async function pdfStream(lib: PdfLibrary, url: string, controller: AbortController, fail: () => void) {
  const rangeChunkSize = 256 * 1024;
  const read = async (begin: number, end: number) => {
    const response = await fetch(url, { headers: { Range: `bytes=${begin}-${end - 1}` }, signal: controller.signal });
    if (!response.ok) throw new Error('Cannot read PDF.');
    const bytes = new Uint8Array(await response.arrayBuffer());
    const length = Number(response.headers.get('Content-Range')?.split('/')[1]);
    if (response.status === 200 && begin === 0) return { bytes, length: bytes.length };
    if (!Number.isSafeInteger(length) || bytes.length !== Math.min(end, length) - begin) throw new Error('Incomplete PDF range.');
    return { bytes, length };
  };
  const { bytes, length } = await read(0, rangeChunkSize);
  if (bytes.length === length) return { data: bytes };
  const range = new lib.PDFDataRangeTransport(length, bytes, true);
  range.requestDataRange = (begin, end) => {
    void read(begin, end).then(chunk => {
      if (chunk.length !== length) throw new Error('PDF size changed.');
      if (!controller.signal.aborted) range.onDataRange(begin, chunk.bytes);
    }).catch(fail);
  };
  return { range, rangeChunkSize, disableStream: true, disableAutoFetch: true };
}

type PdfState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; pdf: PDFDocumentProxy; first: PageDimensions };

/** Opens the PDF's bytes in a worker of its own, and closes both when the viewer goes away. */
function usePdf(data: string | undefined, url: string | undefined): PdfState {
  const [state, setState] = useState<PdfState>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    let port: Worker | undefined;
    let worker: PDFWorker | undefined;
    let task: PDFDocumentLoadingTask | undefined;
    setState({ status: 'loading' });
    void (async () => {
      try {
        const { lib, PdfWorker } = await loadPdfLibrary();
        if (!live) return;
        const source = url ? await pdfStream(lib, url, controller, () => {
          if (live) setState({ status: 'failed' });
          controller.abort();
        }) : { data: base64ToBytes(data ?? '') };
        if (!live) return;
        const own = new PdfWorker();
        port = own;
        // A worker that never starts would leave the load waiting for ever.
        const workerFailed = new Promise<never>((_, reject) => {
          own.addEventListener('error', () => reject(new Error('The PDF worker did not start.')), { once: true });
        });
        workerFailed.catch(() => undefined);
        worker = lib.PDFWorker.create({ port: own });
        // Nothing in the file runs: pdf.js 6 has no eval path (`isEvalSupported` is gone), scripting
        // is a part of its full viewer that this never loads, and no WebAssembly is compiled.
        task = lib.getDocument({ ...source, worker, useWasm: false, enableXfa: false, verbosity: lib.VerbosityLevel.ERRORS });
        const pdf = await Promise.race([task.promise, workerFailed]);
        const { width, height } = (await pdf.getPage(1)).getViewport({ scale: 1 });
        if (live) setState({ status: 'ready', pdf, first: { width, height } });
      } catch {
        if (live) setState({ status: 'failed' });
      }
    })();
    return () => {
      live = false;
      controller.abort();
      const close = () => { worker?.destroy(); port?.terminate(); };
      if (task) void task.destroy().catch(() => undefined).then(close);
      else close();
    };
  }, [data, url]);
  return state;
}

const PAGE_GAP = 12;
const SIDE_PADDING = 12;

/** Only pages near the viewport with matches need the text layer's glyph positions. */
function PdfHighlights({ pdf, number, width, matches }: {
  pdf: PDFDocumentProxy; number: number; width: number; matches: PageMatches;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    let live = true;
    let layer: InstanceType<PdfLibrary['TextLayer']> | undefined;
    void (async () => {
      const [{ lib }, page] = await Promise.all([loadPdfLibrary(), pdf.getPage(number)]);
      if (!live) return;
      const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
      container.style.setProperty('--total-scale-factor', String(viewport.scale * page.userUnit));
      layer = new lib.TextLayer({ container, viewport, textContentSource: page.streamTextContent() });
      await layer.render();
      if (!live) return;
      const ranges: Range[] = [];
      let current: Range | null = null;
      for (const hit of matches.hits) {
        const start = layer.textDivs[hit.start.segment]?.firstChild;
        const end = layer.textDivs[hit.end.segment]?.firstChild;
        if (!start || !end) continue;
        const range = new Range();
        range.setStart(start, hit.start.offset);
        range.setEnd(end, hit.end.offset);
        ranges.push(range);
        if (hit === matches.current) current = range;
      }
      showHighlights(container, ranges, current);
      if (current && matches.reveal?.()) {
        scrollRangeIntoView(current, document.body);
      }
    })().catch(() => undefined);
    return () => {
      live = false;
      layer?.cancel();
      showHighlights(container, [], null);
      container.replaceChildren();
    };
  }, [pdf, number, width, matches]);
  return <div ref={ref} className="pdf-highlights" aria-hidden="true" />;
}

/**
 * One page: a box of the page's size at once, and its canvas drawn only while it is near the
 * viewport. A page that scrolls far away gives its canvas memory back.
 */
const PdfPage = memo(function PdfPage({ pdf, number, total, label, first, available, zoom, near, matches }: {
  pdf: PDFDocumentProxy;
  number: number;
  total: number;
  label: string;
  /** The first page's size, until this page's own is known. */
  first: PageDimensions;
  available: number;
  zoom: number;
  near: boolean;
  matches?: PageMatches;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [natural, setNatural] = useState<PageDimensions>(first);
  const [drawn, setDrawn] = useState(false);
  const size = pdfPageSize(natural, available, zoom, window.devicePixelRatio || 1);
  // pdf.js refuses two draws into one canvas at once, so each waits for the one before it to end.
  const drawing = useRef<Promise<void>>(Promise.resolve());
  const { scale, canvasWidth, canvasHeight } = size;
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    if (!near) {
      target.width = 0;
      target.height = 0;
      setDrawn(false);
      return;
    }
    let live = true;
    let task: RenderTask | undefined;
    drawing.current = drawing.current.then(async () => {
      if (!live) return;
      const page = await pdf.getPage(number);
      if (!live) return;
      const own = page.getViewport({ scale: 1 });
      if (Math.abs(own.width - natural.width) > 0.5 || Math.abs(own.height - natural.height) > 0.5) {
        // This page isn't the first page's size: lay it out again, and that pass draws it.
        setNatural({ width: own.width, height: own.height });
        return;
      }
      target.width = canvasWidth;
      target.height = canvasHeight;
      // No annotation layer is built, so a link in the PDF is ink on the page and never clickable.
      task = page.render({ canvas: target, viewport: page.getViewport({ scale }) });
      await task.promise;
      if (live) setDrawn(true);
    }).catch(() => undefined);
    return () => {
      live = false;
      task?.cancel();
    };
  }, [pdf, number, near, natural, scale, canvasWidth, canvasHeight]);
  return (
    <div
      className="relative shrink-0 overflow-hidden rounded-sm border border-border-secondary bg-surface-tertiary"
      style={{ width: size.cssWidth, height: size.cssHeight, boxSizing: 'content-box' }}
      data-testid="pdf-doc-page"
      data-pdf-page={number}
      data-drawn={drawn ? 'true' : 'false'}
    >
      <canvas ref={canvas} role="img" aria-label={`Page ${number} of ${total} of ${label}`} className={cn('block h-full w-full', !drawn && 'invisible')} />
      {near && matches && <PdfHighlights pdf={pdf} number={number} matches={matches} width={size.cssWidth} />}
    </div>
  );
});

function BarButton({ icon: Icon, label, onClick, disabled, testId }: { icon: LucideIcon; label: string; onClick: () => void; disabled?: boolean; testId: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="inline-flex h-11 w-10 shrink-0 items-center justify-center rounded-md text-text-secondary outline-none hover:bg-surface-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive disabled:opacity-40"
      data-testid={testId}
    >
      <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
    </button>
  );
}

/** A desktop preview streams from pane-media. A screen elsewhere already has the bytes. */
type PdfProps = { label: string } & (
  | { url: string; fallback: ReactNode; data?: never; machine?: never; path?: never; size?: never }
  | { data: string; path?: string; size?: number; machine: string; url?: never; fallback?: never }
);

export function PdfDocument({ data, url, fallback, label, path, size, machine }: PdfProps) {
  const state = usePdf(data, url);
  const name = savedFileName(path, label);
  const read = useCallback(() => Promise.resolve(data), [data]);
  const save = useFileSave({ name, mime: 'application/pdf', machine: machine ?? 'this computer', read });
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [available, setAvailable] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(1);
  const [near, setNear] = useState<ReadonlySet<number>>(() => new Set([1]));
  const pdf = state.status === 'ready' ? state.pdf : null;
  const matches = usePdfFind(pdf, scroller);
  const total = pdf?.numPages ?? 0;
  const laidOut = available > 0;
  const numbers = useMemo(() => Array.from({ length: total }, (_, index) => index + 1), [total]);

  // The column's width, as it changes (a rotated phone, a dragged divider).
  useEffect(() => {
    if (!scroller) return;
    const measure = () => setAvailable(Math.max(0, scroller.clientWidth - SIDE_PADDING * 2));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(scroller);
    return () => watch.disconnect();
  }, [scroller]);

  // Which pages are within a screen of the viewport: only those are drawn.
  useEffect(() => {
    if (!scroller || !pdf || !laidOut) return;
    const watch = new IntersectionObserver((entries) => {
      setNear((current) => {
        const next = new Set(current);
        for (const entry of entries) {
          const number = Number(entry.target.getAttribute('data-pdf-page'));
          if (entry.isIntersecting) next.add(number);
          else next.delete(number);
        }
        return next;
      });
    }, { root: scroller, rootMargin: '100% 0px' });
    scroller.querySelectorAll('[data-pdf-page]').forEach((element) => watch.observe(element));
    return () => watch.disconnect();
  }, [scroller, pdf, laidOut]);

  // "Page N of M", as the column scrolls.
  const frame = useRef(0);
  const onScroll = useCallback(() => {
    if (!scroller || frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const tops = Array.from(scroller.querySelectorAll<HTMLElement>('[data-pdf-page]'), (element) => element.offsetTop);
      setPage(pdfPageAt(tops, { scrollTop: scroller.scrollTop, height: scroller.clientHeight, scrollHeight: scroller.scrollHeight }));
    });
  }, [scroller]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  if (state.status === 'failed') {
    if (machine === undefined) return fallback;
    return <RemoteFileCard label={label} path={path ?? `${label}.pdf`} size={size} machine={machine} read={read} line={`Pane couldn't read ${name}. It may be damaged or locked with a password. Download it to open it in another app.`} />;
  }
  const skeleton = (
    <>
      <LoadingStatus label={`Opening ${label}`} />
      <Skeleton className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center border-b border-border-secondary px-3"><Bone className="h-3 w-24" /></div>
        <div className="min-h-0 flex-1 bg-surface-secondary p-3"><Bone className="mx-auto h-full w-full max-w-[980px]" /></div>
      </Skeleton>
    </>
  );
  return (
    <SkeletonSwap loading={state.status === 'loading'} skeleton={skeleton}>
      {state.status === 'ready' && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="pdf-doc">
          <div className="flex h-11 shrink-0 items-center border-b border-border-secondary pl-3 pr-1 text-[13px] text-text-secondary" data-testid="pdf-doc-bar">
            <span className="min-w-0 flex-1 truncate tabular-nums" aria-live="polite" data-testid="pdf-doc-pages">Page {Math.min(page, total)} of {total}</span>
            <BarButton icon={ZoomOut} label="Zoom out" onClick={() => setZoom((current) => nextPdfZoom(current, -1))} disabled={zoom <= PDF_ZOOM_STEPS[0]} testId="pdf-doc-zoom-out" />
            <BarButton icon={ZoomIn} label="Zoom in" onClick={() => setZoom((current) => nextPdfZoom(current, 1))} disabled={zoom >= PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1]} testId="pdf-doc-zoom-in" />
            <BarButton icon={Maximize2} label="Fit to width" onClick={() => setZoom(1)} disabled={zoom === 1} testId="pdf-doc-fit" />
            {data !== undefined && <BarButton icon={Download} label={`Download ${name}`} onClick={save.download} testId="pdf-doc-download" />}
            {data !== undefined && save.canShare && <BarButton icon={Share2} label={`Share ${name}`} onClick={save.share} testId="pdf-doc-share" />}
          </div>
          {save.line && <p className="shrink-0 border-b border-border-secondary px-3 py-2 text-[13px] text-text-secondary" role="status" data-testid="pdf-doc-line">{save.line}</p>}
          <div
            ref={setScroller}
            onScroll={onScroll}
            onKeyDown={event => {
              // A zoomed page scrolls sideways before the approval column can turn the page.
              const box = event.currentTarget;
              if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && box.scrollWidth > box.clientWidth) event.stopPropagation();
            }}
            tabIndex={0}
            role="group"
            aria-label={label}
            className="relative min-h-0 flex-1 overflow-auto overscroll-contain bg-surface-secondary outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive"
            data-find-pdf=""
            data-zoom={zoom}
            data-testid="pdf-doc-pages-scroll"
          >
            {laidOut && (
              <div className="mx-auto flex w-max min-w-full flex-col items-center" style={{ gap: PAGE_GAP, padding: SIDE_PADDING }}>
                {numbers.map((number) => (
                  <PdfPage key={number} pdf={state.pdf} number={number} total={total} label={label} first={state.first} available={available - 2} zoom={zoom} near={near.has(number)} matches={matches.get(number)} />
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </SkeletonSwap>
  );
}
