import { create } from 'zustand';
import { isTabLink } from '../../../../shared/types/notify';
import { useHotkeyStore } from '../../stores/hotkeyStore';
import { useNavigationStore } from '../../stores/navigationStore';
import { notifyItem, useNotifyStore } from '../../stores/notifyStore';
import { useMainAreaHost } from '../createNew/mainAreaHostStore';
import { useImageViewerStore } from './imageViewer/imageViewerStore';

/**
 * The web pages approval cards link, kept open while the person is elsewhere. A <webview> reloads
 * when it moves in the DOM or unmounts, so, as browser tabs do (BrowserLayer), each page lives in one
 * app-level layer (CardWebPageLayer) and a card only holds its slot (CardWebPage).
 */

/** A page left hidden this long is let go, as a browser tab's is (main's browserHost). */
export const HIDDEN_PAGE_MS = 15 * 60_000;
/** The most pages kept, the one shown included. */
export const MAX_CARD_PAGES = 5;

/** What the in-app browser says of a web page. */
export interface WebState { title: string; host: string; canGoBack: boolean; canGoForward: boolean }

/** A card's place for its page, on one surface. */
export interface CardPageSlot {
  itemId: string;
  url: string;
  title: string;
  element: HTMLElement;
  /** The expandable region it is in (T-161), and whether that is expanded now. */
  expandId: string | null;
  expanded: boolean;
}

interface PageRect { left: number; top: number; width: number; height: number }

export interface CardPage {
  id: number;
  itemId: string;
  url: string;
  title: string;
  /** The slot it is drawn over; none while hidden. */
  slot: CardPageSlot | undefined;
  expanded: boolean;
  /** Where it is drawn, or was last: a hidden page keeps its size, and so its scroll. */
  rect: PageRect;
  hiddenSince?: number;
  webview: Electron.WebviewTag | null;
  web: WebState | null;
}

export const useCardWebPages = create<{ pages: readonly CardPage[] }>(() => ({ pages: [] }));

/** Mounted slots, the newest last: two surfaces can show one card, and the newest on screen has the page. */
const slots = new Set<CardPageSlot>();
let lastId = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function rectOnScreen({ itemId, element }: CardPageSlot): PageRect | undefined {
  // A page over the main area (New, a Session Group) hides the web pages under it, as it does browser tabs.
  if (useHotkeyStore.getState().workspaceCovers > 0 && useMainAreaHost.getState().host?.parentElement?.contains(element)) return undefined;
  // So does a maximized sidebar, the app's or the Session's, or another Session's tile (data-covered): they cover the slot, not this layer.
  const { maximizedRegion, sidebarCollapsed } = useNavigationStore.getState();
  if ((maximizedRegion === 'sidebar' && !sidebarCollapsed) || element.closest('[data-covered]')) return undefined;
  // The image viewer covers its card's column from inside it.
  if (useImageViewerStore.getState().open?.itemId === itemId) return undefined;
  if (!element.isConnected || !element.checkVisibility({ visibilityProperty: true })) return undefined;
  const { left, top, width, height } = element.getBoundingClientRect();
  return width > 0 && height > 0 ? { left, top, width, height } : undefined;
}

/** Whether the card still waits on the person and still links this address. */
function stillLinked({ itemId, url }: CardPage): boolean {
  const { snapshot } = useNotifyStore.getState();
  if (!snapshot) return true;
  const item = notifyItem(snapshot, itemId);
  return item !== undefined && item.state !== 'answered' && item.state !== 'expired'
    && (item.links ?? []).some((link) => 'url' in link && !isTabLink(link) && link.url === url);
}

const sameRect = (a: PageRect, b: PageRect) => a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

/** Puts each page over its slot or hides it, opens a page a slot has none of, and lets go of what nobody will come back to. */
export function refreshCardPages(): void {
  const { pages: before } = useCardWebPages.getState();
  if (slots.size === 0 && before.length === 0) return;
  const now = Date.now();
  const onScreen = new Map<string, { slot: CardPageSlot; rect: PageRect }>();
  for (const slot of slots) {
    const rect = rectOnScreen(slot);
    if (rect) onScreen.set(`${slot.itemId}\n${slot.url}`, { slot, rect });
  }
  let pages = before.map((page): CardPage => {
    const key = `${page.itemId}\n${page.url}`;
    const place = onScreen.get(key);
    onScreen.delete(key);
    if (!place) return page.slot || page.hiddenSince === undefined ? { ...page, slot: undefined, expanded: false, hiddenSince: now } : page;
    const { slot, rect } = place;
    if (page.slot === slot && page.expanded === slot.expanded && page.title === slot.title && sameRect(page.rect, rect)) return page;
    return { ...page, slot, expanded: slot.expanded, title: slot.title, rect, hiddenSince: undefined };
  });
  for (const { slot, rect } of onScreen.values()) {
    lastId += 1;
    pages.push({ id: lastId, itemId: slot.itemId, url: slot.url, title: slot.title, slot, expanded: slot.expanded, rect, webview: null, web: null });
  }
  pages = pages.filter((page) => page.hiddenSince === undefined || (now - page.hiddenSince < HIDDEN_PAGE_MS && stillLinked(page)));
  const hidden = pages.filter((page) => page.hiddenSince !== undefined).sort((a, b) => (a.hiddenSince ?? 0) - (b.hiddenSince ?? 0));
  const extra = new Set(hidden.slice(0, Math.max(0, pages.length - MAX_CARD_PAGES)));
  pages = pages.filter((page) => !extra.has(page));

  clearTimeout(timer);
  const oldest = hidden.find((page) => !extra.has(page));
  if (oldest?.hiddenSince !== undefined) timer = setTimeout(refreshCardPages, oldest.hiddenSince + HIDDEN_PAGE_MS - now);
  if (pages.length !== before.length || pages.some((page, index) => page !== before[index])) useCardWebPages.setState({ pages });
}

/** Holds a slot while it is mounted; returns the release. */
export function holdCardPageSlot(slot: CardPageSlot): () => void {
  slots.add(slot);
  // What moves a slot without resizing it (a sidebar dragged) resizes something it is in.
  const observer = new ResizeObserver(refreshCardPages);
  for (let element: HTMLElement | null = slot.element; element; element = element.parentElement) observer.observe(element);
  return () => {
    observer.disconnect();
    slots.delete(slot);
    refreshCardPages();
  };
}

/** Refresh on the link's tab: the page starts again from the link's address. */
export function restartCardPage(itemId: string, url: string): void {
  useCardWebPages.setState(({ pages }) => ({ pages: pages.filter((page) => page.itemId !== itemId || page.url !== url) }));
  refreshCardPages();
}

/** What the layer learns of a page: its element, and what the browser says of it. */
export function noteCardPage(id: number, change: Partial<Pick<CardPage, 'webview' | 'web'>>): void {
  useCardWebPages.setState(({ pages }) => ({ pages: pages.map((page) => (page.id === id ? { ...page, ...change } : page)) }));
}

/** Follows what covers, moves or ends the pages; returns the stop. */
export function watchCardPages(): () => void {
  const stops = [useHotkeyStore, useImageViewerStore, useMainAreaHost, useNavigationStore, useNotifyStore].map((store) => store.subscribe(refreshCardPages));
  window.addEventListener('resize', refreshCardPages);
  return () => {
    stops.forEach((stop) => stop());
    window.removeEventListener('resize', refreshCardPages);
  };
}

/** The attribute on the layer's element for a page: its id. */
export const CARD_PAGE_ATTRIBUTE = 'data-card-page';

/**
 * Where `node` sits in the layout: a card's web page, or something in it, is in the card that shows
 * it, though the layer draws it. For what asks which column or tab holds focus, a click or a key.
 */
export function inLayout<N extends Node>(node: N): N | HTMLElement {
  const id = node instanceof Element ? node.closest(`[${CARD_PAGE_ATTRIBUTE}]`)?.getAttribute(CARD_PAGE_ATTRIBUTE) : undefined;
  return (id && useCardWebPages.getState().pages.find((page) => String(page.id) === id)?.slot?.element) || node;
}

/** The web page drawn over a slot inside `root`, if any. */
export function cardPageIn(pages: readonly CardPage[], root: Element | null): Electron.WebviewTag | null {
  return (root && pages.find((page) => page.slot && root.contains(page.slot.element))?.webview) ?? null;
}
