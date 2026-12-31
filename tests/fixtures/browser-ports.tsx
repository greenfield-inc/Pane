import { createRoot } from 'react-dom/client';
import BrowserPanel from '../../frontend/src/components/panels/browser/BrowserPanel';
import { StreamedBrowserPanel } from '../../frontend/src/components/panels/browser/stream/StreamedBrowserPanel';
import { installPageFocusGuard } from '../../frontend/src/services/pageFocusGuard';
import { installAppOffers } from '../../frontend/src/stores/appOfferStore';
import type { ToolPanel } from '../../shared/types/panels';
import type { ListeningPortsSnapshot } from '../../shared/types/listeningPorts';
import type { RemotePaneConnectionState } from '../../shared/types/remoteDaemon';
import { useConfigStore } from '../../frontend/src/stores/configStore';
import { useSessionStore } from '../../frontend/src/stores/sessionStore';
import type { Session } from '../../frontend/src/types/session';
import type { AppConfig } from '../../shared/types/config';
import type { BrowserInput, BrowserTabView } from '../../shared/types/browserStream';

/** Requests wait for the test's answers; an answer given before its request waits for it. */
function answeredByTest<T>() {
  const answers: T[] = [];
  const requests: Array<(value: T) => void> = [];
  return {
    request: () => new Promise<T>(resolve => {
      const answer = answers.shift();
      if (answer !== undefined) resolve(answer);
      else requests.push(resolve);
    }),
    answer: (value: T) => {
      const request = requests.shift();
      if (request) request(value);
      else answers.push(value);
    },
  };
}

export interface PortsTest {
  answerPortsList(snapshot: ListeningPortsSnapshot): void;
  /** What each `ports:list` asked for, in order: `all` has other programs' ports checked, `read` only lists them. */
  portsAsks: string[];
  answerConnectionState(mode: 'local' | 'remote'): void;
  /** Delivers a `ports:changed` event. */
  emitPorts(snapshot: ListeningPortsSnapshot): void;
  /** Loads the app config, which says whether this desktop is connected to a remote host. */
  loadConfig(mode: 'local' | 'remote'): void;
  /** URLs handed to the OS browser, in order. */
  openedExternally: string[];
  /** Local pages handed to the OS browser, in order. */
  openedLocally: string[];
  /** The error the next `openExternal` call fails with; null succeeds. */
  openExternalError: string | null;
  /** When set, `openLocalPage` answers only once this is called, as a slow copy from the host does. */
  finishLocalOpen: (() => void) | null;
  /** Makes the next `openLocalPage` calls wait for `finishLocalOpen`. */
  holdLocalOpens(): void;
  /** Why main cannot open DevTools for the page; null opens them. */
  devToolsError: string | null;
  /** The open call itself is refused with this message. */
  devToolsRejection: string | null;
  /** The page ids main was asked to open DevTools for, in order. */
  devToolsOpenedFor: number[];
  /** The tabs main was asked to print, in order. */
  printed: string[];
  /** Why main could not print; null prints. */
  printError: string | null;
  /** The width main last gave the DevTools view, 0 while a menu must show over it. */
  devToolsWidth: number;
  /** What a tab viewed live sent to its host's page, in order. */
  sentToHost: BrowserInput[];
  /** App links the person said Open to, and tabs asked to paste this computer's clipboard. */
  openedApps: string[];
  pastedIn: string[];
  /** How often the tab was asked to show its host's live page. */
  viewedLive: number;
  /** Files the editor was asked to open. */
  openedInEditor: string[];
  /** The page addresses the tab saved, in order. */
  savedPages: string[];
  /** Main's answer when a page took focus: false when an agent's click moved it there. */
  pageKeepsFocus: boolean;
  /** Shows the tab, or hides it as BrowserLayer does when another tab is in front. */
  showTab(shown: boolean): void;
  /** Whether the panel listens for this event on this `<webview>` now. */
  listensTo(webview: Element, type: string): boolean;
}

declare global {
  interface Window {
    portsTest: PortsTest;
  }
}

// The panel listens to its <webview> from an effect that runs a task after the element mounts.
const webviewListeners = new WeakMap<EventTarget, Map<string, number>>();
const { addEventListener, removeEventListener } = EventTarget.prototype;
const countListener = (target: EventTarget, type: string, change: number) => {
  if (!(target instanceof Element) || target.localName !== 'webview') return;
  const counts = webviewListeners.get(target) ?? new Map<string, number>();
  counts.set(type, (counts.get(type) ?? 0) + change);
  webviewListeners.set(target, counts);
};
EventTarget.prototype.addEventListener = function (this: EventTarget, ...args: Parameters<EventTarget['addEventListener']>) {
  countListener(this, args[0], 1);
  addEventListener.apply(this, args);
};
EventTarget.prototype.removeEventListener = function (this: EventTarget, ...args: Parameters<EventTarget['removeEventListener']>) {
  countListener(this, args[0], -1);
  removeEventListener.apply(this, args);
};

const portLists = answeredByTest<ListeningPortsSnapshot>();
const connectionStates = answeredByTest<RemotePaneConnectionState>();
let emitPorts: (snapshot: ListeningPortsSnapshot) => void = () => {};
let localOpenHeld = false;

const portsTest: PortsTest = {
  answerPortsList: portLists.answer,
  portsAsks: [],
  answerConnectionState: mode => connectionStates.answer({
    mode, status: mode === 'remote' ? 'connected' : 'local', activeProfileId: null, activeProfileLabel: null,
    activeBaseUrl: null, lastError: null, lastSeenAt: null,
  }),
  emitPorts: snapshot => emitPorts(snapshot),
  loadConfig: mode => useConfigStore.setState({
    // SAFETY: the panel reads only the remote client mode from the config.
    config: { remoteDaemon: { client: { mode } } } as AppConfig,
  }),
  openedExternally: [],
  openedLocally: [],
  openExternalError: null,
  finishLocalOpen: null,
  holdLocalOpens: () => { localOpenHeld = true; },
  devToolsError: null,
  devToolsRejection: null,
  devToolsOpenedFor: [],
  printed: [],
  printError: null,
  devToolsWidth: 0,
  sentToHost: [],
  openedApps: [],
  pastedIn: [],
  viewedLive: 0,
  openedInEditor: [],
  savedPages: [],
  pageKeepsFocus: true,
  showTab: shown => render(shown),
  listensTo: (webview, type) => (webviewListeners.get(webview)?.get(type) ?? 0) > 0,
};

const params = new URLSearchParams(location.hash.slice(1));
const url = params.get('url') ?? '';
/** The page as the host of a tab viewed live tells it, once; nothing changes after. */
const hostView: BrowserTabView = { version: 1, url, title: 'Shop', loading: false, canGoBack: true, canGoForward: false, zoom: 1.25, pointer: 'default', downloads: [], host: 'studio' };

Object.assign(window, {
  portsTest,
  electron: {
    invoke: async (channel: string, _panelId: string, update: { state: { customState: { currentUrl: string } } }) => {
      if (channel === 'panels:update') portsTest.savedPages.push(update.state.customState.currentUrl);
      return { success: true };
    },
  },
  electronAPI: {
    openExternal: async (target: string) => {
      portsTest.openedExternally.push(target);
      return portsTest.openExternalError === null ? { success: true } : { success: false, error: portsTest.openExternalError };
    },
    openLocalPage: async (fileUrl: string, panelId?: string) => {
      portsTest.openedLocally.push(panelId === undefined ? fileUrl : `${fileUrl} ${panelId}`);
      if (localOpenHeld) await new Promise<void>(resolve => { portsTest.finishLocalOpen = resolve; });
      return { success: true };
    },
    invoke: (channel: string, ...args: unknown[]) => {
      if (channel === 'ports:list') {
        portsTest.portsAsks.push(args[0] === 'all' ? 'all' : 'read');
        return portLists.request();
      }
      if (channel === 'browser-panel:open-devtools-inline') {
        portsTest.devToolsOpenedFor.push(Number(args[0]));
        if (portsTest.devToolsRejection !== null) return Promise.reject(new Error(portsTest.devToolsRejection));
        return Promise.resolve(portsTest.devToolsError === null ? { success: true } : { success: false, error: portsTest.devToolsError });
      }
      if (channel === 'browser-panel:open-app-link') { portsTest.openedApps.push(String(args[0])); return Promise.resolve({ success: true }); }
      if (channel === 'browser-panel:paste') { portsTest.pastedIn.push(String(args[0])); return Promise.resolve(undefined); }
      if (channel === 'browser-panel:print') {
        portsTest.printed.push(String(args[0]));
        return Promise.resolve(portsTest.printError === null ? { success: true } : { success: false, error: portsTest.printError });
      }
      if (channel === 'browser-panel:page-took-focus') return Promise.resolve({ keep: portsTest.pageKeepsFocus });
      if (channel === 'browser-panel:resize-devtools') {
        // SAFETY: the panel sends the view's bounds second.
        portsTest.devToolsWidth = (args[1] as { width: number }).width;
        return Promise.resolve({ success: true });
      }
      if (channel === 'browser:view') return args[1] === 0 ? Promise.resolve(hostView) : new Promise(() => {});
      if (channel === 'browser:frame') return new Promise(resolve => { setTimeout(() => resolve({ unchanged: true, seq: 0 }), 200); });
      if (channel === 'browser:input') {
        // SAFETY: the stream's client sends the batch third.
        portsTest.sentToHost.push(...(args[2] as BrowserInput[]));
        return Promise.resolve({});
      }
      // This computer is the host, so a file page reads its own disk.
      if (channel === 'browser-panel:prepare-file') return Promise.resolve({ partition: null });
      return Promise.resolve(undefined);
    },
    panels: {
      createPanel: async (_sessionId: string, _type: string, _title: string, initialState: { customState: { filePath: string } }) => {
        portsTest.openedInEditor.push(initialState.customState.filePath);
        return { success: false, error: 'No editor here' };
      },
    },
    events: {
      onListeningPortsChanged: (callback: typeof emitPorts) => {
        emitPorts = callback;
        return () => {};
      },
      onRemoteDaemonResyncRequested: () => () => {},
    },
    remoteDaemon: {
      getConnectionState: async () => ({ success: true, data: await connectionStates.request() }),
      // Host state waits on slow executable-health checks; it never answers here.
      getHostState: () => new Promise(() => {}),
      onConnectionStateChanged: () => () => {},
      onHostStateChanged: () => () => {},
    },
  },
});

const panel: ToolPanel = {
  id: 'browser-1',
  sessionId: 'session-1',
  type: 'browser',
  title: 'Browser',
  state: { isActive: true, customState: { currentUrl: url } },
  metadata: { createdAt: '', lastActiveAt: '', position: 0 },
};
// SAFETY: the panel reads only where its Pane's worktree is.
useSessionStore.setState({ sessions: [{ id: 'session-1', worktreePath: '/repo' } as Session] });
installPageFocusGuard();
installAppOffers();
const root = createRoot(document.getElementById('root')!);
const render = (shown: boolean) => root.render(
  <div className="h-full" inert={!shown}>
    {params.has('live')
      ? <StreamedBrowserPanel panel={panel} isActive={shown} ownCopy={() => null} hostOnly />
      : <BrowserPanel panel={panel} isActive={shown} onViewLive={params.has('offersLive') ? () => { portsTest.viewedLive += 1; } : undefined} />}
  </div>,
);
render(true);
