import { useEffect } from 'react';
import { collapseExpandedTab, isExpandedTab, useIsExpanded } from '../../stores/expandedTabStore';

/**
 * Esc inside an expanded tab's page (T-161). A <webview> page is its own process, so its keys never
 * reach Pane's window. While the tab is expanded, a listener in the page reports an Esc the page
 * left alone: not default-prevented, not typed in a field, not leaving full screen. Esc the page
 * uses for itself (closing its dialog with preventDefault, clearing a search box) stays the page's.
 */
export const GUEST_ESCAPE_MESSAGE = '[pane] expanded tab: Escape';

export const GUEST_ESCAPE_SCRIPT = `(() => {
  if (window.__paneExpandEscape) return;
  window.__paneExpandEscape = true;
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (document.fullscreenElement) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
    console.debug(${JSON.stringify(GUEST_ESCAPE_MESSAGE)});
  });
})();`;

/** While `id` is expanded, Esc the page in `webview` doesn't use collapses it. */
export function useGuestEscape(webview: Electron.WebviewTag | null, id: string): void {
  const expanded = useIsExpanded(id);
  useEffect(() => {
    if (!expanded || !webview) return;
    const install = () => {
      try {
        void webview.executeJavaScript(GUEST_ESCAPE_SCRIPT).catch(() => undefined);
      } catch {
        // Not attached yet: dom-ready installs it.
      }
    };
    const onMessage = (event: Event) => {
      // Electron's console-message event carries the page's text as `message`.
      if ('message' in event && event.message === GUEST_ESCAPE_MESSAGE && isExpandedTab(id)) collapseExpandedTab();
    };
    install();
    webview.addEventListener('dom-ready', install);
    webview.addEventListener('console-message', onMessage);
    return () => {
      webview.removeEventListener('dom-ready', install);
      webview.removeEventListener('console-message', onMessage);
    };
  }, [expanded, webview, id]);
}
