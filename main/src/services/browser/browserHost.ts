import { app, BrowserWindow, ipcMain, session, webContents, type WebContents } from 'electron';
import { hasHeadlessDaemonLaunchArg } from '../../utils/runtimeMode';
import { SHARED_BROWSER_PARTITION } from '../../../../shared/constants/browserPartitions';
import { BROWSER_PAGE_DRAWN_CHANNEL, BROWSER_PAGE_PRINT_CHANNEL, BROWSER_PAGE_REOPENED_CHANNEL, BROWSER_PASSKEY_FAILED_CHANNEL, BROWSER_PRINT_KEY_CHANNEL, BROWSER_TAB_NOTICE_CHANNEL, type BrowserTabNotice, type StoppedSignIn } from '../../../../shared/types/browser';
import path from 'path';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { hardenWebviewPreferences, limitPagePermissions, openedFromSchema } from '../webviewPreferences';
import type { BrowserPanelState } from '../../../../shared/types/panels';
import { getPaneWebviewContextMap } from '../../core/runtime';
import type { PaneCommandRegistry } from '../../daemon/commandRegistry';
import type { BrowserHost } from '../../ipc/browser';
import { registerPage } from './browserPanelHost';
import { sendClientHints } from './clientHints';
import { syntheticInputInFlight } from './pageDriver';
import os from 'os';
import { mkdtemp, rm } from 'fs/promises';
import { paneScratchDirectory } from '../paneScratch';
import { panelManager } from '../panelManager';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { offerAppLink } from './appLinks';
import { routeWebviewPopups, type PopupTabRequest } from '../webviewPopups';

/** The renderer hears where an agent clicked, to draw its cursor on the tab. */
const BROWSER_AGENT_CURSOR_EVENT = 'browser-panel:agent-cursor';
/** The renderer hears which browser tabs to keep alive while hidden (agents hold them or screens watch them). */
const BROWSER_HELD_EVENT = 'browser-panel:held';
/** A call runs on a tab, so its page paints while hidden. */
const BROWSER_BUSY_EVENT = 'browser-panel:busy';
/** The window's renderer says whether it mounts this computer's held tabs (it shows this computer, not another). */
export const BROWSER_MOUNTS_CHANNEL = 'browser-panel:mounts-tabs';

/** What the window's renderer last said, until it loads a new document or goes. */
let report: { renderer: WebContents; mounts: boolean } | undefined;
/** Tells the window which tabs are held and which main hosts, once electronBrowserHost has run. */
let announceHeld: (() => void) | undefined;

/**
 * The window's renderer reports whether it mounts this computer's held tabs. It does while it shows
 * this computer; showing another one, it asks that computer for its tabs and never learns of this
 * computer's, so main loads their pages itself (#1961). A renderer that has not reported yet (the
 * app is starting, the window reloads) has said neither.
 */
export function reportWindowMounts(renderer: WebContents, mounts: boolean): void {
  // Only Pane's own window mounts tabs: never a page in a tab, or another window.
  if (renderer !== popupHost?.getMainWindow()?.webContents) return;
  if (report?.renderer !== renderer) {
    // A renderer that loads a new document, crashes or closes has said nothing until it reports again.
    const forget = () => {
      renderer.off('did-start-navigation', onNavigation);
      renderer.off('render-process-gone', forget);
      if (report?.renderer === renderer) report = undefined;
    };
    const onNavigation = (_details: Electron.Event, _url: string, isInPlace: boolean, isMainFrame: boolean) => { if (isMainFrame && !isInPlace) forget(); };
    renderer.on('did-start-navigation', onNavigation);
    renderer.on('render-process-gone', forget);
    renderer.once('destroyed', forget);
  }
  report = { renderer, mounts };
  // A renderer that just loaded has forgotten which tabs are held and which main hosts: tell it again.
  announceHeld?.();
}

/** Whether the window is one of the hidden ones a browser tab's page lives in, never an app window. */
export function isBrowserPageHost(window: BrowserWindow): boolean {
  for (const hosted of hostedPages.values()) if (hosted === window) return true;
  for (const popup of popupPages.values()) if (popup === window) return true;
  return false;
}

/** Pane's window closed where that quits the app: main hosts no more pages. */
let hostingEnded = false;

/**
 * Pane's window closed. Windows and Linux quit when the last window closes, and hidden windows
 * count, so the pages main hosts go with the window: they never keep Pane running with nothing to
 * show, which would also stop the next launch from opening a window. macOS keeps running without a
 * window, and a headless host never had one: both keep their pages.
 */
export function closeHostedPagesWithWindow(platform: NodeJS.Platform = process.platform): void {
  if (platform === 'darwin' || hasHeadlessDaemonLaunchArg()) return;
  hostingEnded = true;
  for (const window of [...hostedPages.values(), ...popupPages.values()]) if (!window.isDestroyed()) window.destroy();
  hostedPages.clear();
}

/** Pane has a window again (a test opens one after closing another): main may host pages again. */
export function resumeHostingPages(): void {
  hostingEnded = false;
}

/** Pane is quitting, so its windows close under their pages. */
let quitting = false;

/** Pane starts to quit, or the person cancelled it: a new tab whose window goes with Pane is still there next time. */
export function setBrowserTabsQuitting(value: boolean): void {
  quitting = value;
}

/** Browser tabs as this computer's main process has them: the panel store and the pages its window registered. */
export function electronBrowserHost(getMainWindow: () => BrowserWindow | null, commandRegistry: PaneCommandRegistry, sessions: Pick<NodeJS.EventEmitter, 'on'>): BrowserHost {
  popupHost = { getMainWindow, commandRegistry };
  void app.whenReady().then(() => {
    hearPages();
    sendClientHints(session.fromPartition(SHARED_BROWSER_PARTITION));
  });
  /** What setHeld last handed over, to tell the window again when main mounts a page itself. */
  let held: readonly string[] = [];
  let hadWindow = getMainWindow() !== null;
  const announce = () => {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(BROWSER_HELD_EVENT, { tabs: held.map(panelId => ({ panelId, sessionId: panelManager.getPanel(panelId)?.sessionId, painting: remotelyWatched.has(panelId), hosted: hostedPages.has(panelId) })) });
  };
  announceHeld = announce;
  // A sign-in popup's tab closed: its page goes with it.
  panelManager.onPanelDeleted(panelId => {
    const popup = popupPages.get(panelId);
    popupPages.delete(panelId);
    popupOpeners.delete(panelId);
    if (popup && !popup.isDestroyed()) popup.destroy();
  });
  return {
    tabs: (paneId) => panelManager.getPanelsBySessionAndType(paneId, 'browser'),
    tab: (panelId) => panelManager.getPanel(panelId),
    open: (paneId, url, callerPanelId) => {
      const customState: BrowserPanelState = { currentUrl: url, agentUse: 'used' };
      return panelManager.createPanel({
        sessionId: paneId,
        type: 'browser',
        title: new URL(url).host || url,
        initialState: { customState },
        metadata: { openPlacement: 'split', openedBy: callerPanelId ? { source: 'agent', panelId: callerPanelId } : { source: 'agent' } },
        // Brings the tab forward on clients showing this Pane; never raises or focuses the window.
        activate: true,
        announceActivation: true,
      });
    },
    close: async (tab) => {
      const deleted = decodeBoundary(await commandRegistry.invoke('panels:delete', [tab.id]), boundary.object({ success: boundary.boolean, error: boundary.optional(boundary.string) }));
      if (!deleted.success) throw new PaneError('ERR_BROWSER_TAB_CLOSE_FAILED', `Pane could not close the browser tab${deleted.error ? `: ${reasonOf(deleted.error)}` : ''}. The tab was kept.`, 'Close the tab in Pane, then try again.');
    },
    update: async (tab, state) => {
      const current = panelManager.getPanel(tab.id) ?? tab;
      await panelManager.updatePanel(tab.id, { state: { ...current.state, customState: state } });
    },
    page: (panelId) => newestPage(panelId),
    sizeHidden: (panelId, size) => {
      const window = hostedPages.get(panelId) ?? popupPages.get(panelId);
      if (!window || window.isDestroyed()) return;
      const { width, height } = size ?? HIDDEN_PAGE;
      // Asked for the size it has, the window does nothing, though its page may have missed it: go through another.
      const [hasWidth, hasHeight] = window.getContentSize();
      if (hasWidth === width && hasHeight === height) window.setContentSize(width, height + 1);
      window.setContentSize(width, height);
    },
    hasWindow: () => getMainWindow() !== null,
    windowMountsTabs: () => {
      const window = getMainWindow();
      if (!window || window.isDestroyed() || window.webContents.isCrashed()) return false;
      return report?.renderer === window.webContents ? report.mounts : undefined;
    },
    release: (panelId) => {
      const window = hostedPages.get(panelId);
      if (!window) return;
      hostedPages.delete(panelId);
      if (!window.isDestroyed()) window.destroy();
      announce();
    },
    hosts: (panelId) => { const window = hostedPages.get(panelId); return window !== undefined && !window.isDestroyed(); },
    mount: (tab) => {
      const page = hostPage(tab.id);
      // The window draws a page main hosts as a stream, and never mounts a second one.
      if (page) announce();
      return page;
    },
    shotsDirectory: async (paneId) => path.join(await paneScratchDirectory(paneId) ?? os.tmpdir(), 'browser-screenshots'),
    showCursor: (panelId, x, y) => getMainWindow()?.webContents.send(BROWSER_AGENT_CURSOR_EVENT, { panelId, x, y }),
    name: () => os.hostname().replace(/\.local$/i, ''),
    uploadsFor: async (page) => {
      const folder = await mkdtemp(path.join(os.tmpdir(), 'pane-browser-upload-'));
      // The page reads a chosen file when its form submits, so the copy stays until the page goes.
      page.once('destroyed', () => { void rm(folder, { recursive: true, force: true }); });
      return folder;
    },
    setBusy: (panelId, busy) => getMainWindow()?.webContents.send(BROWSER_BUSY_EVENT, { panelId, busy }),
    onGone: (listener) => {
      panelManager.onPanelDeleted(() => listener());
      sessions.on('session-deleted', () => listener());
    },
    setHeld: (tabIds, painting) => {
      remotelyWatched = new Set(painting);
      held = [...tabIds];
      const window = getMainWindow();
      if (!window) {
        // Nothing else can mount a page here, so every held tab's page is hosted.
        hadWindow = false;
        releaseHostedExcept(tabIds);
        for (const panelId of tabIds) hostPage(panelId);
        return;
      }
      // The window is back: its tabs hold the pages again, so the hidden windows go (each page reloads once).
      // A page main hosted while the window was there stays until its hold ends.
      releaseHostedExcept(hadWindow ? tabIds : []);
      hadWindow = true;
      // While another device streams a tab, the window keeps painting even when minimized or covered.
      window.webContents.setBackgroundThrottling(remotelyWatched.size === 0);
      announce();
    },
    onDownload: (listener) => {
      void app.whenReady().then(() => {
        session.fromPartition(SHARED_BROWSER_PARTITION).on('will-download', (_event, item, contents) => listener({
          pageId: contents.id,
          tabId: getPaneWebviewContextMap().get(contents.id)?.panelId,
          filename: item.getFilename(),
          saveAs: (file) => item.setSavePath(file),
          finished: new Promise(resolve => item.once('done', (_done, state) => resolve(state === 'completed'))),
        }));
      });
    },
    personDownloads: () => app.getPath('downloads'),
    agentDownloads: async (paneId) => path.join(await paneScratchDirectory(paneId) ?? os.tmpdir(), 'browser-downloads'),
    onSignInRefused: (listener) => {
      signInListeners.add(listener);
    },
    showLogin: (panelId, login) => {
      const notice: BrowserTabNotice = { kind: 'login', ...login };
      getMainWindow()?.webContents.send(BROWSER_TAB_NOTICE_CHANNEL, { panelId, notice });
    },
    openerTab: (panelId) => popupOpeners.get(panelId),
    showDownload: (panelId, file, agent) => {
      const notice: BrowserTabNotice = { kind: 'downloaded', name: path.basename(file), file };
      if (agent) notice.agent = agent;
      getMainWindow()?.webContents.send(BROWSER_TAB_NOTICE_CHANNEL, { panelId, notice });
    },
  };
}

/** A remounted tab registers a new page id and the old ones stay mapped, so the newest live one wins. */
function newestPage(panelId: string): Electron.WebContents | undefined {
  // A page main hosts is the tab's page for as long as it lives, whatever the window mounts meanwhile.
  const hosted = hostedPages.get(panelId);
  if (hosted && !hosted.isDestroyed()) return hosted.webContents;
  let newest: Electron.WebContents | undefined;
  for (const [id, context] of getPaneWebviewContextMap()) {
    if (context.panelId !== panelId) continue;
    const contents = webContents.fromId(id);
    // Only a browser tab's own page (a tab's webview, or a sign-in popup's hidden window): never
    // another kind of WebContents that reused a mapped id.
    if (!contents || contents.isDestroyed()) continue;
    if (contents.getType() !== 'webview' && popupPages.get(panelId)?.webContents !== contents) continue;
    if (!newest || contents.id > newest.id) newest = contents;
  }
  return newest;
}

/** A hidden page's size while no screen on another device controls it. */
const HIDDEN_PAGE = { width: 1280, height: 800 };

/**
 * Pages main hosts itself, by tab: each in a hidden window, in the shared sign-in store. Main hosts
 * a held tab's page whenever the window's renderer doesn't mount it: there is no window, the window
 * shows another computer, or its renderer did not mount the page in time (#1961). A hosted page
 * lives until the tab's hold ends, and never depends on what the window does.
 */
const hostedPages = new Map<string, BrowserWindow>();

/** Sign-in popups that became tabs, by tab: each one's hidden window, still linked to its opener. */
const popupPages = new Map<string, BrowserWindow>();
/** The pages of new tabs, which every screen draws as a picture, so their menus open inside them (drawnPickers.ts). */
const newTabPages = new WeakSet<WebContents>();

/** The tab each sign-in popup's tab came from, for as long as both are linked. */
const popupOpeners = new Map<string, string>();

/** Tabs another device watches now (setHeld's `painting`): their sign-in popups become tabs. */
let remotelyWatched = new Set<string>();

/** What popup tabs need from the host, once electronBrowserHost has run. */
let popupHost: { getMainWindow: () => BrowserWindow | null; commandRegistry: PaneCommandRegistry } | undefined;

type SignInListener = (panelId: string, signIn: StoppedSignIn) => void;
const signInListeners = new Set<SignInListener>();

/**
 * A tab stopped a sign-in, or its site refused the page: the tab in this window says so, and so
 * does every screen streaming it (browser:view), each offering its own browser.
 */
export function refuseSignIn(panelId: string, site: string, url: string, why?: 'passkey' | 'blocked'): void {
  // The line offers a web page in another browser; a tab on any other page stops without one.
  if (!/^https?:\/\//i.test(url)) return;
  const signIn: StoppedSignIn = { site, url };
  if (why) signIn[why] = true;
  const notice: BrowserTabNotice = { kind: 'sign-in', ...signIn };
  popupHost?.getMainWindow()?.webContents.send(BROWSER_TAB_NOTICE_CHANNEL, { panelId, notice });
  for (const listener of signInListeners) listener(panelId, signIn);
}

/** Pastes this computer's clipboard into a tab drawn as a picture, for the person at this window. */
export function pasteInTab(panelId: string): void {
  newestPage(panelId)?.paste();
}

/** The print dialog's Cancel, in Electron's words. */
const PRINT_CANCELLED = 'Print job canceled';

/** Opens this computer's print dialog for a page, and settles once the person printed or cancelled. */
function print(page: WebContents): Promise<void> {
  return new Promise((resolve, reject) => {
    page.print({}, (printed, reason) => {
      if (printed || reason === PRINT_CANCELLED) resolve();
      else reject(new PaneError('ERR_BROWSER_PRINT_FAILED', `This page didn't print: ${reason || 'the system gave no reason'}.`, 'Check that this computer has a printer set up, then print again.'));
    });
  });
}

/** Prints the page a tab shows on this computer. */
export async function printTab(panelId: string): Promise<void> {
  const page = newestPage(panelId);
  if (!page) throw new PaneError('ERR_BROWSER_NOT_SHOWING', 'This tab has no page on this computer yet, so nothing printed.', 'Wait for the page to load, then print again.');
  await print(page);
}

/** The person pressed the print key in a page: its tab prints it and shows what went wrong. A popup's own window has no tab. */
export function printKeyPressed(page: WebContents): void {
  const tab = getPaneWebviewContextMap().get(page.id);
  if (tab) popupHost?.getMainWindow()?.webContents.send(BROWSER_PRINT_KEY_CHANNEL, { panelId: tab.panelId });
  else void print(page).catch(error => console.warn('[browser] A popup did not print:', error));
}

/**
 * Hears what Pane's code in the pages of the browser tabs' store says (browserPagePreload.ts).
 *
 * Every page in the browser tabs' store fails passkey prompts fast (browserPagePreload.ts), and the
 * tab says so. A sign-in popup's window has no line of its own, so its opener's tab says it. Either
 * way the line offers the opener's page, since the popup's own needs its opener.
 */
function hearPages(): void {
  session.fromPartition(SHARED_BROWSER_PARTITION).registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, '..', '..', 'browserPagePreload.js') });
  ipcMain.on(BROWSER_PASSKEY_FAILED_CHANNEL, ({ sender }) => {
    const opener = sender.opener ? webContents.fromFrame(sender.opener) : undefined;
    const tabs = getPaneWebviewContextMap();
    const tab = tabs.get(sender.id) ?? (opener && tabs.get(opener.id));
    const url = (opener ?? sender).getURL();
    if (tab) refuseSignIn(tab.panelId, hostOf(url), url, 'passkey');
  });
  ipcMain.on(BROWSER_PAGE_PRINT_CHANNEL, ({ sender }) => {
    // An agent's keys, and those from another screen, open no dialog on this one.
    if (!syntheticInputInFlight(sender.id)) printKeyPressed(sender);
  });
  // A click that opens a window by a name a tab has reuses that tab, which comes forward as in Chrome.
  ipcMain.on(BROWSER_PAGE_REOPENED_CHANNEL, ({ sender }, name: string) => {
    const opener = getPaneWebviewContextMap().get(sender.id)?.panelId;
    for (const [panelId, window] of popupPages) {
      const panel = panelManager.getPanel(panelId);
      if (!panel || popupOpeners.get(panelId) !== opener || window.isDestroyed() || window.webContents.mainFrame.name !== name) continue;
      void panelManager.setActivePanel(panel.sessionId, panelId, 'split').catch(() => undefined);
    }
  });
  ipcMain.handle(BROWSER_PAGE_DRAWN_CHANNEL, ({ sender }) => newTabPages.has(sender));
}

/**
 * How a page `opener` opened becomes a tab beside it: always where Chrome opens a tab, and for a
 * sign-in popup when nobody would see a window on this computer (another device watches the opener,
 * or there is no window). Else undefined, also for a tab of another computer this window shows: its
 * tabs live there, and the page (with any form data) stays here, in a window.
 */
export function popupTabFor(opener: { panelId: string }, asTab: boolean): ((request: PopupTabRequest) => WebContents) | undefined {
  if (!popupHost) return undefined;
  if (asTab) return panelManager.getPanel(opener.panelId) ? openPopupTab : undefined;
  return remotelyWatched.has(opener.panelId) || !popupHost.getMainWindow() ? openPopupTab : undefined;
}

/**
 * Opens a sign-in popup, or a new tab that needs the page Chromium made for it, as a tab beside its
 * opener. That page lives in a hidden window here, so it keeps its opener and any form data it was
 * sent; every screen streams it. The tab closes when the page closes itself, a sign-in popup's also
 * when its opener goes. Only its address is saved: after a restart the tab loads that, without the form.
 */
function openPopupTab({ url, options, opener, openerUrl, asTab, openedBy }: PopupTabRequest): WebContents {
  const webPreferences = { ...options.webPreferences };
  hardenWebviewPreferences(webPreferences);
  const window = new BrowserWindow({
    ...options,
    show: false,
    useContentSize: true,
    width: options.width ?? HIDDEN_PAGE.width,
    height: options.height ?? HIDDEN_PAGE.height,
    paintWhenInitiallyHidden: true,
    webPreferences,
  });
  const page = window.webContents;
  if (asTab) newTabPages.add(page);
  // Until it has a tab, what the page does (a download, a window of its own) belongs to its opener's.
  registerPage(page, opener);
  let tabId: string | undefined;
  const closeTab = () => {
    if (!tabId || (asTab && quitting)) return;
    popupPages.delete(tabId);
    // Every screen goes back to the opener, where the sign-in reported back (or its line shows).
    void popupHost?.commandRegistry.invoke('panels:delete', [tabId])
      .then(() => panelManager.getPanel(opener.panelId) && panelManager.setActivePanel(opener.sessionId, opener.panelId))
      .catch(() => undefined);
  };
  window.once('closed', closeTab);
  routeHiddenPage(page, asTab ? {} : {
    // A sign-in the popup reaches that refuses apps closes the popup; its opener says so, offering
    // the opener's page, since the popup's own page needs its opener.
    refuseSignIn: ({ site }) => {
      refuseSignIn(opener.panelId, site, openerUrl);
      if (!window.isDestroyed()) window.close();
    },
  });
  let title = asTab ? 'New tab' : 'Sign in';
  try { title = new URL(url).host || title; } catch { /* about:blank until its opener navigates it */ }
  const customState: BrowserPanelState = { currentUrl: url, signInPopup: true };
  void panelManager.createPanel({
    sessionId: opener.sessionId,
    type: 'browser',
    title,
    initialState: { customState },
    metadata: { openPlacement: 'split', ...(openedBy && { openedBy }) },
    // Brings the tab forward on every screen showing this Pane, where the person signs in.
    activate: true,
    announceActivation: true,
  }).then(panel => {
    tabId = panel.id;
    if (window.isDestroyed()) {
      closeTab();
      return;
    }
    popupPages.set(panel.id, window);
    popupOpeners.set(panel.id, opener.panelId);
    registerPage(page, { panelId: panel.id, sessionId: opener.sessionId });
    rememberUrl(page, panel.id);
    // The page may have moved on (a blank tab its opener filled in) before the tab was there to remember it.
    saveUrl(panel.id, page.getURL());
  }).catch(error => {
    console.warn('[browser] A sign-in popup could not open as a tab:', error);
    if (!window.isDestroyed()) window.destroy();
  });
  return page;
}

/** The tab remembers where its page went, as a tab in a window does, so waking it returns there. */
function rememberUrl(page: WebContents, panelId: string): void {
  page.on('did-navigate', (_event, pageUrl) => saveUrl(panelId, pageUrl));
}

function saveUrl(panelId: string, pageUrl: string): void {
  const current = panelManager.getPanel(panelId);
  if (!current) return;
  void panelManager.updatePanel(panelId, { state: { ...current.state, customState: { ...decodeOptionalBoundary(current.state.customState, boundary.jsonObject), currentUrl: pageUrl, openedFrom: undefined } } }).catch(() => undefined);
}

/**
 * A hidden page's popups and navigations. It hands nothing to this computer itself: no system
 * browser, no pane:// link, and an app (zoommtg:, slack:) only once the person says Open in its tab. Its sign-in popups and new-tab
 * links open as tabs beside it, which the screens watching it stream.
 */
function routeHiddenPage(page: WebContents, overrides: Partial<Pick<Parameters<typeof routeWebviewPopups>[1], 'refuseSignIn'>> = {}): void {
  routeWebviewPopups(page, {
    contextOf: id => getPaneWebviewContextMap().get(id),
    openBrowserTab: ({ url, referrer, sourceSessionId, openedBy }) => {
      const customState: BrowserPanelState = { currentUrl: url, isPopup: true, openedFrom: { ...referrer, to: url } };
      void panelManager.createPanel({ sessionId: sourceSessionId, type: 'browser', title: hostOf(url), initialState: { customState }, metadata: { openPlacement: 'split', ...(openedBy && { openedBy }) }, activate: true, announceActivation: true })
        .catch(error => console.warn('[browser] A hidden page\'s new tab did not open:', error));
    },
    openExternal: url => console.warn(`[browser] A hidden page asked to open ${url} outside Pane; nobody is here to see it.`),
    openPaneLink: () => console.warn('[browser] Ignored a pane:// link from a hidden page'),
    offerApp: ({ url, panelId }) => offerApp(url, panelId),
    refuseSignIn: overrides.refuseSignIn ?? (({ url, site, panelId, blocked }) => { if (panelId) refuseSignIn(panelId, site, url, blocked && 'blocked'); }),
    popupTab: () => openPopupTab,
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** The tab in this window asks the person before the OS opens the app; other screens watching it can't answer. */
function offerApp(url: string, panelId: string): void {
  offerAppLink(url, panelId, (tab, notice) => popupHost?.getMainWindow()?.webContents.send(BROWSER_TAB_NOTICE_CHANNEL, { panelId: tab, notice }));
}

/** A hidden page's popups open as tabs (routeHiddenPage), and an app it asks for waits for the person, as in a window's tab. */
function guardHeadlessPage(contents: Electron.WebContents): void {
  routeHiddenPage(contents);
  limitPagePermissions(session.fromPartition(SHARED_BROWSER_PARTITION), (url, page) => {
    const context = page && getPaneWebviewContextMap().get(page.id);
    if (context) offerApp(url, context.panelId);
  });
}

/** Closes the hosted pages of tabs that are no longer held: the tab sleeps, and reloads from its URL on next use. */
function releaseHostedExcept(tabIds: readonly string[]): void {
  const wanted = new Set(tabIds);
  for (const [panelId, window] of hostedPages) {
    if (wanted.has(panelId)) continue;
    hostedPages.delete(panelId);
    if (!window.isDestroyed()) window.destroy();
  }
}

/**
 * The page main hosts for a tab, mounted now if it has none: a hidden window that is never shown,
 * focused or brought forward, so it loads and runs the same whether Pane's window is minimized,
 * covered, on a locked screen, showing another computer, or absent. Undefined when the tab is gone.
 */
function hostPage(panelId: string): WebContents | undefined {
  if (hostingEnded) return undefined;
  // A sign-in popup's tab already has its page, linked to its opener.
  const existing = hostedPages.get(panelId) ?? popupPages.get(panelId);
  if (existing && !existing.isDestroyed()) return existing.webContents;
  const panel = panelManager.getPanel(panelId);
  if (!panel) return undefined;
  const state = decodeOptionalBoundary(panel.state.customState, boundary.object({ currentUrl: boundary.optional(boundary.string), pageSize: boundary.optional(boundary.object({ width: boundary.number, height: boundary.number })), openedFrom: boundary.optional(openedFromSchema) }));
  const webPreferences = { partition: SHARED_BROWSER_PARTITION };
  hardenWebviewPreferences(webPreferences);
  const size = state?.pageSize ?? HIDDEN_PAGE;
  // Hidden from the start, and for good. It paints all the same, or a capture gets no picture on
  // macOS; the tools wake it for a call and stop it when idle (PageDriver.setAwake).
  const window = new BrowserWindow({ show: false, useContentSize: true, width: size.width, height: size.height, paintWhenInitiallyHidden: true, webPreferences });
  guardHeadlessPage(window.webContents);
  hostedPages.set(panelId, window);
  registerPage(window.webContents, { panelId, sessionId: panel.sessionId });
  window.webContents.once('destroyed', () => {
    if (hostedPages.get(panelId) !== window) return;
    hostedPages.delete(panelId);
    // The window may mount the tab's own view again.
    announceHeld?.();
  });
  // A page whose process died is gone for good: the next call on the tab loads a new one.
  window.webContents.once('render-process-gone', () => { if (!window.isDestroyed()) window.destroy(); });
  rememberUrl(window.webContents, panelId);
  // A tab with no address yet has an empty page, as it does in the window.
  const url = state?.currentUrl || 'about:blank';
  const httpReferrer = state?.openedFrom?.to === url ? state.openedFrom : undefined;
  void window.loadURL(url, httpReferrer && { httpReferrer }).catch(error => console.warn(`[browser] A held tab's hidden page did not load ${url}:`, error));
  return window.webContents;
}
