import { chordForEvent, effectiveCatalogChord, useHotkeyStore } from '../../stores/hotkeyStore';
import { collapseExpandedTab, useExpandedTabStore } from '../../stores/expandedTabStore';
import { expandStage, keptBeside } from './expandTargets';

/**
 * What an expanded tab does to Pane's own DOM (T-161): its scroll is kept, the layout it covers is
 * out of reach, and keys pressed in a same-origin frame inside it (the Explainer) still reach Pane.
 */

/** A scrolled area, where it was before expanding and where the bigger size left it. */
export interface SavedScroll {
  element: Element;
  top: number;
  left: number;
  grownTop?: number;
  grownLeft?: number;
}

/** A frame's document when Pane may read it (same origin, like the Explainer's srcdoc). */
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

/** The window's title bar: never covered, so the window still drags and its controls work. */
const TITLE_BAR = '[data-testid="window-title-bar"]';

/**
 * While `element` is expanded, the rest of the main content it covers is inert: Tab can't reach the
 * splits underneath, and screen readers skip them. Only its stage is touched (found from `from`, its
 * place in the layout: a browser page's slot): the left sidebar, the right sidebars kept beside it,
 * the title bar, and what sits outside the app (menus and dialogs open in portals) all stay live.
 * Returns the undo.
 *
 * React sets `inert` on some of these elements itself (a hidden browser page, a tab not shown), so
 * the attribute is shared (G-1). Pane gives back only what it set: an element inert already, or made
 * inert by React while expanded, is React's and stays; one React makes live while expanded is set
 * again (the layout is still covered) and becomes Pane's to give back.
 */
export function inertBackground(element: Element, from: Element = element): () => void {
  /** Each covered element, and whether Pane (not React) set its `inert`. */
  const owned = new Map<Element, boolean>();
  const stage = expandStage(from);
  if (!stage) return () => undefined;
  // Read each time: a sidebar shown while expanded stays live too.
  const kept = () => keptBeside(stage);
  const live = (node: Element) => node === element || node.matches(TITLE_BAR) || kept().includes(node);
  // What holds something live is entered, and everything else in it covered.
  const holdsLive = (node: Element) => node.contains(element) || node.querySelector(TITLE_BAR) !== null || kept().some((keep) => node.contains(keep));
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'childList') {
        // Mounted while expanded (an approval split opened from a live sidebar): covered too (K-2).
        for (const added of record.addedNodes) if (added instanceof Element) cover(added);
        continue;
      }
      const { target } = record;
      if (!(target instanceof Element) || !owned.has(target)) continue;
      if (target.hasAttribute('inert')) {
        // React made it inert: it is React's to clear.
        owned.set(target, false);
      } else {
        // React made it live, but it is still covered: Pane holds it until collapse.
        target.setAttribute('inert', '');
        owned.set(target, true);
      }
    }
    observer.takeRecords();
  });
  const own = (node: Element) => {
    if (owned.has(node)) return;
    const ours = !node.hasAttribute('inert');
    owned.set(node, ours);
    if (ours) node.setAttribute('inert', '');
    observer.observe(node, { attributes: true, attributeFilter: ['inert'] });
  };
  const cover = (node: Element) => {
    if (live(node)) return;
    if (!holdsLive(node)) {
      own(node);
      return;
    }
    // Entered: what mounts in it later is covered as it arrives.
    observer.observe(node, { childList: true });
    for (const child of node.children) cover(child);
  };
  observer.observe(stage, { childList: true });
  for (const child of stage.children) cover(child);
  // A browser tab's page is drawn from the app-level layer over its slot: one whose slot is covered
  // is covered too, a slot that mounts while expanded (a split opened with a browser tab) included.
  const coverSlotPages = () => {
    for (const slot of stage.querySelectorAll<HTMLElement>('[data-browser-slot]')) {
      if (kept().some((keep) => keep.contains(slot))) continue;
      const page = document.querySelector(`[data-browser-page="${CSS.escape(slot.dataset.browserSlot ?? '')}"]`);
      if (page && !owned.has(page)) cover(page);
    }
  };
  coverSlotPages();
  // Looked for once a frame at most: a terminal's output changes the stage's DOM all the time.
  let pendingSlots = 0;
  const slotWatcher = new MutationObserver(() => {
    if (pendingSlots === 0) pendingSlots = requestAnimationFrame(() => { pendingSlots = 0; coverSlotPages(); });
  });
  slotWatcher.observe(stage, { childList: true, subtree: true });
  // The page of a new slot may be added to the layer after the slot.
  const layer = document.querySelector('[data-browser-page]')?.parentElement;
  if (layer) slotWatcher.observe(layer, { childList: true });
  return () => {
    slotWatcher.disconnect();
    cancelAnimationFrame(pendingSlots);
    // A change React made in the same commit as the collapse is read before giving anything back.
    const pending = observer.takeRecords();
    for (const { type, target } of pending) {
      if (type === 'attributes' && target instanceof Element && owned.has(target) && target.hasAttribute('inert')) owned.set(target, false);
    }
    observer.disconnect();
    for (const [sibling, ours] of owned) if (ours) sibling.removeAttribute('inert');
  };
}

/** A text field or editable element in a frame's page (checked against that frame's own HTMLElement). */
function inField(target: EventTarget | null, page: Document): boolean {
  const view = page.defaultView;
  if (!view || !(target instanceof view.HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

/**
 * A key pressed in a same-origin frame inside `root` (the Explainer, a sandboxed srcdoc with no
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
        // A field in the frame keeps its Esc (G-4). Its elements are the frame's, so no instanceof.
        if (inField(event.target, page)) return;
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
