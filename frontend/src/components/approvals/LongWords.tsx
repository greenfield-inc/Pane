import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { LONG_MESSAGE } from '../../../../shared/approvalConversation';
import { APPROVAL_SCROLLER } from './approvalDom';

/** Each line of text in `element` as drawn, from its top. */
function drawnLines(element: HTMLElement): Array<{ top: number; bottom: number }> {
  const from = element.getBoundingClientRect().top;
  const range = document.createRange();
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const lines: Array<{ top: number; bottom: number }> = [];
  while (texts.nextNode()) {
    range.selectNodeContents(texts.currentNode);
    for (const { top, bottom, height } of range.getClientRects()) {
      // Bold or code in a line has a box of its own, and so do a table's cells beside each other.
      const last = lines.at(-1);
      if (!last || top - from >= last.bottom - height / 2) lines.push({ top: top - from, bottom: bottom - from });
      else last.bottom = Math.max(last.bottom, bottom - from);
    }
  }
  return lines;
}

/**
 * A message in the talk. A long one shows its first lines and "Show all"; the words are all there
 * either way. `whole`: the agent's newest reply, which stays open, also once a newer one comes while
 * it is on screen, so nothing folds under the reader.
 */
export function LongWords({ whole = false, children }: { whole?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(whole);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** What the person was looking at when they pressed the button, and where on screen it was. */
  const held = useRef<{ element: HTMLElement; top: number } | null>(null);

  // Set on the elements, not through state: the talk measures itself in the same commit to stay at its end.
  useLayoutEffect(() => {
    const [words, toggle] = [box.current, button.current];
    const inner = words?.firstElementChild;
    if (!words || !toggle || !(inner instanceof HTMLElement)) return;
    const fold = () => {
      const lines = drawnLines(inner);
      const long = !whole && lines.length > LONG_MESSAGE.over;
      const folded = long && !open;
      words.style.maxHeight = folded ? `${(lines[LONG_MESSAGE.shown - 1].bottom + lines[LONG_MESSAGE.shown].top) / 2}px` : '';
      words.style.overflow = folded ? 'clip' : '';
      toggle.hidden = !long;
    };
    fold();
    if (held.current) {
      const { element, top } = held.current;
      held.current = null;
      const scroller = words.closest(APPROVAL_SCROLLER);
      if (scroller) scroller.scrollTop += element.getBoundingClientRect().top - top;
    }
    const observer = new ResizeObserver(fold);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [open, whole, children]);

  const turn = () => {
    // Opening leaves the words where they are; folding leaves the button under the pointer.
    const element = open ? button.current : box.current;
    if (element) held.current = { element, top: element.getBoundingClientRect().top };
    setOpen(!open);
  };
  return (
    <>
      <div ref={box} onFocus={(event) => {
        // The keyboard reached a link below the fold.
        if (!open && box.current && event.target.getBoundingClientRect().bottom > box.current.getBoundingClientRect().bottom) setOpen(true);
      }}>{children}</div>
      {/* A press that took the focus from the empty comment box would shrink that box and move this from under the pointer. */}
      <button ref={button} type="button" hidden aria-expanded={open} onMouseDown={(event) => event.preventDefault()} onClick={turn} className="text-interactive-on-tint hover:underline" data-testid="approval-long-words">{open ? 'Show less' : 'Show all'}</button>
    </>
  );
}
