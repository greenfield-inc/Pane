import type { BrowserWindow, BrowserWindowConstructorOptions, Referrer, WebContents } from 'electron';
import type { PanelOpener } from '../../../shared/types/panels';
import { watchForBlockPage } from './browser/blockPage';
import { agentOpening } from './browser/pageDriver';
import { wantsWindow } from './browser/windowOpenScript';
import { appLinkOrNull, externalUrlOrNull } from '../utils/externalUrl';

interface WebviewPopupRouting {
  /** The panel a webview belongs to, once the renderer has registered it. */
  contextOf(webContentsId: number): { panelId: string; sessionId: string } | undefined;
  /** Opens a regular link as a new browser tab next to its source panel. */
  openBrowserTab(request: { url: string; referrer: Referrer; sourceSessionId: string; sourcePanelId: string; openedBy?: PanelOpener }): void;
  openExternal(url: string): void;
  /** Opens a Pane, Session or repository the way an OS-level pane:// link does. */
  openPaneLink(url: string): void;
  /** The page asked for an app link (zoommtg:, slack:): the tab asks the person before the OS opens it. */
  offerApp(request: { url: string; panelId: string }): void;
  /**
   * The tab reached a sign-in that refuses to run inside apps and stayed where it was: it says so,
   * with Open this page in your browser for `url`, the page the person was on (a popup's opener).
   * `blocked`: the tab's page itself came back as a bot check's block page.
   */
  refuseSignIn(request: { url: string; site: string; panelId: string | undefined; blocked?: true }): void;
  /**
   * How a page this tab opens becomes a tab beside it that keeps the page Chromium made, or undefined
   * for a window here. `asTab`: Chrome would open a tab. Otherwise it is a sign-in popup, a tab only
   * when nobody sees this screen (another screen streams the opener, or the host has no window).
   */
  popupTab?(opener: { panelId: string; sessionId: string }, asTab: boolean): ((request: PopupTabRequest) => WebContents) | undefined;
}

export interface PopupTabRequest {
  url: string;
  /** Chromium's options for the popup, with the page it already made for it (`webContents`). */
  options: BrowserWindowConstructorOptions;
  opener: { panelId: string; sessionId: string };
  /** The opener's page, which the tab offers when the sign-in refuses Pane. */
  openerUrl: string;
  asTab: boolean;
  /** The agent whose call opened it; absent when the person did, or nobody can tell. */
  openedBy?: PanelOpener;
}

/**
 * Sign-ins that refuse to run inside apps, with the name the tab's line uses. The tab stays where
 * it was and offers its page in the system browser (docs/BROWSER_AGENTS.md).
 */
const IN_APP_REFUSED_SIGN_INS: ReadonlyArray<{ site: string; matches: (url: URL) => boolean }> = [
  // Google signs in inside Pane until it refuses: its "This browser or app may not be secure" page
  // (/signin/rejected), or an OAuth error whose authError names disallowed_useragent.
  { site: 'Google', matches: url => url.searchParams.get('error') === 'disallowed_useragent' || (url.hostname === 'accounts.google.com' && (url.pathname.endsWith('/signin/rejected') || googleAuthError(url) === 'disallowed_useragent')) },
  // AWS's sign-in forms; console federation and the OAuth hop after a sign-in load normally.
  { site: 'AWS', matches: url => (url.hostname === 'signin.aws.amazon.com' && url.pathname.startsWith('/signin')) || url.hostname === 'signin.aws' || url.hostname.endsWith('.signin.aws') },
];

/**
 * The error code in Google's OAuth error page (/signin/oauth/error, or its /v2 form). Its authError
 * is a base64 protobuf whose first field is the code: a tag byte, a length byte, then the text.
 */
function googleAuthError(url: URL): string | undefined {
  const authError = /\/signin\/oauth\/error(?:\/v2)?$/.test(url.pathname) ? url.searchParams.get('authError') : null;
  if (!authError) return undefined;
  return /^[\s\S]{2}([a-z_]+)/.exec(Buffer.from(authError, 'base64').toString('latin1'))?.[1];
}

/** The name of the sign-in `url` belongs to when it refuses to run inside apps. */
function refusedSignIn(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return undefined;
    return IN_APP_REFUSED_SIGN_INS.find(entry => entry.matches(parsed))?.site;
  } catch {
    return undefined;
  }
}

/**
 * A pane:// link opens a Pane, Session or repository. Only pages loaded from a
 * local file (pages Pane or an agent opened, like Start here) may follow one;
 * a web page can't steer the app.
 */
function followPaneLink(pageUrl: string, url: string, routing: WebviewPopupRouting): boolean {
  if (!url.toLowerCase().startsWith('pane://')) return false;
  if (pageUrl.toLowerCase().startsWith('file:')) routing.openPaneLink(url);
  else console.warn('[BrowserPanel] Ignored a pane:// link from a web page');
  return true;
}

type NavigationEvent = { preventDefault: () => void };

/** Windows that stand in for a tab, which outlive the tab that opened them. */
const tabWindows = new Set<BrowserWindow>();

/** Pane's own window closed: these must not keep Pane open without it. */
export function closeTabWindows(): void {
  for (const window of tabWindows) if (!window.isDestroyed()) window.destroy();
}

/**
 * Routes a browser tab's window.open calls and navigations. Sign-in popups become real windows in
 * the tab's own store, so they share its logins, or tabs beside the opener when `popupTab` says so.
 * A new tab the page opens with window.open, or that carries a form's data, keeps the page Chromium
 * made for it (`popupTab`), so the site holds a real window; links open as Pane tabs. App links wait for the person's OK, and sign-ins that refuse an
 * embedded browser stop there, with a line offering the system browser.
 */
export function routeWebviewPopups(
  wvContents: Pick<WebContents, 'id' | 'getURL' | 'setWindowOpenHandler' | 'on' | 'once' | 'executeJavaScriptInIsolatedWorld'>,
  routing: WebviewPopupRouting,
): void {
  const panelId = () => routing.contextOf(wvContents.id)?.panelId;
  /** The page the person is on, which the system browser can open with its own sign-in. */
  const pageUrl = (fallback: string): string => {
    const current = wvContents.getURL();
    return current && current !== 'about:blank' ? current : fallback;
  };
  /** Stops a sign-in that refuses to run inside apps, and the tab says so; true when it did. */
  const leaveFor = (event: NavigationEvent, url: string): boolean => {
    const site = refusedSignIn(url);
    if (!site) return false;
    event.preventDefault();
    routing.refuseSignIn({ url: pageUrl(url), site, panelId: panelId() });
    return true;
  };

  watchForBlockPage(wvContents, () => {
    const url = wvContents.getURL();
    routing.refuseSignIn({ url, site: new URL(url).host, panelId: panelId(), blocked: true });
  });
  wvContents.on('will-navigate', (event, url) => {
    if (followPaneLink(wvContents.getURL(), url, routing)) event.preventDefault();
    else leaveFor(event, url);
  });
  wvContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame) leaveFor(event, url);
  });

  wvContents.setWindowOpenHandler(({ url: target, disposition, referrer, postBody, features }) => {
    // window.open('') asks for a blank page.
    const url = target || 'about:blank';
    if (followPaneLink(wvContents.getURL(), url, routing)) return { action: 'deny' };
    if (leaveFor({ preventDefault: () => undefined }, url)) return { action: 'deny' };
    const appLink = appLinkOrNull(url);
    if (appLink !== null) {
      const panel = panelId();
      if (panel) routing.offerApp({ url: appLink, panelId: panel });
      return { action: 'deny' };
    }
    // Pages in a browser tab are untrusted: only web links may leave it. A file: or
    // app-scheme URL would otherwise reach the OS through a popup, tab or openExternal.
    // about:blank stays allowed for popups that a sign-in script navigates after opening.
    if (url !== 'about:blank' && externalUrlOrNull(url) === null) {
      console.warn('[BrowserPanel] Blocked window.open to a non-web URL scheme, wcId:', wvContents.id);
      return { action: 'deny' };
    }

    // Auth popups (Firebase signInWithPopup, OAuth providers, etc.) use window.open()
    // with explicit features (width, height, toolbar=no), which Chromium reports as
    // disposition 'new-window'. Let these open as real BrowserWindows so the
    // postMessage channel between popup and opener remains intact.
    //
    // A form's data, and the page's hold on a tab it opened, exist only in the page Chromium makes:
    // a tab loading the address again would lose both, and the site would say its window was blocked.
    const asTab = disposition !== 'new-window';
    const agent = agentOpening(wvContents.id);
    const openedBy: PanelOpener | undefined = agent ? { source: 'agent', panelId: agent } : undefined;
    if (!asTab || postBody || url === 'about:blank' || wantsWindow(features)) {
      // Chromium makes the page with these before anyone here gets it.
      const overrideBrowserWindowOptions = {
        autoHideMenuBar: true,
        webPreferences: {
          contextIsolation: true,
          sandbox: true,
          // The session's preload runs in the popup's frames too (hardenWebviewPreferences).
          nodeIntegrationInSubFrames: true,
        },
      };
      const opener = routing.contextOf(wvContents.id);
      const createPopup = opener ? routing.popupTab?.(opener, asTab) : undefined;
      // As in Chrome, such a tab stays when its opener closes; a sign-in popup goes with it.
      if (opener && createPopup) return { action: 'allow', outlivesOpener: asTab, overrideBrowserWindowOptions, createWindow: options => createPopup({ url, options, opener, openerUrl: pageUrl(url), asTab, openedBy }) };
      if (!opener) {
        console.warn('[BrowserPanel] Auth popup allowed for unregistered webview (pre-dom-ready), wcId:', wvContents.id);
      }
      // The same without a tab to put it in (another computer's Pane shown here): a window that stays.
      return {
        action: 'allow',
        outlivesOpener: asTab,
        overrideBrowserWindowOptions,
      };
    }

    // Regular navigations (target="_blank" links, etc.) → open as new browser panel tab
    const ctx = routing.contextOf(wvContents.id);
    if (ctx) {
      routing.openBrowserTab({ url, referrer, sourceSessionId: ctx.sessionId, sourcePanelId: ctx.panelId, ...(openedBy && { openedBy }) });
    } else {
      // Context not yet registered (popup fired before dom-ready).
      // Fall back to opening in the system browser so the popup isn't silently lost.
      routing.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Track and manage auth popup windows created by { action: 'allow' }.
  // Clean up when the parent webview is destroyed so popups don't orphan.
  wvContents.on('did-create-window', (popupWindow: BrowserWindow, { disposition }) => {
    const asTab = disposition !== 'new-window';
    if (asTab) {
      tabWindows.add(popupWindow);
      popupWindow.once('closed', () => tabWindows.delete(popupWindow));
    }
    // A sign-in popup that reaches a refusal closes, and its opener's tab offers the opener's page
    // in the system browser: the popup's own page needs its opener.
    let openerGone = false;
    const leavePopup = (event: NavigationEvent, url: string) => {
      // Its opener is gone, and with it the tab that would say so.
      if (openerGone) return;
      if (leaveFor(event, url) && !popupWindow.isDestroyed()) popupWindow.close();
    };
    popupWindow.webContents.on('will-navigate', leavePopup);
    popupWindow.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
      if (isMainFrame) leavePopup(event, url);
    });
    // If the parent webview is destroyed (e.g., panel closed), close the popup too, but not a window
    // that stands in for a tab.
    // This is a one-shot listener; safe even if the popup closes first because
    // popupWindow.isDestroyed() is checked before calling close().
    wvContents.once('destroyed', () => {
      openerGone = true;
      if (!asTab && !popupWindow.isDestroyed()) {
        popupWindow.close();
      }
    });
  });
}
