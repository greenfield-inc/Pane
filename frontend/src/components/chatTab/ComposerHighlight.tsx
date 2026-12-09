import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { ComposerMark } from '../../../../shared/composerMentions';
import { bulletMarkers, type BulletMarker } from './composerBullets';

/** Bullet looks by nesting level (filled, hollow, square), cycling past the third. */
const LOOKS = ['•', '◦', '▪'];

/**
 * Text from start to end, with each bullet marker in it wrapped so CSS can draw a round bullet
 * over it. The marker character stays (transparent) so the layer keeps the box's exact shape.
 */
function withBullets(text: string, start: number, end: number, markers: readonly BulletMarker[]): ReactNode[] {
  const parts: ReactNode[] = [];
  let at = start;
  for (const { index, level } of markers) {
    if (index < start || index >= end) continue;
    parts.push(text.slice(at, index), <span key={`b${index}`} className="chat-bullet" data-level={level % LOOKS.length} data-glyph={LOOKS[level % LOOKS.length]}>{text[index]}</span>);
    at = index + 1;
  }
  parts.push(text.slice(at, end));
  return parts;
}

/**
 * Paints the marks of a text box behind it, as the same text in the same shape. The box itself
 * stays a plain text area. Its parent is positioned, and the box's background is transparent.
 *
 * With `bullets`, a draft with a list also draws its text here, a round bullet in place of each
 * "- " marker (T-198); the parent then carries data-bullets, and CSS makes the box's own text
 * transparent while it keeps the caret, selection, spell check and the plain markdown value.
 */
export function ComposerHighlight({ input, text, marks, className, bullets = false }: { input: RefObject<HTMLTextAreaElement | null>; text: string; marks: readonly ComposerMark[]; className: string; bullets?: boolean }) {
  const layer = useRef<HTMLDivElement>(null);
  const markers = bullets ? bulletMarkers(text) : [];
  const listed = markers.length > 0;
  const shown = marks.length > 0 || listed;
  useLayoutEffect(() => {
    const box = input.current;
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
  // The parent's data-bullets switches the box's text off: only while this layer draws it.
  useLayoutEffect(() => {
    const parent = input.current?.parentElement;
    if (!parent || !listed) return undefined;
    parent.dataset.bullets = '';
    return () => { delete parent.dataset.bullets; };
  }, [input, listed]);
  if (!shown) return null;
  let at = 0;
  const parts = marks.flatMap(({ start, end }) => {
    const plain = withBullets(text, at, start, markers);
    at = end;
    return [...plain, <mark key={start} className="chat-mark">{withBullets(text, start, end, markers)}</mark>];
  });
  // A last line that is empty takes its height from the zero-width space.
  const rest = [...withBullets(text, at, text.length, markers), '\u200b'];
  return <div ref={layer} className={`${className} chat-input-highlight`} aria-hidden>{parts}{rest}</div>;
}
