import { useEffect, useRef, type RefObject } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { BROWSER_PAGE_ZOOM_KEY_CHANNEL } from '../../../../../shared/types/browser';
import { BROWSER_ZOOM_MAX, type ZoomStep } from '../../../../../shared/utils/zoomSteps';
import { cn } from '../../../utils/cn';

const BUTTON = 'flex-shrink-0 rounded p-1 transition-colors hover:bg-surface-hover aria-disabled:cursor-not-allowed aria-disabled:opacity-30 aria-disabled:hover:bg-transparent';

/**
 * Zoom out, the page's zoom (click for 100%) and zoom in, on a browser tab's toolbar.
 * `unavailable` says why the page can't zoom now; empty while there is no page to say it of.
 * The buttons use aria-disabled: a disabled button drops the focus the zoom keys follow.
 */
export function BrowserZoomControls({ zoom, onZoom, unavailable }: { zoom: number; onZoom: (step: ZoomStep) => void; unavailable?: string }) {
  const button = (step: ZoomStep, label: string, atEnd: boolean, content: React.ReactNode, className?: string) => (
    <button
      type="button"
      className={cn(BUTTON, className)}
      aria-disabled={atEnd || unavailable !== undefined}
      aria-label={label}
      title={unavailable || label}
      onClick={() => { if (!atEnd && unavailable === undefined) onZoom(step); }}
      data-testid={`browser-zoom-${step}`}
    >
      {content}
    </button>
  );
  const percent = `${Math.round(zoom * 100)}%`;
  return (
    <div className="flex flex-shrink-0 items-center" role="group" aria-label="Page zoom">
      {button('out', 'Zoom out', zoom <= 1, <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />)}
      {button('reset', `Zoom ${percent}. Reset to 100%`, false, percent, 'w-11 px-0 text-center text-xs tabular-nums text-text-secondary hover:text-text-primary')}
      {button('in', 'Zoom in', zoom >= BROWSER_ZOOM_MAX, <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />)}
    </div>
  );
}

/**
 * The zoom keys while focus is in this tab but not in its page (the toolbar, find, a streamed
 * page). Main takes the keys before this window sees them, so the tab tells main when it has focus,
 * and main sends the zoom back here instead of zooming the window.
 */
export function useBrowserZoomKeys(root: RefObject<HTMLElement | null>, panelId: string, onZoom: (step: ZoomStep) => void): void {
  const zoomRef = useRef(onZoom);
  useEffect(() => { zoomRef.current = onZoom; }, [onZoom]);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let focused = false;
    const report = (now: boolean) => {
      if (focused === now) return;
      focused = now;
      void window.electronAPI?.invoke('browser-panel:set-focused', panelId, now);
    };
    const onFocusIn = () => report(true);
    const onFocusOut = (event: FocusEvent) => report(event.relatedTarget instanceof Node && element.contains(event.relatedTarget));
    const onKey = (event: Event) => {
      // SAFETY: preload dispatches this event with main's payload.
      const detail = (event as CustomEvent<{ panelId: string; step: ZoomStep }>).detail;
      if (detail.panelId === panelId) zoomRef.current(detail.step);
    };
    element.addEventListener('focusin', onFocusIn);
    element.addEventListener('focusout', onFocusOut);
    window.addEventListener(BROWSER_PAGE_ZOOM_KEY_CHANNEL, onKey);
    if (element.contains(document.activeElement)) report(true);
    return () => {
      element.removeEventListener('focusin', onFocusIn);
      element.removeEventListener('focusout', onFocusOut);
      window.removeEventListener(BROWSER_PAGE_ZOOM_KEY_CHANNEL, onKey);
      report(false);
    };
  }, [root, panelId]);
}
