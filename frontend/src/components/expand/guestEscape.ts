import { useEffect, useRef } from 'react';
import { collapseExpandedTab, isExpandedTab, registerExpandPreparer, useIsExpanded } from '../../stores/expandedTabStore';

/**
 * An expanded tab's page (T-161). A <webview> page is its own process: its keys never reach Pane's
 * window, and growing it can clamp its scroll. Just before the tab expands, a script in the page:
 * - remembers where each scrolled area is, and, once the page has grown, where the bigger size left
 *   it. On collapse, an area the bigger size clamped and nobody scrolled since goes back to where it
 *   was; one the person scrolled while expanded stays where they left it.
 * - reports an Esc the page left alone: not default-prevented, not typed in a field, not leaving full
 *   screen. Esc the page uses for itself (closing its dialog with preventDefault) stays the page's.
 */
export const GUEST_ESCAPE_MESSAGE = '[pane] expanded tab: Escape';

export const GUEST_EXPAND_SCRIPT = `(() => {
  const state = window.__paneExpand ??= { saved: [], escape: false };
  const root = document.scrollingElement;
  state.saved = [];
  for (const element of [root, ...document.querySelectorAll('*')]) {
    if (element && (element.scrollTop > 0 || element.scrollLeft > 0)) state.saved.push({ element, top: element.scrollTop, left: element.scrollLeft });
  }
  const settled = () => requestAnimationFrame(() => {
    for (const entry of state.saved) { entry.grownTop = entry.element.scrollTop; entry.grownLeft = entry.element.scrollLeft; }
  });
  window.addEventListener('resize', settled, { once: true });
  if (state.escape) return;
  state.escape = true;
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (document.fullscreenElement) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
    console.debug(${JSON.stringify(GUEST_ESCAPE_MESSAGE)});
  });
})();`;

export const GUEST_COLLAPSE_SCRIPT = `(() => {
  const state = window.__paneExpand;
  if (!state) return;
  const clamped = state.saved.filter(({ element, top, left, grownTop, grownLeft }) => element.isConnected && grownTop !== undefined
    && ((grownTop !== top && element.scrollTop === grownTop) || (grownLeft !== left && element.scrollLeft === grownLeft)));
  state.saved = [];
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

  useEffect(() => {
    if (!webview || !id) return;
    return registerExpandPreparer(id, () => run(webview, GUEST_EXPAND_SCRIPT));
  }, [webview, id]);

  useEffect(() => {
    if (!webview) return;
    if (!expanded) {
      if (wasExpanded.current) void run(webview, GUEST_COLLAPSE_SCRIPT);
      wasExpanded.current = false;
      return;
    }
    wasExpanded.current = true;
    // A page that loads while expanded (it navigated) gets the script too.
    const install = () => { void run(webview, GUEST_EXPAND_SCRIPT); };
    const onMessage = (event: Event) => {
      // Electron's console-message event carries the page's text as `message`.
      if ('message' in event && event.message === GUEST_ESCAPE_MESSAGE && isExpandedTab(id)) collapseExpandedTab();
    };
    webview.addEventListener('dom-ready', install);
    webview.addEventListener('console-message', onMessage);
    return () => {
      webview.removeEventListener('dom-ready', install);
      webview.removeEventListener('console-message', onMessage);
    };
  }, [expanded, webview, id]);
}
