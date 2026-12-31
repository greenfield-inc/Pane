/** The features a page's plain window.open gets: `popup=0` asks for a tab, as leaving them out does. */
export const TAB_FEATURES = 'popup=0';

/**
 * Electron reports a page's `window.open(url)` exactly like a link, so Pane couldn't tell that the
 * page wants the window back. A call without features now names the default ones, which main sees
 * (webviewPopups.ts); Chromium opens the same tab either way.
 *
 * browserPagePreload.ts runs it in the page's own world before any of the page's scripts. It is sent
 * there as text, so it uses nothing from outside itself. `onReopen` hears the name of a window a
 * click opened: when a tab has that name already, Chromium reuses it and tells main nothing.
 */
export function nameWindowOpens(tabFeatures: string, onReopen: (name: string) => void): void {
  const open = window.open;
  window.open = function (this: Window, url?: string | URL, target?: string, features?: string) {
    // Opening uses the click up.
    const clicked = navigator.userActivation.isActive;
    const opened = open.call(this, url, target, features || tabFeatures);
    if (opened && clicked && target) onReopen(String(target));
    return opened;
  };
}

/** Whether the page that called window.open gets the window: not for a link (no features), nor when it gave the window up. */
export function wantsWindow(features: string | undefined): boolean {
  return Boolean(features) && !/\bno(opener|referrer)\b/i.test(features ?? '');
}
