import { BrowserDownload } from '../../documents/DownloadButton';
import React, { useState, useRef, useEffect, useCallback, useMemo, useReducer } from 'react';
import { ArrowLeft, ArrowRight, RotateCw, Loader2, ChevronDown, Copy, Check, FileCode, ExternalLink, Radio } from 'lucide-react';
import type { ToolPanel, BrowserPanelState } from '../../../../../shared/types/panels';
import { cn } from '../../../utils/cn';
import { panelApi } from '../../../services/panelApi';
import { usePanelStore } from '../../../stores/panelStore';
import { useResizable } from '../../../hooks/useResizable';
import { normalizeUrl, WEBVIEW_ALLOW_POPUPS, webviewPartition } from './browserUrl';
import { BROWSER_NAVIGATE_EVENT, browserPageFor, browserPagePhase, browserPageReducer, isSavedUrlRequest, navigateRequestAction, saveAnswered, worktreeFileOf, type BrowserNavigateRequest, type PendingSaves } from './browserNavigation';
import { useSessionStore } from '../../../stores/sessionStore';
import { openFileInEditor } from '../../../services/openFileInEditor';
import { hasFileProtocol, localTargetOf, loopbackPortOf, remapLoopbackPort, type LocalTarget } from '../../../../../shared/utils/browserUrl';
import type { ZoomStep } from '../../../../../shared/utils/zoomSteps';
import { useListeningPorts } from '../../../hooks/useListeningPorts';
import { useConfigStore } from '../../../stores/configStore';
import { useRemoteRuntimeState } from '../../../hooks/useRemoteRuntimeState';
import { Dropdown } from '../../ui/Dropdown';
import { Bone, Skeleton, SkeletonSwap, LoadingStatus } from '../../ui/Skeleton';
import { PortsList } from './PortsList';
import { RefusedFilesNotice, type FileRefusal } from './RefusedFilesNotice';
import { TabNotices, type ShownTabNotice } from './TabNotices';
import { BROWSER_TAB_NOTICE_CHANNEL, BROWSER_PAGE_ZOOM_CHANNEL, BROWSER_VIEW_LIVE_CHANNEL, type BrowserTabNotice } from '../../../../../shared/types/browser';
import { FindBar } from '../../find/FindBar';
import { usePanelFind } from '../../find/usePanelFind';
import { closeFind, getFindBar, reportFindResult, setFindQuery, useFindBar } from '../../find/findController';
import { createBrowserFindAdapter } from './browserFind';
import { AgentOverlay } from './AgentDriving';
import { BrowserZoomControls, useBrowserZoomKeys } from './BrowserZoom';
import { ExpandButton } from '../../expand/ExpandButton';
import { registerExpandTarget } from '../../expand/expandTargets';
import { useGuestEscape } from '../../expand/guestEscape';
import { browserExpandId } from '../../../stores/expandedTabStore';

const COPIED_FEEDBACK_MS = 1500;

/** Where main draws the DevTools view: the placeholder's box in device pixels. */
function devToolsBounds(placeholder: HTMLElement) {
  const rect = placeholder.getBoundingClientRect();
  const scaleFactor = window.devicePixelRatio || 1;
  return {
    x: Math.round(rect.x * scaleFactor),
    y: Math.round(rect.y * scaleFactor),
    width: Math.round(rect.width * scaleFactor),
    height: Math.round(rect.height * scaleFactor),
  };
}
/** The most notices a tab shows at once; older ones drop off. */
const MAX_NOTICES = 3;

interface BrowserPanelProps {
  panel: ToolPanel;
  isActive: boolean;
  /** This desktop's own copy of another computer's page an agent used: switch to the host's live page. */
  onViewLive?: () => void;
}

const BrowserPanel: React.FC<BrowserPanelProps> = ({ panel, isActive, onViewLive }) => {
  // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
  const currentUrlFromPanelState = (panel.state.customState as BrowserPanelState | undefined)?.currentUrl;
  const [inputUrl, setInputUrl] = useState(currentUrlFromPanelState ?? '');
  const [isLoading, setIsLoading] = useState(false);
  // A host's file page is copied over the relay first, so a click can take seconds; further clicks wait for it.
  const [openingExternally, setOpeningExternally] = useState(false);
  const [urlError, setUrlError] = useState('');
  const [refusals, setRefusals] = useState<FileRefusal[]>([]);
  const [notices, setNotices] = useState<ShownTabNotice[]>([]);
  // Pages whose sign-in line the person dismissed or used: a repeat refusal stays quiet until the page loads again.
  const signInsHandledRef = useRef(new Set<string>());
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  const [fileSession, setFileSession] = useState<{ panelId: string; partition: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const [portsMenuOpen, setPortsMenuOpen] = useState(false);
  // The active tab shows the ports: the Ports count, and the list when no page is open or in the Ports menu.
  const ports = useListeningPorts({ onScreen: isActive, listed: isActive && (!currentUrlFromPanelState || portsMenuOpen) });
  // Null until the config loads: until then this desktop may be remote.
  const remoteMode = useConfigStore((state) => (state.config ? state.config.remoteDaemon?.client.mode === 'remote' : null));
  const isRemoteMode = remoteMode === true;
  const remoteModeRef = useRef(isRemoteMode);
  useEffect(() => { remoteModeRef.current = isRemoteMode; }, [isRemoteMode]);
  const remoteRuntime = useRemoteRuntimeState();
  const viewingRemoteHost = remoteRuntime.connectionState.mode === 'remote';
  // Ports open on this computer's localhost, so only once local mode is confirmed; a remote
  // desktop opens only the ports tunnelled to it (PortsList checks `localPort`).
  const onHost = remoteRuntime.connectionKnown && !viewingRemoteHost;
  // Panel state keeps the host's own URLs (http://localhost:5173/...). A remote desktop reaches a
  // forwarded host port through its tunnel, sometimes on another local port, so it maps on load
  // and maps navigation back before saving.
  const localToHost = useMemo(
    () => new Map((ports?.ports ?? []).flatMap(port => (port.localPort === undefined ? [] : [[port.localPort, port.port] as const]))),
    [ports],
  );
  // Where this desktop loads a host URL. A remote desktop never loads its own service in the
  // host's place: it waits for the Ports list, or shows the port as unreachable.
  // A host switch remounts its panels, so `ports` never holds another host's list here.
  const targetOf = useCallback((hostUrl: string): LocalTarget => {
    if (remoteMode === false) return { kind: 'load', url: hostUrl };
    if (remoteMode === null && loopbackPortOf(hostUrl) !== null) return { kind: 'waiting' };
    return localTargetOf(hostUrl, remoteMode ? ports : null);
  }, [remoteMode, ports]);
  const toHostUrl = useCallback((localUrl: string) => remapLoopbackPort(localUrl, localToHost), [localToHost]);
  const toHostUrlRef = useRef(toHostUrl);
  // Navigation reads the current mapping without depending on it: a ports or
  // remote-mode update recomputes where a URL loads but never navigates the tab.
  const targetOfRef = useRef(targetOf);
  useEffect(() => {
    toHostUrlRef.current = toHostUrl;
    targetOfRef.current = targetOf;
  }, [toHostUrl, targetOf]);
  // The tab starts on its saved page.
  const [page, dispatchPage] = useReducer(browserPageReducer, undefined, () => browserPageFor(currentUrlFromPanelState ?? '', targetOf(currentUrlFromPanelState ?? '')));
  const url = page.url;
  const target = targetOf(url);
  useEffect(() => {
    dispatchPage({ type: 'target', target: targetOf(url) });
  }, [url, targetOf]);
  const tunnelHost = isRemoteMode && target.kind === 'load' && loopbackPortOf(url) !== null && !ports?.unsupportedHost
    ? ports?.host
    : undefined;
  const isFileUrl = hasFileProtocol(url);
  const isHostFileUrl = hasFileProtocol(currentUrlFromPanelState);
  const phase = browserPagePhase(page, target, { needed: isFileUrl || isHostFileUrl, prepared: fileSession?.panelId === panel.id });
  // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
  const reopenedAt = (panel.state.customState as BrowserPanelState | undefined)?.reopenedAt;
  // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
  const driver = (panel.state.customState as BrowserPanelState | undefined)?.driver;
  // Only the computer that runs the page gives its view a screen's size; another desktop's copy fills its tab.
  // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
  const pageSize = onHost ? (panel.state.customState as BrowserPanelState | undefined)?.pageSize : undefined;

  const webviewRef = useRef<Electron.WebviewTag>(null);
  // The mounted <webview>, as state so its listeners attach whenever it mounts:
  // SkeletonSwap can mount it from its own timer, without a render of this panel.
  const [webview, setWebview] = useState<Electron.WebviewTag | null>(null);
  // The page's webContents id, for IPC about it. Also state, so docked DevTools follow a remounted webview.
  // Null while no <webview> is mounted: the id of a page that unloaded names nothing in main.
  const pageWcIdRef = useRef<number | null>(null);
  const [pageWcId, setPageWcId] = useState<number | null>(null);
  const attachWebview = useCallback((element: Electron.WebviewTag | null) => {
    webviewRef.current = element;
    setWebview(element);
    if (!element) {
      pageWcIdRef.current = null;
      setPageWcId(null);
    }
  }, []);
  const devToolsPlaceholderRef = useRef<HTMLDivElement>(null);
  // Expand to fill the main content (T-161): BrowserLayer draws this tab's page element over it.
  const expandId = browserExpandId(panel.id);
  useEffect(() => registerExpandTarget(expandId, {
    root: () => document.querySelector(`[data-browser-page="${CSS.escape(panel.id)}"]`),
    slot: () => document.querySelector(`[data-browser-slot="${CSS.escape(panel.id)}"]`),
  }), [expandId, panel.id]);
  useGuestEscape(webview, expandId);
  // While a screen on another device controls the page's size, the page's own view takes that size
  // (so frames streamed to it are exactly the page) and shows here scaled to fit, letterboxed.
  const [pageArea, setPageArea] = useState<{ width: number; height: number } | null>(null);
  // The tab's page area, whose size never depends on the webview's (the webview's own parent shrinks with it).
  const pageAreaRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const area = pageAreaRef.current;
    if (!area || !pageSize) return;
    const measure = () => setPageArea({ width: area.clientWidth, height: area.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, [webview, pageSize]);
  const webviewStyle = useMemo((): React.CSSProperties => {
    if (!pageSize || !pageArea) return { display: 'inline-flex' };
    const scale = Math.min(1, pageArea.width / pageSize.width, pageArea.height / pageSize.height);
    const shown = { width: pageSize.width * scale, height: pageSize.height * scale };
    return {
      display: 'inline-flex',
      flex: '0 0 auto',
      width: pageSize.width,
      height: pageSize.height,
      transform: `scale(${scale})`,
      transformOrigin: '0 0',
      // The element keeps its full size in layout; these margins make it take only the scaled box, centred.
      marginLeft: (pageArea.width - shown.width) / 2,
      marginTop: (pageArea.height - shown.height) / 2,
      marginRight: (pageArea.width - shown.width) / 2 - (pageSize.width - shown.width),
      marginBottom: -(pageSize.height - shown.height),
    };
  }, [pageSize, pageArea]);
  const persistTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const panelIdRef = useRef(panel.id);
  const remoteFileRef = useRef<boolean | null>(null);
  // The host URL of the page the guest is showing, from its last navigation.
  const lastNavigationUrlRef = useRef(currentUrlFromPanelState);
  const [shownUrl, setShownUrl] = useState(currentUrlFromPanelState);
  const worktreePath = useSessionStore((state) => state.sessions.find(session => session.id === panel.sessionId)?.worktreePath);
  const sourceFile = worktreeFileOf(shownUrl, worktreePath);
  const sourceUrlRef = useRef(currentUrlFromPanelState ?? '');
  // A URL this tab asked the guest to load whose navigation hasn't landed yet.
  const pendingLoadRef = useRef<string | null>(null);
  // Pages this tab saved whose panel update hasn't come back yet.
  const pendingSavesRef = useRef<PendingSaves>(new Map());
  const savesSentRef = useRef(0);
  const savedUrlRef = useRef(currentUrlFromPanelState);
  useEffect(() => {
    savedUrlRef.current = currentUrlFromPanelState;
  }, [currentUrlFromPanelState]);

  // Ask main before mounting a file webview: remote host paths must never be
  // loaded from this computer, even briefly while connection state is fetched.
  useEffect(() => {
    if (!isFileUrl && !isHostFileUrl) {
      // A host-authored HTTP panel uses the shared login store and ordinary writes.
      // Client-only links away from a file keep the host's file entry grant.
      remoteFileRef.current = false;
      setFileSession(null);
      return;
    }
    remoteFileRef.current = null;
    clearTimeout(persistTimeoutRef.current);
    let cancelled = false;
    void window.electronAPI.invoke('browser-panel:prepare-file', panel.id).then(
      (result: { partition: string | null }) => {
        if (cancelled) return;
        remoteFileRef.current = result.partition !== null;
        setFileSession({ panelId: panel.id, partition: result.partition });
      },
      () => { if (!cancelled) setUrlError('Unable to prepare this file. Check the host connection and try again.'); },
    );
    return () => { cancelled = true; };
  }, [panel.id, isFileUrl, isHostFileUrl]);

  // Pane find (Cmd/Ctrl+F). The root holds both the URL bar and the page, so
  // Cmd+F from either routes here. findInPage only works after dom-ready.
  const findRootRef = useRef<HTMLDivElement>(null);
  const webviewReadyRef = useRef(false);
  const hasPageRef = useRef(false);
  useEffect(() => {
    hasPageRef.current = url !== '';
  }, [url]);
  const findAdapter = useMemo(() => createBrowserFindAdapter({
    getWebview: () => webviewRef.current,
    isReady: () => webviewReadyRef.current,
    hasPage: () => hasPageRef.current,
    report: result => reportFindResult(panel.id, result),
    findInputHasFocus: () => document.activeElement instanceof HTMLElement && document.activeElement.dataset.findInput === panel.id,
    focusFindInput: () => document.querySelector<HTMLInputElement>(`[data-find-input="${CSS.escape(panel.id)}"]`)?.focus(),
  }), [panel.id]);
  usePanelFind(panel.id, findRootRef, findAdapter);
  // The page's zoom as main last said it; a page that mounts anew starts at 100%.
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    setZoom(1);
    const handler = (event: Event) => {
      // SAFETY: preload dispatches this event with main's payload.
      const detail = (event as CustomEvent<{ panelId: string; zoom: number }>).detail;
      if (detail.panelId === panel.id) setZoom(detail.zoom);
    };
    window.addEventListener(BROWSER_PAGE_ZOOM_CHANNEL, handler);
    return () => window.removeEventListener(BROWSER_PAGE_ZOOM_CHANNEL, handler);
  }, [panel.id, webview]);
  const zoomUnavailable = pageWcId === null ? '' : pageSize?.mobile ? 'A phone controls this page. Click the page to zoom it here.' : undefined;
  const zoomPage = useCallback((step: ZoomStep) => {
    if (pageWcId === null) return;
    void window.electronAPI.invoke('browser-panel:zoom', pageWcId, step).then((result: { success: boolean; error?: string }) => {
      if (!result.success) setUrlError(`Unable to zoom this page: ${result.error ?? 'it did not answer'}`);
    });
  }, [pageWcId]);
  useBrowserZoomKeys(findRootRef, panel.id, zoomPage);
  const findOpen = useFindBar(panel.id).open;
  // Main forwards Escape from the page only while this tab's bar is open.
  const syncFindActive = useCallback((open: boolean) => {
    const wcId = pageWcIdRef.current;
    if (wcId !== null) void window.electronAPI?.invoke('browser-panel:set-find-active', wcId, open);
  }, []);
  useEffect(() => {
    syncFindActive(findOpen);
  }, [findOpen, syncFindActive]);
  useEffect(() => () => syncFindActive(false), [syncFindActive]);
  // A new page (or a remounted guest) gets the open search run again, so the
  // count is this page's and no stale highlight remains.
  const rerunOpenFind = useCallback(() => {
    const bar = getFindBar(panel.id);
    if (bar.open && bar.query && !bar.noText) setFindQuery(panel.id, bar.query);
  }, [panel.id]);
  // Escape pressed in the page (main sends it only while this bar is open).
  useEffect(() => {
    const handler = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail?.panelId !== panel.id) return;
      closeFind(panel.id);
    };
    window.addEventListener('browser-panel:find-escape', handler);
    return () => window.removeEventListener('browser-panel:find-escape', handler);
  }, [panel.id]);
  // The page whose DevTools view main draws for this tab, if any.
  const devToolsPageRef = useRef<number | null>(null);

  const addPanel = usePanelStore((state) => state.addPanel);
  const setActivePanelInStore = usePanelStore((state) => state.setActivePanel);

  // Resizable DevTools column
  const { width: devToolsWidth, startResize: startDevToolsResize } = useResizable({
    defaultWidth: 400,
    minWidth: 200,
    maxWidth: 800,
    storageKey: 'pane-browser-devtools-width',
    side: 'right',
  });

  // Cleanup persist timeout on unmount
  useEffect(() => {
    return () => clearTimeout(persistTimeoutRef.current);
  }, []);

  // Close DevTools WebContentsView when component unmounts
  useEffect(() => {
    return () => {
      if (devToolsPageRef.current !== null) {
        window.electronAPI?.invoke('browser-panel:close-devtools', devToolsPageRef.current);
      }
    };
  }, []);

  const persistState = useCallback((newUrl: string) => {
    clearTimeout(persistTimeoutRef.current);
    // Browsing a remote bundle is client-local. Keep the host's entry URL as
    // the access boundary instead of replacing it with a link/directory URL.
    if (remoteFileRef.current !== false) return;
    persistTimeoutRef.current = setTimeout(() => {
      const changesSavedUrl = newUrl !== savedUrlRef.current;
      const save = window.electron?.invoke('panels:update', panelIdRef.current, {
        state: { customState: { currentUrl: newUrl } }
      });
      if (!changesSavedUrl) return;
      const sent = ++savesSentRef.current;
      pendingSavesRef.current.set(sent, { url: newUrl });
      void Promise.resolve(save).then(
        (result: { success?: boolean } | undefined) => saveAnswered(pendingSavesRef.current, sent, result?.success === true, Date.now()),
        () => saveAnswered(pendingSavesRef.current, sent, false, Date.now()),
      );
    }, 2000);
  }, []);

  const navigateTo = useCallback((rawUrl: string) => {
    const normalized = normalizeUrl(rawUrl);
    let parsed: URL | null = null;
    try {
      parsed = new URL(normalized);
    } catch {
      parsed = null;
    }
    if (!parsed || !['http:', 'https:', 'file:'].includes(parsed.protocol)) {
      setUrlError('Enter a valid http, https, or file URL');
      return;
    }
    setUrlError('');
    setIsLoading(true);
    const webview = webviewRef.current;
    if (webview && sourceUrlRef.current === normalized && lastNavigationUrlRef.current !== normalized && pendingLoadRef.current !== normalized) {
      // Following a link changes the guest URL without changing its src attribute.
      // An explicit return to that src still needs a navigation request.
      try {
        const normalizedTarget = targetOfRef.current(normalized);
        if (normalizedTarget.kind === 'load') {
          void webview.loadURL(normalizedTarget.url).catch(() => setUrlError('Unable to load this page'));
        }
      } catch {
        // Before dom-ready, the initial src load is already targeting this URL.
      }
    }
    if (lastNavigationUrlRef.current !== normalized) pendingLoadRef.current = normalized;
    sourceUrlRef.current = normalized;
    dispatchPage({ type: 'navigate', url: normalized, target: targetOfRef.current(normalized) });
    setInputUrl(normalized);
    persistState(normalized);
  }, [persistState]);

  useEffect(() => {
    // A navigation's debounced persistence is an echo, not a new load request.
    // Reassigning src here resets the guest's navigation history.
    // A host changing its file entry to HTTP also changes the guest's session,
    // even if the client already followed a link to that exact HTTP page.
    const endsRemoteFileSession = Boolean(fileSession?.partition) && !isHostFileUrl;
    const requested = isSavedUrlRequest(currentUrlFromPanelState, {
      shownUrl: lastNavigationUrlRef.current,
      pendingSaves: pendingSavesRef.current,
      now: Date.now(),
    });
    if (!currentUrlFromPanelState || (!requested && !endsRemoteFileSession)) return;
    navigateTo(currentUrlFromPanelState);
  }, [currentUrlFromPanelState, isHostFileUrl, fileSession?.partition, navigateTo]);

  // An agent reopened this page after rewriting it; show the new content.
  const lastReopenedAt = useRef(reopenedAt);
  useEffect(() => {
    if (!reopenedAt || reopenedAt === lastReopenedAt.current) return;
    lastReopenedAt.current = reopenedAt;
    try {
      webviewRef.current?.reload();
    } catch {
      // Not dom-ready yet: the load in flight already reads the rewritten file.
    }
  }, [reopenedAt]);

  const handleBack = () => {
    webviewRef.current?.goBack();
  };

  const handleForward = () => {
    webviewRef.current?.goForward();
  };

  const handleRefresh = () => {
    webviewRef.current?.reload();
  };

  const handleToggleDevTools = useCallback(async () => {
    if (devToolsOpen) {
      // An unloaded page took its DevTools view with it: the column still closes.
      if (pageWcIdRef.current) await window.electronAPI?.invoke('browser-panel:close-devtools', pageWcIdRef.current);
      devToolsPageRef.current = null;
      setDevToolsOpen(false);
    } else if (pageWcIdRef.current) {
      setDevToolsOpen(true);
      // The effect below opens the view once the placeholder renders
    }
  }, [devToolsOpen]);

  // Keeps main's DevTools view over the placeholder: opened for the page this tab shows, moved
  // when the column resizes, and removed while another tab is in front, where it would cover that tab.
  useEffect(() => {
    if (!devToolsOpen) {
      devToolsPageRef.current = null;
      return;
    }
    if (!isActive) {
      if (devToolsPageRef.current !== null) window.electronAPI?.invoke('browser-panel:close-devtools', devToolsPageRef.current);
      devToolsPageRef.current = null;
      return;
    }
    const el = devToolsPlaceholderRef.current;
    if (!el || pageWcId === null) return;
    if (devToolsPageRef.current !== pageWcId) {
      // First open, or the webview remounted as a new page: main removed the old page's view with it.
      devToolsPageRef.current = pageWcId;
      void window.electronAPI?.invoke('browser-panel:open-devtools-inline', pageWcId, devToolsBounds(el))
        // A call that was refused outright drew nothing either.
        .catch((error: Error) => ({ success: false, error: error.message }))
        .then((result: { success?: boolean; error?: string } | undefined) => {
          // Main drew nothing (the page went first): an open column over no view would stay empty.
          if (result?.success !== false || devToolsPageRef.current !== pageWcId) return;
          devToolsPageRef.current = null;
          setDevToolsOpen(false);
          setUrlError(result.error || 'Pane could not open DevTools for this page');
        });
    } else {
      window.electronAPI?.invoke('browser-panel:resize-devtools', pageWcId, devToolsBounds(el));
    }
  }, [devToolsOpen, devToolsWidth, pageWcId, isActive]);

  // Update DevTools overlay bounds whenever the placeholder div changes size.
  // ResizeObserver catches ALL layout changes — window resize, bottom pane expanding,
  // sidebar toggling, etc. — not just window resize events.
  useEffect(() => {
    if (!devToolsOpen) return;
    const el = devToolsPlaceholderRef.current;
    if (!el) return;

    const observer = new ResizeObserver(() => {
      if (devToolsPageRef.current === null) return;
      window.electronAPI?.invoke('browser-panel:resize-devtools', devToolsPageRef.current, devToolsBounds(el));
    });
    observer.observe(el);
    // Also observe the parent container — when the detail panel collapses/expands,
    // the parent's width changes (shifting the placeholder's X position) but the
    // placeholder's own size stays the same, so we need both.
    if (el.parentElement) observer.observe(el.parentElement);
    return () => observer.disconnect();
  }, [devToolsOpen]);

  const openPort = (port: number) => navigateTo(`http://localhost:${port}`);

  // The address this computer opens the page at, so it works pasted into a browser here.
  const handleCopyUrl = () => {
    const guestUrl = webviewRef.current?.getURL();
    void navigator.clipboard.writeText(guestUrl || (target.kind === 'load' ? target.url : url)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    }, (error: Error) => console.error('[BrowserPanel] Failed to copy URL:', error));
  };

  // The page the tab shows now, in host form: main maps a host port to where this computer reaches it.
  // A target the tab can't load never navigates, so the tab's own address names it.
  const externalUrl = target.kind === 'load' ? shownUrl || url : url;
  const isLocalPage = hasFileProtocol(externalUrl);
  // Why the button can't open this page, shown as its tooltip and, on a click, under the address bar; null when it can.
  // A remote desktop opens a copy of a host file page, so only the page type matters there.
  const openExternalBlock = ((): string | null => {
    if (!externalUrl) return 'Open a page first';
    if (isLocalPage) {
      const page = new URL(externalUrl);
      // A file URL's host is another computer's share, except the hosts Windows serves local WSL files from.
      if (!isRemoteMode && page.host && !/^wsl(?:\.localhost|\$)$/i.test(page.hostname)) return `This file is on ${page.hostname}, not this computer`;
      return /\.html?$/i.test(page.pathname) ? null : 'Only .html and .htm files open in your browser';
    }
    if (!/^https?:/i.test(externalUrl)) return 'Only http, https and .html pages open in your browser';
    const external = targetOf(externalUrl);
    if (external.kind === 'waiting') return 'Pane is still checking where this page runs';
    if (external.kind === 'unreachable') return `Port ${external.port} on ${ports?.host ?? 'the host'} isn't forwarded to this computer`;
    return null;
  })();
  const handleOpenExternal = () => {
    if (openingExternally) return;
    if (openExternalBlock !== null) {
      setUrlError(`Pane can't open this page in your browser: ${openExternalBlock}.`);
      return;
    }
    setOpeningExternally(true);
    const opening = isLocalPage ? window.electronAPI.openLocalPage(externalUrl, panel.id) : window.electronAPI.openExternal(externalUrl);
    void opening.then(result => {
      if (!result.success) setUrlError(result.error || 'Pane could not open this page in your browser');
    }, (error: Error) => setUrlError(error.message || 'Pane could not open this page in your browser'))
      .finally(() => setOpeningExternally(false));
  };

  const handleViewSource = () => {
    if (!sourceFile) return;
    openFileInEditor({ sessionId: panel.sessionId, filePath: sourceFile, pin: true })
      .catch((error: Error) => setUrlError(error.message || 'Unable to open this file'));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    navigateTo(inputUrl);
  };

  // Wire webview events to each <webview> element that mounts.
  useEffect(() => {
    if (!webview) return;

    // Registered on attach as well as dom-ready, so agents reach a page that fails to load.
    const register = () => {
      const wcId = webview.getWebContentsId();
      pageWcIdRef.current = wcId;
      setPageWcId(wcId);
      window.electronAPI?.invoke('browser-panel:register-webview', wcId, panel.id, panel.sessionId);
    };
    const onDomReady = () => {
      register();
      webviewReadyRef.current = true;
      syncFindActive(getFindBar(panel.id).open);
    };
    const onFoundInPage = (event: Electron.FoundInPageEvent) => {
      findAdapter.handleFoundInPage(event.result);
    };

    const onDidNavigate = () => {
      const currentUrl = toHostUrlRef.current(webview.getURL());
      pendingLoadRef.current = null;
      if (currentUrl && currentUrl !== 'about:blank') {
        lastNavigationUrlRef.current = currentUrl;
        setShownUrl(currentUrl);
        setInputUrl(currentUrl);
        // A remote desktop's copy keeps its navigations (links, redirects to its own sign-in page) to
        // itself: saving them would move the host's page, where an agent may be working. An address
        // the person enters still goes to the tab (navigateTo).
        if (!remoteModeRef.current) persistState(currentUrl);
      }
      setCanGoBack(webview.canGoBack());
      setCanGoForward(webview.canGoForward());
      setIsLoading(false);
    };

    // A new document drops the previous page's load errors.
    const onDidNavigateDocument = () => {
      setUrlError('');
      setRefusals([]);
      // A sign-in line belongs to the page it offers; a new page starts without it.
      signInsHandledRef.current.clear();
      setNotices(current => current.filter(shown => shown.notice.kind !== 'sign-in'));
    };
    const onDidStartLoading = () => setIsLoading(true);
    const onDidFailLoad = (event: Electron.DidFailLoadEvent) => {
      if (!event.isMainFrame || event.errorCode === -3) return;
      // A failed load sends no did-navigate, but the tab now shows its address.
      setShownUrl(toHostUrlRef.current(webview.getURL()));
      setIsLoading(false);
      setUrlError(`Unable to load this page: ${event.errorDescription}`);
    };
    const onDidStopLoading = () => {
      pendingLoadRef.current = null;
      setIsLoading(false);
      setCanGoBack(webview.canGoBack());
      setCanGoForward(webview.canGoForward());
    };

    webview.addEventListener('did-attach', register);
    webview.addEventListener('dom-ready', onDomReady);
    webview.addEventListener('did-navigate', onDidNavigateDocument);
    webview.addEventListener('did-navigate', onDidNavigate);
    webview.addEventListener('did-navigate-in-page', onDidNavigate);
    webview.addEventListener('did-start-loading', onDidStartLoading);
    webview.addEventListener('did-fail-load', onDidFailLoad);
    webview.addEventListener('did-stop-loading', onDidStopLoading);
    webview.addEventListener('found-in-page', onFoundInPage);
    webview.addEventListener('did-finish-load', rerunOpenFind);
    webview.addEventListener('did-navigate-in-page', rerunOpenFind);

    return () => {
      webviewReadyRef.current = false;
      webview.removeEventListener('found-in-page', onFoundInPage);
      webview.removeEventListener('did-finish-load', rerunOpenFind);
      webview.removeEventListener('did-navigate-in-page', rerunOpenFind);
      webview.removeEventListener('did-attach', register);
      webview.removeEventListener('dom-ready', onDomReady);
      webview.removeEventListener('did-navigate', onDidNavigateDocument);
      webview.removeEventListener('did-navigate', onDidNavigate);
      webview.removeEventListener('did-navigate-in-page', onDidNavigate);
      webview.removeEventListener('did-start-loading', onDidStartLoading);
      webview.removeEventListener('did-fail-load', onDidFailLoad);
      webview.removeEventListener('did-stop-loading', onDidStopLoading);
    };
  }, [webview, panel.id, panel.sessionId, findAdapter, persistState, rerunOpenFind, syncFindActive]);

  // Listen for popup-requested events from the main process.
  // Uses stopImmediatePropagation so only the originating browser panel handles the event,
  // preventing duplicate popup panels when multiple browser panels exist in a session.
  useEffect(() => {
    const handler = (e: Event) => {
      // SAFETY: The registered DOM/custom-event source establishes this target and detail shape.
      const { url: guestPopupUrl, sourceSessionId, sourcePanelId } = (e as CustomEvent<{ url: string; sourceSessionId: string; sourcePanelId: string }>).detail;
      if (sourceSessionId !== panel.sessionId || sourcePanelId !== panel.id) return;
      const popupUrl = toHostUrlRef.current(guestPopupUrl);
      e.stopImmediatePropagation();
      let title = 'Popup';
      try { title = new URL(popupUrl).hostname || 'Popup'; } catch { /* malformed URL */ }
      panelApi.createPanel({
        sessionId: panel.sessionId,
        type: 'browser',
        title,
        initialState: { customState: { currentUrl: popupUrl, isPopup: true } }
      }).then(async (newPanel) => {
        addPanel(newPanel);
        setActivePanelInStore(panel.sessionId, newPanel.id);
        await panelApi.setActivePanel(panel.sessionId, newPanel.id);
      }).catch((err) => {
        console.error('[BrowserPanel] Failed to create popup panel:', err);
      });
    };
    window.addEventListener('browser-panel:popup-requested', handler);
    return () => window.removeEventListener('browser-panel:popup-requested', handler);
  }, [panel.id, panel.sessionId, addPanel, setActivePanelInStore]);

  // A host file this page asked for and did not get, often a script or stylesheet the page
  // never shows. Main names the file and why, so the person sees what to fix.
  useEffect(() => {
    const handler = (e: Event) => {
      // SAFETY: The preload bridge is the only sender of this event.
      const { panelId, message, next } = (e as CustomEvent<FileRefusal & { panelId: string }>).detail;
      if (panelId !== panel.id) return;
      setRefusals(current => (current.some(refusal => refusal.message === message) ? current : [...current, { message, next }]));
    };
    window.addEventListener('browser-panel:file-refused', handler);
    return () => window.removeEventListener('browser-panel:file-refused', handler);
  }, [panel.id]);

  // Main's lines for this tab: an app link to confirm, a sign-in that refuses apps, a finished download.
  // The newest few stay until the person acts on them.
  useEffect(() => {
    const handler = (e: Event) => {
      // SAFETY: The preload bridge is the only sender of this event.
      const { panelId, notice } = (e as CustomEvent<{ panelId: string; notice: BrowserTabNotice }>).detail;
      if (panelId !== panel.id) return;
      if (notice.kind === 'sign-in' && signInsHandledRef.current.has(notice.url)) return;
      setNotices(current => {
        // A sign-in stopped again (a link, then its redirect) keeps one line.
        const kept = notice.kind === 'sign-in' ? current.filter(shown => shown.notice.kind !== 'sign-in') : current;
        const next = [...kept, { key: crypto.randomUUID(), notice }];
        // Over the limit, the oldest notice goes, but never an app bar still waiting for Open or Cancel.
        while (next.length > MAX_NOTICES) {
          const oldest = next.findIndex(shown => shown.notice.kind !== 'app');
          next.splice(oldest < 0 ? 0 : oldest, 1);
        }
        return next;
      });
    };
    window.addEventListener(BROWSER_TAB_NOTICE_CHANNEL, handler);
    return () => window.removeEventListener(BROWSER_TAB_NOTICE_CHANNEL, handler);
  }, [panel.id]);
  // The page's right-click menu offers View live while this tab does (main's attachEditContextMenu).
  const offersLive = onViewLive !== undefined;
  const viewLiveRef = useRef(onViewLive);
  useEffect(() => { viewLiveRef.current = onViewLive; }, [onViewLive]);
  useEffect(() => {
    if (!webview || !offersLive) return;
    const offer = (on: boolean) => {
      try {
        void window.electronAPI?.invoke('browser-panel:offer-live', webview.getWebContentsId(), on);
      } catch {
        // Not attached yet: did-attach offers it.
      }
    };
    const onAttach = () => offer(true);
    offer(true);
    webview.addEventListener('did-attach', onAttach);
    return () => {
      webview.removeEventListener('did-attach', onAttach);
      offer(false);
    };
  }, [webview, offersLive]);
  useEffect(() => {
    const handler = (event: Event) => {
      // SAFETY: preload dispatches this event with BROWSER_VIEW_LIVE_CHANNEL's payload.
      const { panelId } = (event as CustomEvent<{ panelId: string }>).detail;
      if (panelId === panel.id) viewLiveRef.current?.();
    };
    window.addEventListener(BROWSER_VIEW_LIVE_CHANNEL, handler);
    return () => window.removeEventListener(BROWSER_VIEW_LIVE_CHANNEL, handler);
  }, [panel.id]);
  const dismissNotice = useCallback((key: string) => setNotices(current => current.filter(shown => {
    if (shown.key !== key) return true;
    if (shown.notice.kind === 'sign-in') signInsHandledRef.current.add(shown.notice.url);
    return false;
  })), []);
  const openApp = useCallback((key: string, id: string) => {
    dismissNotice(key);
    void window.electronAPI.invoke('browser-panel:open-app-link', id).then((result: { success: boolean; error?: string }) => {
      if (!result.success) setUrlError(result.error || 'Pane could not open the app.');
    });
  }, [dismissNotice]);
  const openSignIn = useCallback((key: string, url: string) => {
    dismissNotice(key);
    void window.electronAPI.openExternal(url).then(result => {
      if (!result.success) setUrlError(result.error || 'Pane could not open your browser.');
    });
  }, [dismissNotice]);
  const showInFolder = useCallback((file: string) => {
    void window.electronAPI.invoke('app:showItemInFolder', file).then((result: { success: boolean; error?: string }) => {
      if (!result.success) setUrlError(result.error || 'Pane could not show the file.');
    });
  }, []);

  // Navigate requests (an editor's HTML preview, a project's run URL) name the tab they target;
  // only that tab acts, and it takes focus so the person sees the page.
  useEffect(() => {
    const handler = (e: Event) => {
      // SAFETY: requestBrowserNavigation is the only sender of this event.
      const request = (e as CustomEvent<BrowserNavigateRequest>).detail;
      const action = navigateRequestAction(request, { panelId: panel.id, sessionId: panel.sessionId, shownUrl: lastNavigationUrlRef.current });
      if (action === 'ignore') return;
      if (action === 'reload') webviewRef.current?.reload();
      else navigateTo(request.url);
      setActivePanelInStore(panel.sessionId, panel.id);
      panelApi.setActivePanel(panel.sessionId, panel.id).catch(() => {});
    };
    window.addEventListener(BROWSER_NAVIGATE_EVENT, handler);
    return () => window.removeEventListener(BROWSER_NAVIGATE_EVENT, handler);
  }, [panel.sessionId, panel.id, setActivePanelInStore, navigateTo]);

  return (
    <div ref={findRootRef} className="flex flex-col h-full bg-bg-primary">
      {/* Browser chrome: in a narrow split the last tools wrap to a second row, so the address keeps its room. */}
      <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5 border-b border-border-primary bg-bg-chrome flex-shrink-0">
        <button
          onClick={handleBack}
          disabled={!canGoBack}
          className={cn(
            'p-1 rounded enabled:hover:bg-surface-hover transition-colors',
            !canGoBack && 'opacity-30 cursor-not-allowed'
          )}
          title="Back"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={handleForward}
          disabled={!canGoForward}
          className={cn(
            'p-1 rounded enabled:hover:bg-surface-hover transition-colors',
            !canGoForward && 'opacity-30 cursor-not-allowed'
          )}
          title="Forward"
        >
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={handleRefresh}
          disabled={!url}
          className={cn(
            'p-1 rounded enabled:hover:bg-surface-hover transition-colors',
            !url && 'opacity-30 cursor-not-allowed'
          )}
          title="Refresh"
        >
          {isLoading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RotateCw className="w-3.5 h-3.5" />
          )}
        </button>
        <button
          onClick={handleToggleDevTools}
          disabled={!url}
          className={cn(
            'p-1 rounded enabled:hover:bg-surface-hover transition-colors',
            !url && 'opacity-30 cursor-not-allowed',
            devToolsOpen && 'bg-surface-hover text-text-primary'
          )}
          title="Toggle DevTools"
          aria-pressed={devToolsOpen}
        >
          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="16 18 22 12 16 6" />
            <polyline points="8 6 2 12 8 18" />
          </svg>
        </button>
        <form
          onSubmit={handleSubmit}
          className={cn(
            'flex flex-1 min-w-36 items-center rounded bg-bg-primary border border-border-primary',
            'focus-within:border-border-focus',
            urlError && 'border-red-500'
          )}
        >
          <input
            type="text"
            value={inputUrl}
            onChange={(e) => { setInputUrl(e.target.value); setUrlError(''); }}
            placeholder="Enter a URL (e.g. localhost:3000)"
            className="min-w-0 flex-1 bg-transparent px-2.5 py-1 text-sm text-text-primary placeholder-text-tertiary focus:outline-none"
          />
          {tunnelHost && (
            <span
              className="mr-1 max-w-[40%] flex-shrink-0 truncate rounded bg-surface-secondary px-1.5 text-[11px] leading-5 text-text-tertiary"
              title={`This page runs on ${tunnelHost}, reached through Pane's connection`}
            >
              on {tunnelHost}
            </span>
          )}
        </form>
        <BrowserDownload panelId={panel.id} url={shownUrl} />
        <button
          type="button"
          onClick={handleCopyUrl}
          disabled={!url}
          className={cn(
            'p-1 rounded enabled:hover:bg-surface-hover transition-colors',
            !url && 'opacity-30 cursor-not-allowed'
          )}
          title="Copy URL"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-status-success" /> : <Copy className="w-3.5 h-3.5" />}
        </button>
        <button
          type="button"
          onClick={handleOpenExternal}
          disabled={!externalUrl}
          className={cn(
            'p-1 rounded enabled:hover:bg-surface-hover transition-colors',
            !externalUrl && 'opacity-30 cursor-not-allowed'
          )}
          aria-busy={openingExternally}
          title={openingExternally ? 'Opening in your browser…' : openExternalBlock ? `Can't open in your browser: ${openExternalBlock}` : 'Open in your browser'}
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </button>
        {sourceFile && (
          <button
            type="button"
            onClick={handleViewSource}
            className={cn(
              'flex flex-shrink-0 items-center gap-1 rounded border border-border-primary px-2 py-1 text-xs text-text-secondary',
              'transition-colors hover:bg-surface-hover hover:text-text-primary'
            )}
            title={`Open ${sourceFile} in the editor`}
          >
            <FileCode className="h-3 w-3" />
            View source
          </button>
        )}
        {url && (
          <Dropdown
            className="flex-shrink-0"
            position="bottom-right"
            width="auto"
            menuClassName="w-96"
            items={[]}
            onOpenChange={setPortsMenuOpen}
            footer={({ close }) => (
              <PortsList
                snapshot={ports}
                currentPort={loopbackPortOf(inputUrl)}
                canOpen={onHost}
                onOpen={port => {
                  close();
                  openPort(port);
                }}
              />
            )}
            trigger={
              <button
                type="button"
                className={cn(
                  'flex items-center gap-1 rounded border border-border-primary px-2 py-1 text-xs text-text-secondary',
                  'transition-colors hover:bg-surface-hover hover:text-text-primary',
                  'aria-expanded:bg-surface-hover aria-expanded:text-text-primary'
                )}
                title={`Listening ports on ${viewingRemoteHost ? ports?.host ?? 'the host' : 'this machine'}`}
              >
                Ports
                <span className="tabular-nums text-text-tertiary">{ports?.ports.length ?? ''}</span>
                <ChevronDown className="h-3 w-3" />
              </button>
            }
          />
        )}
        <div className="ml-auto flex flex-shrink-0 items-center gap-1.5">
          <BrowserZoomControls zoom={zoom} onZoom={zoomPage} unavailable={zoomUnavailable} />
          <ExpandButton id={expandId} />
        </div>
      </div>

      {onViewLive && (
        <div className="flex flex-shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border-primary bg-bg-chrome px-3 py-1 text-xs text-text-secondary">
          <span className="min-w-0 basis-56 grow break-words">Sign-ins here stay on this computer. To sign in on {remoteRuntime.connectionState.activeProfileLabel ?? 'the host'}, choose View live, then Take over.</span>
          <button type="button" onClick={onViewLive} className="flex flex-shrink-0 items-center gap-1 text-interactive hover:text-interactive-hover" data-testid="browser-view-live">
            <Radio className="h-3 w-3" />View live
          </button>
        </div>
      )}
      {/* Error feedback */}
      {urlError && (
        <div className="text-xs text-red-500 px-2 py-1 bg-bg-primary border-b border-border-primary">
          {urlError}
        </div>
      )}
      {refusals.length > 0 && <RefusedFilesNotice refusals={refusals} onDismiss={() => setRefusals([])} />}
      <TabNotices notices={notices} onOpenApp={openApp} onOpenSignIn={openSignIn} onShowInFolder={showInFolder} onDismiss={dismissNotice} />

      {/* Content area */}
      {!url ? (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="mx-auto max-w-2xl px-4 py-6">
            <h2 className="px-3 text-sm font-medium text-text-primary">
              Ports on {ports?.host ?? 'this machine'}
            </h2>
            <p className="px-3 mt-0.5 text-xs text-text-tertiary">
              {viewingRemoteHost && localToHost.size === 0
                ? `These ports are on ${ports?.host ?? 'the host'}, so this computer can't open them.`
                : 'Open a web port here, or enter a URL above.'}
            </p>
            <div className="mt-2">
              <PortsList snapshot={ports} canOpen={onHost} onOpen={openPort} />
            </div>
          </div>
        </div>
      ) : (
        <div ref={pageAreaRef} className="relative flex-1 flex flex-row min-h-0">
          {/* Pane find bar, top right of the page and clear of docked DevTools
              (a native view drawn above everything in its bounds). */}
          <div
            className="pointer-events-none absolute inset-y-0 left-0 z-30"
            style={{ right: devToolsOpen ? devToolsWidth + 4 : 0 }}
          >
            <FindBar panelId={panel.id} className="pointer-events-auto" />
          </div>
          {/* Page webview */}
          <SkeletonSwap loading={phase === 'waiting_for_tunnel'} skeleton={
            <>
              <LoadingStatus label="Connecting to the host's ports…" />
              {/* The page it loads is unknown: a generic page, a top bar over a heading and text. */}
              <Skeleton className="flex flex-1 flex-col">
                <div className="flex h-12 items-center gap-4 border-b border-border-primary px-6"><Bone className="h-5 w-24" /><Bone className="ml-auto h-3 w-16" /><Bone className="h-3 w-16" /></div>
                <div className="flex flex-col gap-3 px-6 pt-8">
                  <Bone className="mb-2 h-7 w-1/3" />
                  <Bone className="h-3.5 w-2/3" /><Bone className="h-3.5 w-1/2" />
                </div>
              </Skeleton>
            </>
          }>
          {target.kind === 'unreachable' && (
            <div role="status" className="flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
              <p className="text-sm text-text-secondary">
                Port {target.port} on {ports?.host ?? 'the host'} isn't reachable from this computer.
              </p>
              <p className="text-xs text-text-tertiary">
                {target.listed
                  ? 'Pane could not open a local port for it here.'
                  : "The host isn't listing it right now. The page loads when it is listed again."}
              </p>
            </div>
          )}
          {phase === 'ready' && <webview
            key={fileSession?.partition ?? 'local'}
            ref={attachWebview}
            src={page.webviewSrc?.src}
            partition={webviewPartition(fileSession)}
            {...WEBVIEW_ALLOW_POPUPS}
            className={pageSize ? 'border-0' : 'flex-1 border-0'}
            style={webviewStyle}
          />}
          </SkeletonSwap>

          {(onHost || driver?.by === 'person') && <AgentOverlay panelId={panel.id} driver={driver} />}

          {/* DevTools resize handle + placeholder div (overlaid by WebContentsView from main process) */}
          {devToolsOpen && (
            <>
              <div
                className="w-1 cursor-col-resize flex-shrink-0 bg-border-primary hover:bg-border-focus transition-colors"
                onMouseDown={startDevToolsResize}
              />
              <div
                ref={devToolsPlaceholderRef}
                className="flex-shrink-0 bg-bg-primary"
                style={{ width: devToolsWidth }}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default BrowserPanel;
