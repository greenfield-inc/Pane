/**
 * Pane's find for any container of rendered content: a chat, a file preview,
 * an approval's column (Decide, its Explainer frame, a web or text reference)
 * and the Approvals screen around it. Each search goes to what is shown now:
 * - an Explainer frame (`data-find-frame`): the page text inside the frame,
 *   highlighted with the frame's own highlight registry;
 * - a web or HTML reference (`data-find-webview`): the page's find-in-page;
 * - anything else: the surface's rendered page text, like a file preview.
 */
import { useEffect, useState, type RefObject } from 'react';
import { createBrowserFindAdapter, type FindableWebview } from '../panels/browser/browserFind';
import { closeFind, refreshFind, reportFindResult, useFindBarOpen, type FindAdapter, type FindMode } from './findController';
import { createPageTextAdapter, watchFindMode } from './pageTextFinder';
import { usePanelFind } from './usePanelFind';

export const FIND_FRAME_ATTRIBUTE = 'data-find-frame';
export const FIND_WEBVIEW_ATTRIBUTE = 'data-find-webview';
/** A page kept behind the one on screen (an approval page's Back and Forward): find passes over it. */
export const FIND_SKIP_ATTRIBUTE = 'data-find-skip';
const FRAME_STYLE_ATTRIBUTE = 'data-pane-find-style';
/** Re-check what the surface shows this long after it stops changing. */
const SWITCH_DELAY_MS = 150;

type SourceKind = 'page' | 'frame' | 'web';

interface FoundInPageEvent extends Event {
  result: { requestId: number; activeMatchOrdinal: number; matches: number; finalUpdate: boolean };
}

function shown<E extends Element = HTMLElement>(root: Element, attribute: string): E | null {
  const element = [...root.querySelectorAll<E>(`[${attribute}]`)].find(candidate => !candidate.closest(`[${FIND_SKIP_ATTRIBUTE}]`));
  return element && element.getClientRects().length > 0 ? element : null;
}

function sourceOf(root: Element | null): SourceKind {
  if (!root) return 'page';
  if (shown(root, FIND_FRAME_ATTRIBUTE)) return 'frame';
  if (shown(root, FIND_WEBVIEW_ATTRIBUTE)) return 'web';
  return 'page';
}

/** The Explainer frame's body, or null while it has none Pane may read. */
function frameBody(root: Element | null): HTMLElement | null {
  const frame = root ? shown(root, FIND_FRAME_ATTRIBUTE) : null;
  if (!(frame instanceof HTMLIFrameElement)) return null;
  try {
    return frame.contentDocument?.body ?? null;
  } catch {
    return null;
  }
}

// Webviews whose dom-ready has fired: find-in-page throws before it.
const readyWebviews = new WeakSet<Element>();

/** The page's web contents id, or null before it has one. */
export function guestId(webview: Element | null): number | null {
  if (!webview || !readyWebviews.has(webview)) return null;
  try {
    // SAFETY: elements marked data-find-webview are Electron <webview> tags (WebPage).
    return (webview as Electron.WebviewTag).getWebContentsId();
  } catch {
    return null;
  }
}

export function markWebviewReady(webview: Element): void {
  readyWebviews.add(webview);
}

function createSurfaceFindAdapter(findId: string, getRoot: () => HTMLElement | null): FindAdapter & { dispose(): void; ownEscape(open: boolean): void } {
  const page = createPageTextAdapter(findId, getRoot);
  const frame = createPageTextAdapter(findId, () => frameBody(getRoot()));
  const webviewOf = () => {
    const root = getRoot();
    // Elements marked data-find-webview are Electron <webview> tags (WebPage).
    return root ? shown<Electron.WebviewTag>(root, FIND_WEBVIEW_ATTRIBUTE) : null;
  };
  const web = createBrowserFindAdapter({
    getWebview: (): FindableWebview | null => webviewOf(),
    isReady: () => {
      const webview = webviewOf();
      return !!webview && readyWebviews.has(webview);
    },
    hasPage: () => true,
    report: result => reportFindResult(findId, result),
    findInputHasFocus: () => document.activeElement instanceof HTMLElement && document.activeElement.dataset.findInput === findId,
    focusFindInput: () => document.querySelector<HTMLInputElement>(`[data-find-input="${CSS.escape(findId)}"]`)?.focus(),
  });
  const adapters = { page, frame, web } satisfies Record<SourceKind, FindAdapter>;

  let active: SourceKind | null = null;
  let listening: Element | null = null;
  let watcher: MutationObserver | null = null;
  let switchTimer: ReturnType<typeof setTimeout> | null = null;

  const onFound = (event: Event) => {
    // SAFETY: only found-in-page events are listened for here.
    web.handleFoundInPage((event as FoundInPageEvent).result);
  };
  // Main hands Escape pressed in the page back to Pane only while it knows the bar searching it is
  // open (useSurfaceFind, and each search for a page shown later): blank or cleared query alike.
  let marked: number | null = null;
  const onEscape = (event: Event) => {
    if (event instanceof CustomEvent && marked !== null && event.detail?.webContentsId === marked) closeFind(findId);
  };
  const ownEscape = (open: boolean) => {
    const id = open ? guestId(webviewOf()) : null;
    if (id === marked) return;
    if (marked !== null) void window.electronAPI?.invoke('browser-panel:set-find-active', marked, false);
    marked = id;
    if (marked !== null) void window.electronAPI?.invoke('browser-panel:set-find-active', marked, true);
    if (marked !== null) window.addEventListener('browser-panel:find-escape', onEscape);
    else window.removeEventListener('browser-panel:find-escape', onEscape);
  };
  const listenTo = (webview: Element | null) => {
    if (listening === webview) return;
    listening?.removeEventListener('found-in-page', onFound);
    listening = webview;
    listening?.addEventListener('found-in-page', onFound);
  };

  const stopWatching = () => {
    watcher?.disconnect();
    watcher = null;
    if (switchTimer) clearTimeout(switchTimer);
    switchTimer = null;
  };

  // Switching tab (Decide to Explainer to a reference) changes what is searched: search again.
  const watch = (root: HTMLElement) => {
    if (watcher) return;
    watcher = new MutationObserver(() => {
      if (switchTimer) clearTimeout(switchTimer);
      switchTimer = setTimeout(() => {
        switchTimer = null;
        const kind = sourceOf(getRoot());
        if (kind !== active || (kind === 'web' && webviewOf() !== listening)) refreshFind(findId);
      }, SWITCH_DELAY_MS);
    });
    watcher.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: [FIND_SKIP_ATTRIBUTE] });
  };

  const clear = () => {
    stopWatching();
    listenTo(null);
    for (const adapter of Object.values(adapters)) adapter.clear();
    active = null;
  };

  return {
    mode(): FindMode {
      const root = getRoot();
      const kind = sourceOf(root);
      if (kind === 'frame') return frameBody(root) ? 'text' : 'none';
      if (kind === 'web') return 'text';
      return page.mode();
    },
    search(query) {
      const root = getRoot();
      const kind = sourceOf(root);
      if (active && active !== kind) adapters[active].clear();
      active = kind;
      if (kind === 'web') listenTo(webviewOf());
      else listenTo(null);
      ownEscape(true);
      if (root) watch(root);
      return adapters[kind].search(query);
    },
    step(direction) {
      return adapters[active ?? sourceOf(getRoot())].step(direction);
    },
    clear,
    selectedText() {
      return adapters[sourceOf(getRoot())].selectedText?.() ?? '';
    },
    restoreFocus() {
      getRoot()?.focus({ preventScroll: true });
    },
    ownEscape,
    dispose: () => { clear(); ownEscape(false); },
  };
}

/**
 * Make a container searchable with Pane's find: the one way to do it for
 * rendered content (a terminal, a log or a browser tab brings its own adapter
 * to `usePanelFind`). `enabled: false` leaves it to a surface around it (the
 * Approvals screen searches its column itself). `searchRef` searches only part
 * of the root: focus anywhere in the root (the Profiles tree) routes ⌘F here,
 * and only the file beside it is searched.
 */
export function useSurfaceFind(findId: string, rootRef: RefObject<HTMLElement | null>, enabled = true, searchRef: RefObject<HTMLElement | null> = rootRef): void {
  const [adapter] = useState(() => createSurfaceFindAdapter(findId, () => searchRef.current));
  useEffect(() => () => adapter.dispose(), [adapter]);
  usePanelFind(findId, rootRef, enabled ? adapter : null);

  const open = useFindBarOpen(findId);
  useEffect(() => {
    const root = searchRef.current;
    if (!enabled || !open || !root) return;
    return watchFindMode(findId, root);
  }, [enabled, open, findId, searchRef]);
  useEffect(() => {
    if (!enabled || !open) return;
    adapter.ownEscape(true);
    return () => adapter.ownEscape(false);
  }, [enabled, open, adapter]);
}

/** A theme token as a colour the frame can use (it can't resolve Pane's variables). */
function tokenColor(name: string, fallback: string): string {
  const probe = document.createElement('div');
  document.body.appendChild(probe);
  probe.style.color = fallback;
  probe.style.color = `var(${name})`;
  const color = getComputedStyle(probe).color || fallback;
  probe.remove();
  return color;
}

/**
 * An Explainer frame finished loading: give it Pane's match colours, and send
 * Pane's keys (⌘F, ⌘G and the rest) pressed inside it on to Pane. The frame
 * runs no scripts of its own; Pane reads it as the same origin.
 */
export function prepareFindFrame(frame: HTMLIFrameElement, closeOpenBar: () => boolean): void {
  let doc: Document | null = null;
  try {
    doc = frame.contentDocument;
  } catch {
    return;
  }
  if (!doc?.documentElement || doc.documentElement.hasAttribute(FRAME_STYLE_ATTRIBUTE)) return;
  doc.documentElement.setAttribute(FRAME_STYLE_ATTRIBUTE, '');
  const warning = tokenColor('--color-status-warning', 'rgb(217 119 6)');
  const onWarning = tokenColor('--color-text-on-status-warning', 'rgb(255 255 255)');
  const style = doc.createElement('style');
  style.setAttribute(FRAME_STYLE_ATTRIBUTE, '');
  style.textContent = `::highlight(pane-find-match){background-color:color-mix(in srgb, ${warning} 35%, transparent)}`
    + `::highlight(pane-find-current){background-color:${warning};color:${onWarning}}`;
  (doc.head ?? doc.documentElement).appendChild(style);
  // Esc in the page closes an open bar first (before an expanded page collapses, F-4 in T-161).
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return;
    if (closeOpenBar()) event.preventDefault();
  }, true);
  doc.addEventListener('keydown', (event) => {
    if (!event.metaKey && !event.ctrlKey) return;
    const forwarded = new KeyboardEvent('keydown', {
      key: event.key, code: event.code, metaKey: event.metaKey, ctrlKey: event.ctrlKey,
      altKey: event.altKey, shiftKey: event.shiftKey, repeat: event.repeat, bubbles: true, cancelable: true,
    });
    if (!frame.dispatchEvent(forwarded)) event.preventDefault();
  });
}

/** The Approvals screen searches its list and its open approval as one. */
export const APPROVALS_SCREEN_FIND_ID = 'approvals-screen';

/** The find id of an approval column on `surface` (the Approvals screen's column shares the screen's). */
export function approvalFindId(surface: string): string {
  return surface === 'approvals' ? APPROVALS_SCREEN_FIND_ID : `approval:${surface}`;
}
