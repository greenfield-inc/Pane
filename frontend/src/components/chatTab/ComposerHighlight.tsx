import { useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import type { ComposerMark } from '../../../../shared/composerMentions';
import { bulletMarkers, type BulletMarker } from './composerBullets';

/** Bullet looks by nesting level (filled, hollow, square), cycling past the third. */
const LOOKS = 3;

/**
 * Text, with each bullet marker in it wrapped so CSS can draw a round bullet over it. The marker
 * character stays (transparent) so the text keeps the box's exact shape. Pieces are asked for in
 * text order, so the markers are walked once however many pieces there are.
 */
function bulletPieces(text: string, markers: readonly BulletMarker[]) {
  let next = 0;
  return (start: number, end: number): ReactNode[] => {
    const parts: ReactNode[] = [];
    let at = start;
    while (next < markers.length && markers[next].index < start) next += 1;
    for (; next < markers.length && markers[next].index < end; next += 1) {
      const { index, level } = markers[next];
      parts.push(text.slice(at, index), <span key={`b${index}`} className="chat-bullet" data-level={level % LOOKS}>{text[index]}</span>);
      at = index + 1;
    }
    parts.push(text.slice(at, end));
    return parts;
  };
}

/** Plain text with round bullets drawn over its list markers, as the chat input shows it (T-198). */
export function BulletText({ text }: { text: string }) {
  const markers = useMemo(() => bulletMarkers(text), [text]);
  return <>{bulletPieces(text, markers)(0, text.length)}</>;
}

/**
 * Paints the marks of a text box behind it, as the same text in the same shape. The box itself
 * stays a plain text area. Its parent is positioned, and the box's background is transparent.
 *
 * With `bullets`, a draft with a list also draws its text here, a round bullet over each "- "
 * marker (T-198). CSS then makes the box's own text transparent (the parent :has a .chat-bullet),
 * and the box keeps the caret, selection, spell check and the plain markdown value. While an
 * input method composes, the parent carries data-composing and the box draws its own text again,
 * so the composition's underline and clauses show.
 */
export function ComposerHighlight({ input, text, marks, className, bullets = false }: { input: RefObject<HTMLTextAreaElement | null>; text: string; marks: readonly ComposerMark[]; className: string; bullets?: boolean }) {
  const layer = useRef<HTMLDivElement>(null);
  const markers = useMemo(() => bullets ? bulletMarkers(text) : [], [bullets, text]);
  const shown = marks.length > 0 || markers.length > 0;
  useLayoutEffect(() => {
    // The box usually follows this layer, so on mount its ref is not attached yet; its element is.
    const box = input.current ?? layer.current?.parentElement?.querySelector<HTMLTextAreaElement>(':scope > textarea');
    if (!box || !shown) return undefined;
    const follow = () => {
      const element = layer.current;
      if (!element) return;
      // The box's own scrollbar narrows its text, so the layer takes the inner size.
      element.style.width = `${box.clientWidth}px`;
      element.style.height = `${box.clientHeight}px`;
      element.scrollTop = box.scrollTop;
    };
    follow();
    const resized = new ResizeObserver(follow);
    resized.observe(box);
    box.addEventListener('scroll', follow);
    return () => { resized.disconnect(); box.removeEventListener('scroll', follow); };
  }, [input, shown, text]);
  // Composition flag: kept for the box's whole life here, since a composition outlives renders.
  useLayoutEffect(() => {
    const box = input.current ?? layer.current?.parentElement?.querySelector<HTMLTextAreaElement>(':scope > textarea');
    const parent = box?.parentElement;
    if (!box || !parent || !bullets) return undefined;
    const composing = () => { parent.dataset.composing = ''; };
    const composed = () => { delete parent.dataset.composing; };
    box.addEventListener('compositionstart', composing);
    box.addEventListener('compositionend', composed);
    return () => {
      box.removeEventListener('compositionstart', composing);
      box.removeEventListener('compositionend', composed);
      composed();
    };
  }, [input, bullets, shown]);
  if (!shown) return null;
  const pieces = bulletPieces(text, markers);
  let at = 0;
  const parts = marks.flatMap(({ start, end }) => {
    const plain = pieces(at, start);
    at = end;
    return [...plain, <mark key={start} className="chat-mark">{pieces(start, end)}</mark>];
  });
  // A last line that is empty takes its height from the zero-width space.
  const rest = [...pieces(at, text.length), '\u200b'];
  return <div ref={layer} className={`${className} chat-input-highlight`} aria-hidden>{parts}{rest}</div>;
}
