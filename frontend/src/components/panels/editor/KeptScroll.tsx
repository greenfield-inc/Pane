import { useLayoutEffect, useRef, type ReactNode } from 'react';

interface KeptScrollProps {
  /** Where the tab was left. */
  at?: number;
  onScrolled?: (scrollTop: number) => void;
  className?: string;
  children: ReactNode;
}

/**
 * A preview's scroller, which stays where it was read to: after a look at another tab, and while a newer
 * version draws in place of the one on screen. Text still drawing is too short to stand at that place, or
 * grows above it, and the browser moves the scroll each time; until the person scrolls, the place is put back.
 * The place is a distance from the top, not a line: text added above it moves the lines that show there.
 */
export function KeptScroll({ at = 0, onScrolled, className, children }: KeptScrollProps) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const place = useRef(at);
  const holding = useRef(at > 0);
  /** The scroll and the text's height when last looked at: a scroll with another height is the browser's. */
  const seen = useRef({ top: 0, height: 0 });

  const resized = () => {
    const scroller = box.current;
    if (!scroller) return;
    if (scroller.scrollHeight - scroller.clientHeight < place.current) holding.current = true;
    if (holding.current) scroller.scrollTop = place.current;
    seen.current = { top: scroller.scrollTop, height: scroller.scrollHeight };
  };
  const scrolled = () => {
    const scroller = box.current;
    if (!scroller || scroller.scrollTop === seen.current.top) return;
    const { scrollTop } = scroller;
    if (scroller.scrollHeight !== seen.current.height) {
      resized();
      if (holding.current) return;
    }
    holding.current = false;
    place.current = scrollTop;
    seen.current.top = scrollTop;
    onScrolled?.(scrollTop);
  };
  useLayoutEffect(() => {
    resized();
    if (!content.current) return;
    const observer = new ResizeObserver(resized);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, []);

  return <div ref={box} onScroll={scrolled} className={className}><div ref={content}>{children}</div></div>;
}
