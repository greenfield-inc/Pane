import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { NotifyItem } from '../../../../../shared/types/notify';
import { isImageDataUrl, PAGE_IMAGE_CHANNEL, type PageImageRead } from '../../../../../shared/types/approvalPage';
import { boundary, decodeOptionalBoundary } from '../../../../../shared/validation/boundaryDecoder';
import { notifyApi } from '../../../stores/notifyStore';
import { isTypingTarget } from '../../../utils/typingTarget';
import { cn } from '../../../utils/cn';
import { readCommentImage } from '../commentImages';
import { hostItemId } from '../summaryPage';
import { allImages, opensFull, placeOf, step, type ViewerImage } from './approvalImages';
import { closeImageViewer, useImageViewerStore } from './imageViewerStore';
import { useApprovalImages } from './useApprovalImages';

/**
 * Pane's image viewer (D-680): over the approval's own split, every image in the approval in tab
 * order. ← → move (wrapping), Home and End jump, Esc closes, a click on the image or Space or F
 * switches Fit and Full size. A long screenshot opens at Full size. An image the holding machine
 * shrank to send is swapped for its original when that machine can send it.
 */

type Mode = 'fit' | 'full';

const pageImageSchema = boundary.union(
  boundary.object({ kind: boundary.literal('image'), dataUrl: boundary.string }),
  boundary.object({ kind: boundary.literal('missing'), message: boundary.string }),
);

/** The original of a shrunk image, or a comment's picture, read from the machine holding the approval; never rejects. */
async function readOriginal(item: NotifyItem, image: ViewerImage): Promise<PageImageRead> {
  if (image.original && 'file' in image.original) return readCommentImage(item, image.original.file);
  const read = notifyApi()?.read;
  if (!read || !image.original) return { kind: 'missing', message: 'This screen has no connection to read the original through.' };
  try {
    const { data } = await read(item.machineId ?? 'local', PAGE_IMAGE_CHANNEL, [hostItemId(item), image.original.source, image.original.ref]);
    const answer = decodeOptionalBoundary(data, pageImageSchema);
    if (answer?.kind === 'image' && isImageDataUrl(answer.dataUrl)) return { kind: 'image', dataUrl: answer.dataUrl };
    return { kind: 'missing', message: answer?.kind === 'missing' ? answer.message : 'The machine sent no original.' };
  } catch {
    // An older Pane on that machine doesn't know the read: the shrunk copy is all there is.
    return { kind: 'missing', message: `${item.machine ?? 'The machine holding this approval'} can't send the original yet: it needs the newer Pane.` };
  }
}

/** What a key does in the viewer: ← → step, Home and End jump, Esc closes, Space or F switches Fit and Full size. */
function viewerKeyAction(key: string): 'previous' | 'next' | 'first' | 'last' | 'close' | 'mode' | undefined {
  switch (key) {
    case 'ArrowLeft': return 'previous';
    case 'ArrowRight': return 'next';
    case 'Home': return 'first';
    case 'End': return 'last';
    case 'Escape': return 'close';
    case ' ': case 'f': case 'F': return 'mode';
    default: return undefined;
  }
}

/** Mounts in an approval column; shows only while the viewer is open for this approval. */
export function ApprovalImageViewer({ item }: { item: NotifyItem }) {
  const open = useImageViewerStore((state) => state.open);
  const showing = open?.itemId === item.id ? open : null;
  if (!showing) return null;
  if (showing.list) return <ImageViewer key={showing.tabKey} list={showing.list} start={showing} readOriginal={(image) => readOriginal(item, image)} onClose={closeImageViewer} />;
  return <ApprovalImages key={`${showing.tabKey}\0${showing.src.length}\0${showing.src.slice(-64)}`} item={item} tabKey={showing.tabKey} src={showing.src} />;
}

function ApprovalImages({ item, tabKey, src }: { item: NotifyItem; tabKey: string; src: string }) {
  const tabs = useApprovalImages(item, true);
  // The clicked image is shown at once, before its tab's list is read; one the page made with its own
  // script, which the parsed page lacks, keeps a place after its tab's images.
  const list = useMemo(() => {
    const read = allImages(tabs);
    if (placeOf(read, tabKey, src) >= 0) return read;
    const clicked: ViewerImage = { src, caption: '', tab: '', tabKey };
    const order = tabs.map((tab) => tab.tabKey);
    const rank = order.indexOf(tabKey);
    // After its own tab's images, before the next tab's.
    const next = read.findIndex((image) => order.indexOf(image.tabKey) > rank);
    const place = rank < 0 || next < 0 ? read.length : next;
    return [...read.slice(0, place), clicked, ...read.slice(place)];
  }, [tabs, tabKey, src]);
  const loading = tabs.length === 0 || tabs.some((tab) => tab.images === undefined);
  return <ImageViewer list={list} start={{ tabKey, src }} loading={loading} readOriginal={(image) => readOriginal(item, image)} onClose={closeImageViewer} />;
}

/** A comment's pictures have no `src` of their own, so the tab tells them apart. */
const keyOf = (image: ViewerImage) => `${image.tabKey}\0${image.src}`;

interface ImageViewerProps {
  list: readonly ViewerImage[];
  start: Pick<ViewerImage, 'tabKey' | 'src'>;
  /** More images may still join the list. */
  loading?: boolean;
  /** Asks for the original of an image shrunk to send. */
  readOriginal?: (image: ViewerImage) => Promise<PageImageRead>;
  onClose: () => void;
}

/** The viewer itself, over the nearest positioned box: an approval's split, or a chat. */
export function ImageViewer({ list, start, loading = false, readOriginal, onClose }: ImageViewerProps) {
  const [current, setCurrent] = useState(start);
  const [mode, setMode] = useState<Mode>('fit');
  /** Set once the person picks a mode: from then on it stays across images. */
  const chosen = useRef(false);
  const [originals, setOriginals] = useState<Map<string, PageImageRead | 'loading'>>(new Map());
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const index = Math.max(0, placeOf(list, current.tabKey, current.src));
  const image = list[index];

  const move = (by: number) => {
    const next = list[step(index, list.length, by)];
    if (next) setCurrent({ tabKey: next.tabKey, src: next.src });
  };
  const jump = (to: number) => {
    const next = list[to];
    if (next) setCurrent({ tabKey: next.tabKey, src: next.src });
  };
  const toggle = () => {
    chosen.current = true;
    setMode((value) => (value === 'fit' ? 'full' : 'fit'));
  };

  // Focus comes into the viewer (out of the page that was clicked), and goes back when it closes.
  useLayoutEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    rootRef.current?.focus({ preventScroll: true });
    return () => { if (before?.isConnected) before.focus({ preventScroll: true }); };
  }, []);

  // The viewer's keys come first: the approval's pager, and Esc for a split or an expanded tab, wait.
  const keys = useRef({ move, jump, toggle, onClose, total: list.length });
  keys.current = { move, jump, toggle, onClose, total: list.length };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      if (isTypingTarget(event.target)) return;
      const action = viewerKeyAction(event.key);
      if (!action) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (action === 'previous') keys.current.move(-1);
      else if (action === 'next') keys.current.move(1);
      else if (action === 'first') keys.current.jump(0);
      else if (action === 'last') keys.current.jump(keys.current.total - 1);
      else if (action === 'close') keys.current.onClose();
      else keys.current.toggle();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // A shrunk image: its original is asked for once, and shown when it comes.
  useEffect(() => {
    if (!readOriginal || !image?.original || originals.has(keyOf(image))) return;
    setOriginals((map) => new Map(map).set(keyOf(image), 'loading'));
    void readOriginal(image).then((answer) => setOriginals((map) => new Map(map).set(keyOf(image), answer)));
  }, [image, readOriginal, originals]);
  const original = image ? originals.get(keyOf(image)) : undefined;
  const missing = original && original !== 'loading' && original.kind === 'missing' ? original.message : undefined;
  const shown = original && original !== 'loading' && original.kind === 'image' ? original.dataUrl : image?.src;
  const reduced = Boolean(image?.original) && !(original && original !== 'loading' && original.kind === 'image');

  const onLoad = (event: React.SyntheticEvent<HTMLImageElement>) => {
    if (chosen.current) return;
    const stage = stageRef.current;
    if (!stage) return;
    const { naturalWidth, naturalHeight } = event.currentTarget;
    setMode(opensFull({ width: naturalWidth, height: naturalHeight }, { width: stage.clientWidth, height: stage.clientHeight }) ? 'full' : 'fit');
  };

  const position = list.length > 0 ? `${index + 1} / ${list.length}` : '1 / 1';
  const caption = image ? [...new Set([image.caption, image.tab])].filter(Boolean).join(' · ') : '';
  return (
    <div ref={rootRef} role="dialog" aria-modal="true" aria-label="Image viewer" tabIndex={-1}
      className="absolute inset-0 z-50 flex min-h-0 flex-col bg-bg-primary outline-none" data-testid="approval-image-viewer" data-mode={mode} data-index={index} data-total={list.length}>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border-primary px-2 text-[13px]">
        <button type="button" onClick={() => move(-1)} aria-label="Previous image" title="Previous (←)" disabled={list.length < 2}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-40" data-testid="approval-image-previous">
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="shrink-0 tabular-nums text-text-secondary" aria-live="polite" data-testid="approval-image-position">{position}{loading ? '…' : ''}</span>
        <button type="button" onClick={() => move(1)} aria-label="Next image" title="Next (→)" disabled={list.length < 2}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-40" data-testid="approval-image-next">
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="min-w-0 flex-1 truncate text-text-primary" data-testid="approval-image-caption">{caption}</span>
        {reduced && (image?.src || !missing) && (
          <span className="shrink-0 rounded bg-surface-tertiary px-1.5 py-px text-[11.5px] text-text-secondary" data-testid="approval-image-reduced"
            title={missing ?? 'Getting the original'}>
            {original === 'loading' || original === undefined ? 'Getting the original…' : 'Reduced to send'}
          </span>
        )}
        {/* One fixed-size box for both labels, so nothing beside it moves. */}
        <button type="button" onClick={toggle} aria-pressed={mode === 'full'} title="Fit or full size (Space or F)"
          className="inline-flex h-8 w-[88px] shrink-0 items-center justify-center rounded-md border border-border-primary text-text-secondary hover:bg-surface-hover hover:text-text-primary" data-testid="approval-image-mode">
          {mode === 'fit' ? 'Full size' : 'Fit'}
        </button>
        <button type="button" onClick={onClose} aria-label="Close image viewer" title="Close (Esc)"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary" data-testid="approval-image-close">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {/* A click on the picture switches Fit and Full size; a click beside it, fitted, closes. Keyboards have F, Space and Esc (above) and the bar's buttons. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the keys are the viewer's own (F, Space, Esc), handled for the whole window above */}
      <div ref={stageRef} className={cn('relative min-h-0 flex-1 bg-surface-secondary', mode === 'full' ? 'overflow-auto' : 'overflow-hidden')}
        onClick={(event) => {
          if (event.target instanceof HTMLImageElement) toggle();
          else if (mode === 'fit') onClose();
        }} data-testid="approval-image-stage">
        {!shown && missing && <p className="flex h-full items-center justify-center p-4 text-[13px] text-text-secondary" role="status">{missing}</p>}
        {shown && (mode === 'fit' ? (
          <div className="flex h-full w-full items-center justify-center p-4">
            <img src={shown} alt={image?.caption ?? ''} onLoad={onLoad} draggable={false}
              className="block max-h-full max-w-full cursor-zoom-in object-contain" data-testid="approval-image-shown" />
          </div>
        ) : (
          <div className="flex min-h-full w-full justify-center p-4">
            <img src={shown} alt={image?.caption ?? ''} onLoad={onLoad} draggable={false}
              className="block h-auto max-w-full cursor-zoom-out self-start" data-testid="approval-image-shown" />
          </div>
        ))}
      </div>
    </div>
  );
}
