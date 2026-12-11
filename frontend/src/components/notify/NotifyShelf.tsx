import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Check } from 'lucide-react';
import type { NotifyCommand, NotifyItem, NotifySnapshot } from '../../../../shared/types/notify';
import { compactText } from '../../../../shared/approvalCompact';
import { approvalDraft, setApprovalDraft } from '../../stores/approvalDrafts';
import { notifyItem, sendNotify } from '../../stores/notifyStore';
import { isMac, isWindows } from '../../utils/platformUtils';
import { isTypingTarget } from '../../utils/typingTarget';
import { cn } from '../../utils/cn';
import { CARD_FOCUS_TARGET, NotifyCard } from './NotifyCard';
import { NOTIFY_KIND_DOT, relativeAge, shortcutLabel } from './notifyFormat';
import { useNow } from './useNow';
import { useChoicePictures } from './ShelfChoices';
import {
  ALL_CLEAR_HOLD_MS, COLLAPSE, CROSSFADE_MS, EXPAND_DWELL_MS, IDLE_MS, NEXT_CARD_MS, OPEN, prefersReducedMotion,
  SENT_HOLD_MS, SLOT_STAGGER_MS, TUCK, UNDO_MS,
} from './shelfMotion';

/** The shelf's row: its height and its gap to the window's bottom edge. */
const SHELF_HEIGHT = 104;
const SHELF_BOTTOM = 18;
/** Between the shelf and the open card above it. */
const CARD_GAP = 14;
/** Idle: the shelf sinks this far, leaving a 38 px edge of each slot above the screen's edge. */
const TUCK_DEPTH = 66;
const COUNTER_WIDTH = 124;
const SLOT_GAP = 10;
const THUMB_MAX = 188;
const THUMB_MIN = 150;
const SENT_PILL = 56;
/** The window's sides, kept clear so the card's shadow isn't cut. */
const SIDE_ROOM = 12;

type SlotState = 'waiting' | 'sent' | 'leaving';
interface Slot {
  id: string;
  state: SlotState;
  /** When its Undo started (epoch ms). */
  sentAt?: number;
}

/** The parts of the shelf that take the mouse; clicks anywhere else pass through to the app beneath. */
const HIT = 'data-shelf-hit';
const hit = { [HIT]: '' } as const;

const onLinux = (): boolean => !isMac() && !isWindows();

/** What waits on the shelf: the queue less what the person hid (closed or snoozed). */
function waitingIds(snapshot: NotifySnapshot): string[] {
  const hidden = new Set(snapshot.hidden);
  return snapshot.queue.filter((id) => !hidden.has(id) && notifyItem(snapshot, id)?.state === 'waiting');
}

/**
 * The shelf's slots, kept in place across snapshots: a new approval joins at the front (the queue
 * is newest first), an answered one stays as its Sent pill while Undo runs, then leaves.
 */
function nextSlots(previous: Slot[], snapshot: NotifySnapshot, now: number): Slot[] {
  const waiting = waitingIds(snapshot);
  const known = new Set(previous.map((slot) => slot.id));
  const kept = previous.flatMap((slot): Slot[] => {
    if (waiting.includes(slot.id)) return [{ id: slot.id, state: 'waiting' }];
    const item = notifyItem(snapshot, slot.id);
    if (item?.state === 'sent' && slot.state !== 'leaving') return [{ id: slot.id, state: 'sent', sentAt: slot.sentAt ?? now }];
    return slot.state === 'leaving' ? [slot] : [{ id: slot.id, state: 'leaving' }];
  });
  const arrivals = waiting.filter((id) => !known.has(id)).map((id): Slot => ({ id, state: 'waiting' }));
  return [...arrivals, ...kept];
}

function sameSlots(a: Slot[], b: Slot[]): boolean {
  return a.length === b.length && a.every((slot, index) => slot.id === b[index].id && slot.state === b[index].state);
}

function animate(element: Element | null | undefined, keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation | null {
  return element?.animate(keyframes, options) ?? null;
}

/** Runs `then` once the animation ends, or at once without one (a cancelled one counts as ended). */
function afterAnimation(animation: Animation | null, then: () => void): void {
  if (!animation) { then(); return; }
  animation.finished.then(then, then);
}

/** The mouse: macOS and Windows forward moves to the transparent window, so the page turns mouse input on over its parts. */
function usePointerPassThrough(rootRef: React.RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const api = window.electronAPI?.notify;
    if (!api || onLinux()) return;
    let over = false;
    const set = (next: boolean) => {
      if (next === over) return;
      over = next;
      api.setShelfMouse(next);
    };
    const move = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      set(Boolean(target?.closest(`[${HIT}]`)));
    };
    const leave = () => set(false);
    document.addEventListener('mousemove', move, { passive: true });
    document.addEventListener('mouseleave', leave);
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseleave', leave);
      set(false);
    };
  }, [rootRef]);
}

/** Linux X11 forwards no mouse moves: the window's shape is its parts, set again whenever a morph ends. */
function useHitAreas(rootRef: React.RefObject<HTMLDivElement | null>, key: string): void {
  useLayoutEffect(() => {
    const api = window.electronAPI?.notify;
    const root = rootRef.current;
    if (!api || !root || !onLinux()) return;
    let live = true;
    const rects = () => [...root.querySelectorAll(`[${HIT}]`)].map((element) => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    }).filter((box) => box.width > 0 && box.height > 0);
    // During a morph the shape covers where things start and where they end.
    const start = rects();
    requestAnimationFrame(() => {
      if (!live) return;
      api.setShelfHitAreas([...start, ...rects()]);
      void Promise.allSettled(document.getAnimations().map((animation) => animation.finished)).then(() => {
        if (live) api.setShelfHitAreas(rects());
      });
    });
    return () => { live = false; };
  }, [rootRef, key]);
}

/** Whether the shelf's window has the keyboard: the person gave it with a click, a field or the shortcut. */
function useHasKeys(): boolean {
  const [keys, setKeys] = useState(() => document.hasFocus());
  useEffect(() => {
    const on = () => setKeys(true);
    const off = () => setKeys(false);
    window.addEventListener('focus', on);
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', off);
    };
  }, []);
  return keys;
}

function ThumbFace({ item, compact }: { item: NotifyItem; compact?: boolean }) {
  const now = useNow();
  const text = compactText(item);
  const pictures = useChoicePictures(item, compact ? [] : (item.choices ?? []).slice(0, 2));
  const urls = [...pictures.values()].filter((url) => url !== 'loading' && url !== 'failed');
  const more = (item.choices?.length ?? 0) - 2;
  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-text-tertiary">
        <span className={cn('h-[7px] w-[7px] shrink-0 rounded-full', NOTIFY_KIND_DOT[item.ui])} aria-hidden="true" />
        <span className="truncate font-medium text-text-secondary">{item.source.agent}</span>
        <span className="ml-auto shrink-0">{relativeAge(item.createdAt, now)}</span>
      </div>
      <div className={cn('text-[13px] font-semibold leading-[1.3] tracking-[-0.005em] text-text-primary', compact ? 'line-clamp-1' : 'line-clamp-2')}>
        {text.headline.text}
      </div>
      {!compact && (
        <div className="flex min-w-0 items-center gap-1 self-end">
          {urls.length > 0
            ? urls.map((url) => <img key={url.slice(-32)} src={url} alt="" className="h-7 w-[50px] rounded-[5px] object-cover ring-1 ring-border-secondary" />)
            : <span className="truncate text-[11.5px] text-text-tertiary">{text.words.slice(0, 2).map((word) => word.text).join(' · ')}</span>}
          {more > 0 && <span className="ml-0.5 shrink-0 text-[11.5px] text-text-tertiary">+{more}</span>}
        </div>
      )}
    </>
  );
}

const FACE = 'absolute inset-0 rounded-2xl bg-surface-primary ring-1 ring-border-secondary shadow-card';

/** Idle: each slot sinks into the screen edge, one after another; it comes back on the shelf's spring. */
function tuckStyle(tucked: boolean, index: number): CSSProperties {
  if (prefersReducedMotion()) return { transform: tucked ? `translateY(${TUCK_DEPTH}px)` : 'none' };
  return {
    transform: tucked ? `translateY(${TUCK_DEPTH}px)` : 'none',
    transition: tucked
      ? `transform ${TUCK.duration}ms ${TUCK.easing} ${index * TUCK.stagger}ms`
      : `transform ${OPEN.duration}ms ${OPEN.easing} ${index * SLOT_STAGGER_MS}ms`,
  };
}

interface ThumbProps {
  slot: Slot;
  item: NotifyItem;
  index: number;
  width: number;
  open: boolean;
  tucked: boolean;
  onOpen: () => void;
  onUndo: () => void;
}

function Thumb({ slot, item, index, width, open, tucked, onOpen, onUndo }: ThumbProps) {
  const sent = slot.state === 'sent';
  const left = sent && slot.sentAt ? Math.max(0, UNDO_MS - (Date.now() - slot.sentAt)) : 0;
  return (
    <div
      className="relative shrink-0"
      style={{ width, height: SHELF_HEIGHT }}
      data-shelf-slot={item.id}
      data-state={slot.state}
    >
      <div className="relative h-full" style={tuckStyle(tucked, index)}>
        {/* The open card's slot stays as an empty well, so the shelf doesn't shift. */}
        <div className={cn('absolute inset-0 rounded-2xl border border-dashed border-border-primary bg-surface-secondary transition-opacity duration-200', open ? 'opacity-100' : 'opacity-0')} />
        <div
          {...hit}
          role="button"
          tabIndex={-1}
          aria-label={sent ? `Sent to ${item.source.agent}: ${item.title}` : item.title}
          aria-expanded={open}
          data-shelf-face=""
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            // SAFETY: a click's target is always an element.
            if ((event.target as Element).closest('[data-shelf-undo]')) return;
            if (!sent && slot.state === 'waiting') onOpen();
          }}
          onKeyDown={(event) => {
            if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget && !sent && slot.state === 'waiting') {
              event.preventDefault();
              onOpen();
            }
          }}
          className={cn(FACE, 'cursor-pointer overflow-hidden transition-[opacity,transform] duration-200 hover:-translate-y-[3px]', open && 'opacity-0 hover:translate-y-0', sent && 'hover:translate-y-0')}
        >
          <div className={cn('grid h-full grid-rows-[auto_auto_1fr] gap-[3px] px-3 pb-[9px] pt-2.5 transition-opacity duration-200', (sent || tucked) && 'opacity-0')}>
            <ThumbFace item={item} />
          </div>
          {/* The strip: one line each while the shelf is shrunk. */}
          <div className={cn('pointer-events-none absolute inset-x-0 top-0 grid h-14 gap-[3px] px-3 pt-2.5 transition-opacity duration-150', tucked && !sent ? 'opacity-100' : 'opacity-0')} aria-hidden="true">
            <ThumbFace item={item} compact />
          </div>
          {sent && (
            <div className="absolute inset-0 px-3 pt-3" role="status">
              <div className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-text-primary">
                <SentCheck />
                <span className="truncate">{item.answeredOn ? `Answered on ${item.answeredOn}` : `Sent to ${item.source.agent}`}</span>
              </div>
              <div className="truncate pl-7 text-[12px] text-text-tertiary">Back at work</div>
              <span className="absolute bottom-4 left-10 right-[78px] truncate text-[12px] text-text-secondary">{item.answerSummary}</span>
              <button
                type="button"
                tabIndex={-1}
                data-shelf-undo=""
                onClick={onUndo}
                className="absolute bottom-3 right-2.5 h-[26px] rounded-lg bg-surface-tertiary px-2.5 text-[12.5px] font-semibold text-text-primary hover:ring-1 hover:ring-inset hover:ring-border-primary"
              >
                Undo
              </button>
              <UndoBar ms={left} className="bottom-1.5 left-3 right-3" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SentCheck() {
  return (
    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-status-success text-text-on-status-success" aria-hidden="true">
      <Check className="h-3 w-3" strokeWidth={3} />
    </span>
  );
}

/** Undo's 3 s, emptying linearly; it still counts down with reduced motion. */
function UndoBar({ ms, className }: { ms: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const total = UNDO_MS;
    const animation = animate(ref.current, [{ transform: `scaleX(${ms / total})` }, { transform: 'scaleX(0)' }], { duration: ms, easing: 'linear', fill: 'forwards' });
    return () => animation?.cancel();
  }, [ms]);
  return <span ref={ref} aria-hidden="true" className={cn('absolute h-[3px] origin-left rounded-sm bg-status-success opacity-85', className)} />;
}

function Counter({ waiting, sent, shortcut, tucked, onClick }: { waiting: number; sent: number; shortcut: string; tucked: boolean; onClick: () => void }) {
  const label = waiting ? `${waiting} waiting` : sent ? `${sent} sent` : 'Done';
  return (
    <div className="relative shrink-0" style={{ width: COUNTER_WIDTH, height: SHELF_HEIGHT }} data-shelf-slot="counter">
      <div className="relative h-full" style={tuckStyle(tucked, 0)}>
        <button
          {...hit}
          type="button"
          tabIndex={-1}
          aria-label={waiting ? `${label}: open the next approval` : label}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClick}
          className={cn(FACE, 'grid content-start justify-items-start gap-[7px] px-3.5 pt-4 text-left')}
        >
          <span className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-text-primary text-[11px] font-extrabold text-bg-primary" aria-hidden="true">P</span>
            <span className="whitespace-nowrap text-[14.5px] font-semibold tabular-nums tracking-[-0.01em] text-text-primary">{label}</span>
          </span>
          <span className={cn('flex items-center transition-opacity duration-150', tucked && 'opacity-0')}>
            <span className="inline-flex h-5 items-center rounded-md border border-border-primary px-1.5 font-mono text-[11.5px] text-text-tertiary">{shortcut}</span>
          </span>
        </button>
      </div>
    </div>
  );
}

/** Where a card's thumbnail sits, relative to the card: what the card grows out of and goes back into. */
function fromThumb(card: HTMLElement, thumb: Element | null) {
  const face = thumb?.querySelector('[data-shelf-face]');
  if (!face) return null;
  const t = face.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  if (c.width === 0 || c.height === 0) return null;
  return { dx: t.left - c.left, dy: t.top - c.top, sx: t.width / c.width, sy: t.height / c.height, width: t.width, height: t.height };
}

interface OpenCardProps {
  item: NotifyItem;
  phase: 'open' | 'closing' | 'sending';
  width: number;
  maxHeight: number;
  queue: { index: number; total: number };
  onCommand: (command: NotifyCommand) => void | Promise<boolean>;
  onLater: () => void;
  onUndo: () => void;
  onClosed: () => void;
  onSentLeft: () => void;
  onFieldFocusRequest: () => Promise<void>;
}

/**
 * The open card. It grows out of its thumbnail and shrinks back into it; on Send it folds down to a
 * Sent pill, holds, and goes back into its slot. Its background and its content move separately,
 * so text never stretches. Transforms and opacity only.
 */
function OpenCard({ item, phase, width, maxHeight, queue, onCommand, onLater, onUndo, onClosed, onSentLeft, onFieldFocusRequest }: OpenCardProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const slicesRef = useRef<HTMLDivElement>(null);
  const [sentAt] = useState(() => Date.now());

  // Open: grow out of the thumbnail. The card takes the focus inside the shelf's window, so its keys
  // reach it (the window itself has the keyboard only when the person gave it).
  useLayoutEffect(() => {
    const card = rootRef.current;
    if (!card) return;
    card.querySelector<HTMLElement>(CARD_FOCUS_TARGET)?.focus({ preventScroll: true });
    const thumb = document.querySelector(`[data-shelf-slot="${CSS.escape(item.id)}"]`);
    if (prefersReducedMotion()) {
      animate(card, [{ opacity: 0 }, { opacity: 1 }], { duration: CROSSFADE_MS, easing: 'linear' });
      return;
    }
    const from = fromThumb(card, thumb);
    if (!from) return;
    const timing = { duration: OPEN.duration, easing: OPEN.easing };
    if (ghostRef.current) Object.assign(ghostRef.current.style, { width: `${from.width}px`, height: `${from.height}px` });
    animate(bgRef.current, [{ transform: `translate(${from.dx}px,${from.dy}px) scale(${from.sx},${from.sy})` }, { transform: 'none' }], timing);
    animate(bodyRef.current, [{ transform: `translate(${from.dx}px,${from.dy}px) scale(${from.sx})` }, { transform: 'none' }], timing);
    animate(bodyRef.current, [{ opacity: 0 }, { opacity: 1 }], { duration: 120, delay: 40, easing: 'linear', fill: 'backwards' });
    animate(ghostRef.current, [{ transform: `translate(${from.dx}px,${from.dy}px)` }, { transform: 'none' }], { ...timing, fill: 'forwards' });
    animate(ghostRef.current, [{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: 'linear', fill: 'forwards' });
    // oxlint-disable-next-line react/exhaustive-deps -- opens once per mount; a new card is a new mount
  }, []);

  // Later: shrink back into the thumbnail.
  useLayoutEffect(() => {
    if (phase !== 'closing') return;
    const card = rootRef.current;
    if (!card) return;
    if (prefersReducedMotion()) {
      afterAnimation(animate(card, [{ opacity: 1 }, { opacity: 0 }], { duration: CROSSFADE_MS, easing: 'linear', fill: 'forwards' }), onClosed);
      return;
    }
    const from = fromThumb(card, document.querySelector(`[data-shelf-slot="${CSS.escape(item.id)}"]`));
    if (!from) { onClosed(); return; }
    const timing = { duration: OPEN.duration, easing: OPEN.easing, fill: 'forwards' as const };
    const done = animate(bgRef.current, [{ transform: 'none' }, { transform: `translate(${from.dx}px,${from.dy}px) scale(${from.sx},${from.sy})` }], timing);
    animate(bodyRef.current, [{ transform: 'none' }, { transform: `translate(${from.dx}px,${from.dy}px) scale(${from.sx})` }], timing);
    animate(bodyRef.current, [{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: 'linear', fill: 'forwards' });
    animate(ghostRef.current, [{ transform: 'none' }, { transform: `translate(${from.dx}px,${from.dy}px)` }], timing);
    animate(ghostRef.current, [{ opacity: 0 }, { opacity: 1 }], { duration: 100, delay: 80, easing: 'linear', fill: 'both' });
    // Hand over to the thumbnail on the next frame, so nothing blinks.
    afterAnimation(done, () => requestAnimationFrame(onClosed));
    // oxlint-disable-next-line react/exhaustive-deps -- runs once as the phase turns to closing
  }, [phase]);

  // Send, as in the clip: the content gives way to a Sent line, the card folds down onto it, holds,
  // then goes back into its slot on the shelf. Undo stays for 3 s throughout.
  useLayoutEffect(() => {
    if (phase !== 'sending') return;
    const card = rootRef.current;
    const slices = slicesRef.current;
    if (!card || !slices) return;
    const reduced = prefersReducedMotion();
    const height = card.offsetHeight;
    const radius = 24;
    const fold = height - SENT_PILL;
    if (bgRef.current) bgRef.current.style.opacity = '0';
    slices.style.display = 'block';
    const [top, middle] = [slices.children[0], slices.children[2]];
    const timing = { duration: reduced ? CROSSFADE_MS : COLLAPSE.duration, easing: reduced ? 'linear' : COLLAPSE.easing, delay: 40, fill: 'both' as const };
    if (!reduced) {
      animate(top, [{ transform: 'none' }, { transform: `translateY(${fold}px)` }], timing);
      animate(middle, [{ transform: 'none' }, { transform: `scaleY(${(SENT_PILL - 2 * radius + 2) / Math.max(1, height - 2 * radius + 2)})` }], timing);
    } else {
      animate(slices, [{ opacity: 1 }, { opacity: 0 }], { duration: CROSSFADE_MS, easing: 'linear', fill: 'forwards' });
    }
    animate(bodyRef.current, [{ opacity: 1 }, { opacity: 0 }], { duration: 70, easing: 'linear', fill: 'forwards' });
    animate(pillRef.current, [{ opacity: 0 }, { opacity: 1 }], { duration: 90, delay: 30, easing: 'linear', fill: 'both' });
    const hold = window.setTimeout(() => {
      // Goes back into its slot, which now reads Sent with the rest of the Undo bar.
      const thumb = document.querySelector(`[data-shelf-slot="${CSS.escape(item.id)}"] [data-shelf-face]`);
      const pill = pillRef.current;
      if (!thumb || !pill || reduced) {
        afterAnimation(animate(card, [{ opacity: 1 }, { opacity: 0 }], { duration: CROSSFADE_MS, fill: 'forwards' }), onSentLeft);
        return;
      }
      const t = thumb.getBoundingClientRect();
      const p = pill.getBoundingClientRect();
      card.style.transformOrigin = `50% ${height - SENT_PILL / 2}px`;
      const scale = t.width / p.width;
      animate(card, [{ transform: 'none' }, { transform: `translate(${t.left + t.width / 2 - (p.left + p.width / 2)}px,${t.top + t.height / 2 - (p.top + p.height / 2)}px) scale(${scale})` }], { duration: OPEN.duration, easing: OPEN.easing, fill: 'forwards' });
      afterAnimation(animate(card, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, delay: 50, easing: 'linear', fill: 'forwards' }), onSentLeft);
    }, SENT_HOLD_MS);
    return () => window.clearTimeout(hold);
    // oxlint-disable-next-line react/exhaustive-deps -- runs once as the phase turns to sending
  }, [phase]);

  const sentEdge = 'absolute inset-x-0 bg-surface-primary';
  return (
    <div
      ref={rootRef}
      {...(phase === 'open' ? hit : {})}
      role="dialog"
      aria-labelledby={`shelf-title-${item.id}`}
      inert={phase !== 'open' || undefined}
      data-testid="shelf-card"
      className={cn('absolute left-1/2', phase !== 'open' && 'pointer-events-none')}
      style={{ width, marginLeft: -width / 2, bottom: SHELF_BOTTOM + SHELF_HEIGHT + CARD_GAP }}
    >
      <div ref={bgRef} className="absolute inset-0 origin-top-left rounded-[24px] bg-surface-primary shadow-modal ring-1 ring-border-secondary" />
      {/* The fold: slices that fold without bending the corners. */}
      <div ref={slicesRef} className="absolute inset-0 hidden" aria-hidden="true">
        <div className={cn(sentEdge, 'top-0 h-6 origin-top-left rounded-t-[24px] ring-1 ring-border-secondary')} />
        <div className={cn(sentEdge, 'bottom-0 h-6 rounded-b-[24px] ring-1 ring-border-secondary')} />
        <div className={cn(sentEdge, 'bottom-[23px] top-[23px] origin-bottom border-x border-border-secondary')} />
      </div>
      <div ref={ghostRef} className="pointer-events-none absolute left-0 top-0 grid origin-top-left grid-rows-[auto_auto_1fr] gap-1 overflow-hidden px-3 py-[11px] opacity-0" aria-hidden="true">
        <ThumbFace item={item} />
      </div>
      <div ref={bodyRef} className="relative origin-top-left overflow-y-auto" style={{ maxHeight }}>
        <NotifyCard
          item={item}
          view="question"
          form="shelf"
          onCommand={onCommand}
          queue={{ ...queue, next: undefined }}
          onLater={onLater}
          onFieldFocusRequest={onFieldFocusRequest}
          menuPlacement="above"
          onOpenUrl={(url) => void onCommand({ type: 'open-url', id: item.id, url })}
        />
      </div>
      {phase === 'sending' && (
        <div ref={pillRef} className="pointer-events-auto absolute inset-x-0 bottom-0 flex h-14 items-center gap-[9px] pl-5 pr-3 text-[14px] text-text-tertiary opacity-0" role="status" {...hit}>
          <SentCheck />
          <span className="min-w-0 truncate">
            <b className="font-semibold text-text-primary">{item.answeredOn ? `Answered on ${item.answeredOn}` : `Sent to ${item.source.agent}`}</b>
            {' · back at work'}{item.answerSummary ? ` · ${item.answerSummary}` : ''}
          </span>
          <button type="button" tabIndex={-1} onClick={onUndo} className="ml-auto h-8 shrink-0 rounded-[10px] bg-surface-tertiary px-3 text-[13px] font-semibold text-text-primary hover:ring-1 hover:ring-inset hover:ring-border-primary">
            Undo
          </button>
          <UndoBar ms={Math.max(0, UNDO_MS - (Date.now() - sentAt))} className="bottom-1.5 left-5 right-5" />
        </div>
      )}
    </div>
  );
}

/**
 * The approvals shelf (D-49): every waiting approval as a small card along the bottom of the main
 * screen, over any app. A card grows out of its thumbnail; Send folds it into a Sent pill with Undo;
 * the shelf ends on All clear, and after 5 s with nothing happening shrinks to a strip (D-48).
 * It never takes the keyboard on its own: a click on a card, a text field or the shortcut gives it
 * the keys, which it keeps as the next card opens until Esc, a click elsewhere or the last answer.
 */
export function NotifyShelf({ snapshot }: { snapshot: NotifySnapshot }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState<Slot[]>(() => nextSlots([], snapshot, Date.now()));
  const [openId, setOpenId] = useState<string | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [tucked, setTucked] = useState(false);
  const [allClear, setAllClear] = useState(false);
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const hasKeys = useHasKeys();
  const hovering = useRef(false);
  const lastSent = useRef<string[]>([]);
  /** The draft each answer was sent from, so Undo opens the card again with that pick. */
  const sentDrafts = useRef(new Map<string, ReturnType<typeof approvalDraft>>());
  const nextTimer = useRef<number | undefined>(undefined);
  /** Esc ended the run of answers: the next card waits for the person. */
  const stopped = useRef(false);
  const idleTimer = useRef<number | undefined>(undefined);
  const dwellTimer = useRef<number | undefined>(undefined);
  usePointerPassThrough(rootRef);

  useEffect(() => {
    const resize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  // Snapshots move the slots; a leaving slot fades, then goes once no card is in the way.
  useEffect(() => {
    setSlots((previous) => {
      const next = nextSlots(previous, snapshot, Date.now());
      return sameSlots(previous, next) ? previous : next;
    });
  }, [snapshot]);

  const waiting = slots.filter((slot) => slot.state === 'waiting');
  const busy = openId !== null || sending !== null || closing !== null;
  // Gaps close once no card is over the shelf.
  useEffect(() => {
    if (busy || !slots.some((slot) => slot.state === 'leaving')) return;
    const timer = window.setTimeout(() => setSlots((current) => current.filter((slot) => slot.state !== 'leaving')), 200);
    return () => window.clearTimeout(timer);
  }, [busy, slots]);

  // The open card's approval was answered or withdrawn elsewhere: it closes.
  useEffect(() => {
    if (openId && !waiting.some((slot) => slot.id === openId)) {
      setOpenId(null);
    }
  }, [openId, waiting]);

  // All clear: the last slot left; the window hides after it (main waits for it).
  useEffect(() => {
    if (slots.length > 0 || busy) { setAllClear(false); return; }
    setAllClear(true);
  }, [slots.length, busy]);

  // Idle (D-48): nothing open, no Undo running, no arrival and the pointer away for 5 s.
  const poke = useCallback(() => {
    setTucked(false);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(function tuck() {
      const quiet = !hovering.current && document.querySelector('[data-testid="shelf-card"]') === null
        && document.querySelector('[data-state="sent"]') === null && document.querySelector('[data-state="waiting"]') !== null;
      if (quiet) setTucked(true);
      else idleTimer.current = window.setTimeout(tuck, 1_000);
    }, IDLE_MS);
  }, []);
  const arrivals = waiting.map((slot) => slot.id).join(' ');
  useEffect(() => { poke(); }, [arrivals, openId, sending, poke]);
  useEffect(() => () => { window.clearTimeout(idleTimer.current); window.clearTimeout(dwellTimer.current); window.clearTimeout(nextTimer.current); }, []);

  const takeKeys = useCallback(() => window.electronAPI?.notify.focusWindow() ?? Promise.resolve(), []);
  const giveKeysBack = useCallback(() => { void window.electronAPI?.notify.releaseWindow(); }, []);

  const open = useCallback((id: string) => {
    window.clearTimeout(nextTimer.current);
    stopped.current = false;
    setTucked(false);
    setOpenId((current) => {
      if (current && current !== id) setClosing(current);
      return id;
    });
  }, []);
  const later = useCallback(() => {
    setOpenId((current) => {
      if (current) setClosing(current);
      return null;
    });
  }, []);
  const openNext = useCallback((after?: string) => {
    const ids = waiting.map((slot) => slot.id);
    const at = after ? ids.indexOf(after) : -1;
    const next = [...ids.slice(at + 1), ...ids.slice(0, Math.max(0, at))].find((id) => id !== after);
    if (next) open(next);
    return next;
  }, [waiting, open]);

  const undo = useCallback((id: string) => {
    lastSent.current = lastSent.current.filter((sent) => sent !== id);
    window.clearTimeout(nextTimer.current);
    const draft = sentDrafts.current.get(id);
    void Promise.resolve(sendNotify({ type: 'undo', id })).then((accepted) => {
      if (accepted === false) return;
      if (draft) setApprovalDraft(id, draft);
      setSending((current) => (current === id ? null : current));
      open(id);
    });
  }, [open]);

  // The shortcut or the tray: the shelf has the keyboard, and opens that card or the next.
  useEffect(() => {
    const api = window.electronAPI?.notify;
    if (!api) return;
    const take = () => {
      void api.takeShelfOpen().then((request) => {
        if (!request) return;
        const id = request.id && waiting.some((slot) => slot.id === request.id) ? request.id : waiting[0]?.id;
        if (id) open(id);
      });
    };
    take();
    return api.onShelfOpen(take);
  }, [waiting, open]);

  const command = useCallback((id: string) => (next: NotifyCommand) => {
    if (next.type !== 'answer') return sendNotify(next);
    const draft = approvalDraft(id);
    return Promise.resolve(sendNotify(next)).then((accepted) => {
      if (accepted === false) return false;
      sentDrafts.current.set(id, draft);
      lastSent.current.push(id);
      setOpenId((current) => (current === id ? null : current));
      setSending(id);
      return true;
    });
  }, []);

  const sentLeft = useCallback((id: string) => {
    setSending((current) => (current === id ? null : current));
    // About 0.5 s after the pill leaves, the next waiting card grows; the last answer gives the keyboard back.
    const rest = waiting.filter((slot) => slot.id !== id);
    if (rest.length === 0) {
      giveKeysBack();
      return;
    }
    if (stopped.current) return;
    nextTimer.current = window.setTimeout(() => openNext(id), NEXT_CARD_MS);
  }, [waiting, openNext, giveKeysBack]);

  // Keys, while the shelf has them (the open card's own keys are in the card).
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      poke();
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape') {
        const peek = document.querySelector<HTMLElement>('[data-shelf-peek]');
        if (peek) { peek.click(); return; }
        if (document.querySelector('[role="menu"]')) return;
        // Esc while a Sent pill holds: no next card grows after it.
        stopped.current = true;
        window.clearTimeout(nextTimer.current);
        later();
        giveKeysBack();
        return;
      }
      if (isTypingTarget(event.target)) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        const id = lastSent.current.at(-1);
        if (id) { event.preventDefault(); undo(id); }
        return;
      }
      if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && openId) {
        const ids = waiting.map((slot) => slot.id);
        const at = ids.indexOf(openId);
        const next = ids[(at + (event.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
        if (next && next !== openId) { event.preventDefault(); open(next); }
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [openId, waiting, poke, later, giveKeysBack, undo, open]);

  // Rest the pointer on the strip and it expands; passing over it doesn't.
  const pointerOver = (event: React.PointerEvent) => {
    // SAFETY: a pointer event's target is always an element.
    if (!(event.target as Element).closest(`[${HIT}]`)) return;
    hovering.current = true;
    if (!tucked) { poke(); return; }
    window.clearTimeout(dwellTimer.current);
    dwellTimer.current = window.setTimeout(poke, EXPAND_DWELL_MS);
  };
  const pointerOut = (event: React.PointerEvent) => {
    // SAFETY: relatedTarget is the element the pointer moved to, or null when it left the window.
    if ((event.relatedTarget as Element | null)?.closest(`[${HIT}]`)) return;
    hovering.current = false;
    window.clearTimeout(dwellTimer.current);
  };

  // Slots move with transforms only: from where they were to where they are.
  const lefts = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduced = prefersReducedMotion();
    const now = new Map<string, number>();
    root.querySelectorAll<HTMLElement>('[data-shelf-slot]').forEach((element, index) => {
      const id = element.dataset.shelfSlot ?? '';
      const left = element.getBoundingClientRect().left;
      now.set(id, left);
      const before = lefts.current.get(id);
      if (reduced) return;
      if (before === undefined) {
        // Arrive: slide into the shelf.
        if (lefts.current.size > 0) animate(element, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: OPEN.duration, easing: OPEN.easing, delay: index * SLOT_STAGGER_MS, fill: 'backwards' });
        return;
      }
      if (Math.abs(before - left) > 0.5) animate(element, [{ transform: `translateX(${before - left}px)` }, { transform: 'none' }], { duration: OPEN.duration, easing: OPEN.easing, delay: index * SLOT_STAGGER_MS });
    });
    lefts.current = now;
  }, [slots]);

  const items = new Map(snapshot.items.map((item) => [item.id, item]));
  const shown = slots.filter((slot) => items.has(slot.id));
  // Thumbnails share what is left of the window's width after the counter; what doesn't fit waits, counted.
  const room = size.width - 2 * SIDE_ROOM - COUNTER_WIDTH - SLOT_GAP;
  const fits = Math.max(1, Math.floor((room + SLOT_GAP) / (THUMB_MIN + SLOT_GAP)));
  const visible = shown.slice(0, fits);
  const thumbWidth = Math.min(THUMB_MAX, Math.floor((room - SLOT_GAP * (visible.length - 1)) / Math.max(1, visible.length)));
  const openItem = openId ? items.get(openId) : undefined;
  const closingItem = closing ? items.get(closing) : undefined;
  const sendingItem = sending ? items.get(sending) : undefined;
  const cardWidth = (item: NotifyItem) => Math.min(item.choices?.some((choice) => choice.image) ? 680 : 600, size.width - 2 * SIDE_ROOM - 20);
  const cardMax = size.height - SHELF_BOTTOM - SHELF_HEIGHT - CARD_GAP - 24;
  const shortcut = shortcutLabel(snapshot.settings.shortcut, isMac());
  const position = (id: string) => ({ index: Math.max(1, waiting.findIndex((slot) => slot.id === id) + 1), total: Math.max(1, waiting.length) });
  useHitAreas(rootRef, `${slots.map((slot) => `${slot.id}:${slot.state}`).join()}|${openId}|${closing}|${sending}|${tucked}|${allClear}|${size.width}x${size.height}`);

  const renderCard = (item: NotifyItem, phase: OpenCardProps['phase']) => (
    <OpenCard
      key={`${item.id}:${phase === 'sending' ? 'sent' : 'card'}`}
      item={item}
      phase={phase}
      width={cardWidth(item)}
      maxHeight={cardMax}
      queue={position(item.id)}
      onCommand={command(item.id)}
      onLater={() => { later(); }}
      onUndo={() => undo(item.id)}
      onClosed={() => setClosing((current) => (current === item.id ? null : current))}
      onSentLeft={() => sentLeft(item.id)}
      onFieldFocusRequest={takeKeys}
    />
  );

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label="Approvals"
      data-testid="notify-shelf"
      data-keys={hasKeys || undefined}
      data-tucked={tucked || undefined}
      className="fixed inset-0 overflow-hidden text-text-primary"
      onPointerOver={pointerOver}
      onPointerOut={pointerOut}
    >
      {visible.length > 0 && (
        <div className="absolute inset-x-0 flex items-end justify-center" style={{ bottom: SHELF_BOTTOM, height: SHELF_HEIGHT, gap: SLOT_GAP }}>
          <Counter
            waiting={waiting.length}
            sent={slots.filter((slot) => slot.state === 'sent').length}
            shortcut={shortcut}
            tucked={tucked}
            onClick={() => {
              void takeKeys();
              if (openId) later();
              else openNext();
            }}
          />
          {visible.map((slot, index) => {
            const item = items.get(slot.id);
            if (!item) return null;
            return (
              <div key={slot.id} className={cn('transition-opacity duration-200', slot.state === 'leaving' && 'pointer-events-none opacity-0')}>
                <Thumb
                  slot={slot}
                  item={item}
                  index={index + 1}
                  width={thumbWidth}
                  open={slot.id === openId || slot.id === closing}
                  tucked={tucked}
                  onOpen={() => {
                    void takeKeys();
                    if (openId === slot.id) later();
                    else open(slot.id);
                  }}
                  onUndo={() => undo(slot.id)}
                />
              </div>
            );
          })}
        </div>
      )}
      {closingItem && renderCard(closingItem, 'closing')}
      {sendingItem && renderCard(sendingItem, 'sending')}
      {openItem && renderCard(openItem, 'open')}
      {allClear && <AllClear />}
    </div>
  );
}

function AllClear() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const reduced = prefersReducedMotion();
    animate(ref.current, reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(8px) scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: reduced ? CROSSFADE_MS : OPEN.duration, easing: reduced ? 'linear' : OPEN.easing, fill: 'both' });
    const timer = window.setTimeout(() => {
      animate(ref.current, reduced ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(10px)' }], { duration: reduced ? CROSSFADE_MS : OPEN.duration * 1.2, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
    }, ALL_CLEAR_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div
      ref={ref}
      role="status"
      data-testid="shelf-all-clear"
      className="absolute left-1/2 -ml-[70px] flex h-10 w-[140px] items-center justify-center gap-[9px] rounded-[20px] bg-surface-primary text-[14.5px] font-semibold shadow-card ring-1 ring-border-secondary"
      style={{ bottom: SHELF_BOTTOM }}
    >
      <SentCheck />
      All clear
    </div>
  );
}
