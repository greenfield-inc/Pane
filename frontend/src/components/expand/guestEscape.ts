import { useEffect, useRef } from 'react';
import { collapseExpandedTab, isExpandedTab, registerExpandPreparer, useIsExpanded } from '../../stores/expandedTabStore';

/**
 * An expanded tab's page (T-161). A <webview> page is its own process: its keys never reach Pane's
 * window, and growing it can clamp its scroll. Just before the tab expands, a script in the page:
 * - remembers where each scrolled area is, and, once the page has grown, where the bigger size left
 *   it. On collapse, an area the bigger size clamped and nobody scrolled since goes back to where it
 *   was; one the person scrolled while expanded stays where they left it.
 * - reports an Esc the page left alone: no dialog, modal or popover of its own was open as Esc went
 *   down (the page's handler may close it without preventDefault), not default-prevented, not typed
 *   in a field, not leaving full screen. The report carries this expand's token, and collapsing
 *   removes the listeners and drops the remembered elements.
 */
/** The start of the page's report; each expand adds its own token, so a page can't fake one. */
const GUEST_ESCAPE_PREFIX = '[pane] expanded tab: Escape ';

/**
 * What the page counts as using Esc itself, checked as Esc goes down (before the page's own handler
 * closes it): an open dialog, a modal, a popover, full screen. A plain `role="dialog"` counts only
 * when it holds focus: a cookie banner or chat launcher marked as a dialog is often always there.
 */
const PAGE_MODALS = 'dialog[open], [aria-modal="true"], [role="alertdialog"]';

/** The script a page runs just before its tab expands: `token` names this expand. */
export function guestExpandScript(token: string): string {
  return `(() => {
  const state = window.__paneExpand ??= { saved: [] };
  const root = document.scrollingElement;
  state.saved = [];
  for (const element of [root, ...document.querySelectorAll('*')]) {
    if (element && (element.scrollTop > 0 || element.scrollLeft > 0)) state.saved.push({ element, top: element.scrollTop, left: element.scrollLeft });
  }
  const settled = () => requestAnimationFrame(() => {
    for (const entry of state.saved) { entry.grownTop = entry.element.scrollTop; entry.grownLeft = entry.element.scrollLeft; }
  });
  window.addEventListener('resize', settled, { once: true });
  state.token = ${JSON.stringify(token)};
  if (state.keydown) return;
  // Hidden by visibility or opacity counts as closed, as many modal libraries close theirs.
  const shown = (element) => !element.checkVisibility || element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const layerOpen = () => {
    if (document.fullscreenElement) return true;
    let popover = false;
    try { popover = document.querySelector(':popover-open') !== null; } catch {}
    if (popover || [...document.querySelectorAll(${JSON.stringify(PAGE_MODALS)})].some(shown)) return true;
    const focused = document.activeElement;
    return [...document.querySelectorAll('[role="dialog"]')].some((dialog) => shown(dialog) && focused !== null && dialog.contains(focused));
  };
  let pageHadLayer = false;
  state.capture = (event) => { if (event.key === 'Escape') pageHadLayer = layerOpen(); };
  state.keydown = (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (pageHadLayer) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
    console.debug(${JSON.stringify(GUEST_ESCAPE_PREFIX)} + state.token);
  };
  window.addEventListener('keydown', state.capture, true);
  window.addEventListener('keydown', state.keydown);
})();`;
}

/** The message the page logs for an Esc it left alone, during the expand named `token`. */
export function guestEscapeMessage(token: string): string {
  return GUEST_ESCAPE_PREFIX + token;
}

/** Run on collapse: its Esc listeners go, and clamped scroll goes back once the page shrinks. */
export const GUEST_COLLAPSE_SCRIPT = `(() => {
  const state = window.__paneExpand;
  if (!state) return;
  if (state.keydown) {
    window.removeEventListener('keydown', state.capture, true);
    window.removeEventListener('keydown', state.keydown);
  }
  const clamped = state.saved.filter(({ element, top, left, grownTop, grownLeft }) => element.isConnected && grownTop !== undefined
    && ((grownTop !== top && element.scrollTop === grownTop) || (grownLeft !== left && element.scrollLeft === grownLeft)));
  delete window.__paneExpand;
  if (clamped.length === 0) return;
  let done = false;
  const put = () => {
    if (done) return;
    done = true;
    for (const { element, top, left } of clamped) element.scrollTo({ top, left, behavior: 'instant' });
  };
  window.addEventListener('resize', () => requestAnimationFrame(put), { once: true });
  setTimeout(put, 250);
})();`;

async function run(webview: Electron.WebviewTag, script: string): Promise<void> {
  try {
    await webview.executeJavaScript(script);
  } catch {
    // Not attached or not loaded yet: dom-ready runs the expand script.
  }
}

/** The page in `webview`, shown in the tab `id`: prepared before it expands, Esc to collapse, scroll put back. */
export function useGuestEscape(webview: Electron.WebviewTag | null, id: string): void {
  const expanded = useIsExpanded(id);
  const wasExpanded = useRef(false);
  // A new token each expand: only this expand's page script can collapse it.
  const token = useRef('');

  useEffect(() => {
    if (!webview || !id) return;
    return registerExpandPreparer(id, () => {
      token.current = crypto.randomUUID();
      return run(webview, guestExpandScript(token.current));
    });
  }, [webview, id]);

  useEffect(() => {
    if (!webview) return;
    if (!expanded) {
      if (wasExpanded.current) void run(webview, GUEST_COLLAPSE_SCRIPT);
      wasExpanded.current = false;
      return;
    }
    wasExpanded.current = true;
    // Expanded without preparing (an expand that timed out): give it a token now.
    if (!token.current) token.current = crypto.randomUUID();
    const message = guestEscapeMessage(token.current);
    // A page that loads while expanded (it navigated) gets the script too.
    const install = () => { void run(webview, guestExpandScript(token.current)); };
    const onMessage = (event: Event) => {
      // Electron's console-message event carries the page's text as `message`.
      if ('message' in event && event.message === message && isExpandedTab(id)) collapseExpandedTab();
    };
    webview.addEventListener('dom-ready', install);
    webview.addEventListener('console-message', onMessage);
    return () => {
      webview.removeEventListener('dom-ready', install);
      webview.removeEventListener('console-message', onMessage);
      token.current = '';
    };
  }, [expanded, webview, id]);
}
