import { webContents, WebContentsView, type BrowserWindow, type Rectangle, type WebContents } from 'electron';
import { getPaneWebviewContextMap, type PaneWebviewContext } from '../../core/runtime';
import { PaneError } from '../../../../shared/paneError';
import { panelManager } from '../panelManager';

/**
 * What main keeps for a browser tab's page, keyed by the page's webContents id: the tab it
 * belongs to (the webview context map) and its inline DevTools view. Both go when the page is
 * destroyed, so a tab that remounts its webview under a new id leaves nothing behind.
 */

/** Inline DevTools views, each with the window it is drawn in. */
const devToolsViews = new Map<number, { view: WebContentsView; window: BrowserWindow }>();
/** Pages whose 'destroyed' listener is attached: a tab registers its page again on every load. */
const reaped = new WeakSet<WebContents>();

function reapWhenDestroyed(page: WebContents): void {
  if (reaped.has(page)) return;
  reaped.add(page);
  const id = page.id;
  page.once('destroyed', () => {
    getPaneWebviewContextMap().delete(id);
    removeDevToolsView(id);
  });
}

function removeDevToolsView(pageId: number): void {
  const entry = devToolsViews.get(pageId);
  if (!entry) return;
  devToolsViews.delete(pageId);
  if (!entry.window.isDestroyed()) entry.window.contentView.removeChildView(entry.view);
  if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
}

/** Maps a live page to its tab until the page is destroyed. */
export function registerPage(page: WebContents, context: PaneWebviewContext): void {
  if (page.isDestroyed()) return;
  getPaneWebviewContextMap().set(page.id, context);
  reapWhenDestroyed(page);
}

function forgetOpener(panelId: string): void {
  const panel = panelManager.getPanel(panelId);
  if (!panel?.state.customState || !('openedFrom' in panel.state.customState)) return;
  void panelManager.updatePanel(panelId, { state: { ...panel.state, customState: { ...panel.state.customState, openedFrom: undefined } } }).catch(() => undefined);
}

/** A tab's webview names itself. A page that is already gone is not mapped: nothing would remove it. */
export function registerWebview(pageId: number, panelId: string, sessionId: string): void {
  const page = webContents.fromId(pageId);
  if (!page) return;
  // The page that opened the tab is only for its first load, which a tab may be put to sleep right after.
  // A quick page has loaded before its tab names it here.
  if (/^https?:/i.test(page.mainFrame.url)) forgetOpener(panelId);
  else page.once('did-navigate', () => forgetOpener(panelId));
  registerPage(page, { panelId, sessionId, viewLive: getPaneWebviewContextMap().get(pageId)?.viewLive });
}

/**
 * Docks the page's DevTools in a view over `bounds`. A view made in main has never navigated,
 * which setDevToolsWebContents requires (a webview as the target is broken since Electron 3).
 */
export function openInlineDevTools(window: BrowserWindow, pageId: number, bounds: Rectangle): void {
  const page = webContents.fromId(pageId);
  if (!page || page.isDestroyed()) {
    throw new PaneError('ERR_BROWSER_PAGE_GONE', 'This tab\'s page closed before its DevTools could open, so no DevTools opened.', 'Wait for the page to load, then choose Developer tools again.');
  }
  removeDevToolsView(pageId);
  const view = new WebContentsView();
  window.contentView.addChildView(view);
  view.setBounds(bounds);
  devToolsViews.set(pageId, { view, window });
  reapWhenDestroyed(page);
  page.setDevToolsWebContents(view.webContents);
  page.openDevTools({ mode: 'detach' });
}

export function resizeInlineDevTools(pageId: number, bounds: Rectangle): void {
  devToolsViews.get(pageId)?.view.setBounds(bounds);
}

export function closeInlineDevTools(pageId: number): void {
  removeDevToolsView(pageId);
  const page = webContents.fromId(pageId);
  if (page && !page.isDestroyed()) page.closeDevTools();
}
