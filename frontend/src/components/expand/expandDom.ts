import { chordForEvent, effectiveCatalogChord, useHotkeyStore } from '../../stores/hotkeyStore';
import { collapseExpandedTab, useExpandedTabStore } from '../../stores/expandedTabStore';

/**
 * What an expanded tab does to Pane's own DOM (T-161): its scroll is kept, the layout it covers is
 * out of reach, and keys pressed in a same-origin frame inside it (the Summary) still reach Pane.
 */

/** A scrolled area, where it was before expanding and where the bigger size left it. */
export interface SavedScroll {
  element: Element;
  top: number;
  left: number;
  grownTop?: number;
  grownLeft?: number;
}

/** A frame's document when Pane may read it (same origin, like the Summary's srcdoc). */
function frameDocument(frame: HTMLIFrameElement): Document | null {
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
}

/** Every scrolled area in `root`, a same-origin frame's page included. */
export function saveScroll(root: Element): SavedScroll[] {
  const saved: SavedScroll[] = [];
  const note = (element: Element | null) => {
    if (element && (element.scrollTop > 0 || element.scrollLeft > 0)) saved.push({ element, top: element.scrollTop, left: element.scrollLeft });
  };
  for (const element of root.querySelectorAll('*')) note(element);
  for (const frame of root.querySelectorAll('iframe')) {
    const page = frameDocument(frame);
    if (!page) continue;
    note(page.scrollingElement);
    for (const element of page.querySelectorAll('*')) note(element);
  }
  return saved;
}

/** Once expanded and laid out: where each area ended up. */
export function noteGrown(saved: readonly SavedScroll[]): void {
  for (const entry of saved) {
    entry.grownTop = entry.element.scrollTop;
    entry.grownLeft = entry.element.scrollLeft;
  }
}

/**
 * After collapsing: an area the bigger size moved (clamped, or re-wrapped text) and nobody scrolled
 * since goes back to where it was; one the person scrolled while expanded stays put.
 */
export function restoreScroll(saved: readonly SavedScroll[]): void {
  for (const { element, top, left, grownTop, grownLeft } of saved) {
    if (!element.isConnected || grownTop === undefined || grownLeft === undefined) continue;
    const untouched = element.scrollTop === grownTop && element.scrollLeft === grownLeft;
    if (untouched && (grownTop !== top || grownLeft !== left)) element.scrollTo({ top, left, behavior: 'instant' });
  }
}

/** Marks what an expanded tab made inert, so only that is given back. */
const INERT_MARK = 'data-expand-inert';

/**
 * While `element` is expanded, everything it covers is inert: Tab can't reach the sidebar, chat
 * or splits underneath, and screen readers skip them. The title bar stays live, and so does what
 * sits outside the app (menus and dialogs open in portals). Returns the undo.
 */
export function inertBackground(element: Element): () => void {
  const marked: Element[] = [];
  const app = element.closest('[data-pane-part="app"]') ?? document.getElementById('root');
  for (let node: Element | null = element; node && node !== app && node.parentElement; node = node.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node || sibling.hasAttribute('inert') || sibling.querySelector('[data-testid="window-title-bar"]') || sibling.matches('[data-testid="window-title-bar"]')) continue;
      sibling.setAttribute('inert', '');
      sibling.setAttribute(INERT_MARK, '');
      marked.push(sibling);
    }
    if (node.parentElement === app) break;
  }
  return () => {
    for (const sibling of marked) {
      if (!sibling.hasAttribute(INERT_MARK)) continue;
      sibling.removeAttribute(INERT_MARK);
      sibling.removeAttribute('inert');
    }
  };
}

/**
 * A key pressed in a same-origin frame inside `root` (the Summary, a sandboxed srcdoc with no
 * scripts) never reaches Pane's window. Pane listens in the frame for the two keys an expanded tab
 * needs: Expand or Collapse Tab, and Esc while expanded. Returns the undo.
 */
export function relayFrameKeys(root: Element): () => void {
  const attached = new Map<Document, (event: KeyboardEvent) => void>();
  const attach = (frame: HTMLIFrameElement) => {
    const page = frameDocument(frame);
    if (!page || attached.has(page)) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        if (useExpandedTabStore.getState().expandedId === null) return;
        event.preventDefault();
        collapseExpandedTab();
        return;
      }
      const toggle = effectiveCatalogChord('toggle-expand-tab');
      if (!toggle || chordForEvent(event) !== toggle) return;
      event.preventDefault();
      useHotkeyStore.getState().hotkeys.get('toggle-expand-tab')?.action();
    };
    page.addEventListener('keydown', onKey);
    attached.set(page, onKey);
  };
  const scan = () => { for (const frame of root.querySelectorAll('iframe')) attach(frame); };
  // A frame's page arrives on load (load doesn't bubble: caught on the way down).
  const onLoad = (event: Event) => { if (event.target instanceof HTMLIFrameElement) attach(event.target); };
  scan();
  root.addEventListener('load', onLoad, true);
  const observer = new MutationObserver(scan);
  observer.observe(root, { childList: true, subtree: true });
  return () => {
    root.removeEventListener('load', onLoad, true);
    observer.disconnect();
    for (const [page, onKey] of attached) page.removeEventListener('keydown', onKey);
  };
}
