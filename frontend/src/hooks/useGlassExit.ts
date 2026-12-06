import { useLayoutEffect, useState, type RefObject } from 'react';

export interface GlassExit {
  /** Render the surface. */
  shown: boolean;
  /** Closed, and fading out: mark it `data-state="closed"` and keep it out of reach. */
  closing: boolean;
  /** Close without the fade, as part of the same update as `open` turning false: Tab moving focus on. */
  skipFade: () => void;
}

/**
 * Keeps a closing glass surface mounted while it fades out (index.css,
 * "Floating glass motion"). The surface renders while `shown`, with
 * `data-state="closed"` while `closing`; it unmounts when its fade ends, or at
 * once when nothing animates (a background window, tests without the sheet).
 */
export function useGlassExit(open: boolean, surfaceRef: RefObject<HTMLElement | null>): GlassExit {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const closing = mounted && !open;

  useLayoutEffect(() => {
    if (!closing) return;
    const surface = surfaceRef.current;
    const name = surface ? getComputedStyle(surface).animationName : 'none';
    if (!surface || !name || name === 'none') {
      setMounted(false);
      return;
    }
    const finish = (event: AnimationEvent) => {
      if (event.target === surface) setMounted(false);
    };
    surface.addEventListener('animationend', finish);
    surface.addEventListener('animationcancel', finish);
    return () => {
      surface.removeEventListener('animationend', finish);
      surface.removeEventListener('animationcancel', finish);
    };
  }, [closing, surfaceRef]);

  return { shown: open || mounted, closing, skipFade: () => setMounted(false) };
}
