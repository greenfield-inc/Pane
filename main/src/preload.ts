import type { DeviceInput } from '../../shared/types/devices';
import type { PaneSecretEdit, PaneSecretWebsite, SecretLeaseStartRequest } from '../../shared/types/paneSecrets';
import { MOVED_LOOPS_SEEN_EVENT, type MovedLoopsNotice } from '../../shared/types/loop';
import type { SessionTriggerInput } from '../../shared/types/sessionTrigger';
import type { PaneCloudAsk, PaneCloudChange, SavedFileRequest, SavedMessagesRequest, SavedSearchRequest, SavedSessionRequest, SavedSessionsRequest } from '../../shared/types/paneCloud';
import type { SessionGroupInput } from '../../shared/types/sessionGroups';
import type { AccountId, AccountVendor } from '../../shared/types/agentAccounts';
import type { TodoAction, TodoCreateInput } from '../../shared/types/todos';
import type { TestNotificationResult } from '../../shared/types/notifications';
import type { SetupFile, SetupSectionId } from '../../shared/types/setupTransfer';
import type { SessionImportProgress, SessionImportRunResult, SessionImportScan } from '../../shared/types/sessionImport';
import type { ChatTabAnswer, ChatTabCreate, ChatTabEvent, ChatTabSend, ChatTabView } from '../../shared/types/chatTab';
import type { RestartToUpdateSource, RestartToUpdateState, UpdateRestoreResult } from '../../shared/types/updater';
import { contextBridge, ipcRenderer } from 'electron';
import { createPreferencesApi } from '../../shared/types/preferences';
import { isDaemonOwnedChannel } from '../../shared/types/daemon';
import { LAUNCH_INTRO_ARG } from '../../shared/constants/launchIntro';
import { forwardedKeydownInit, type ForwardedKey } from '../../shared/utils/forwardedKey';
import { SESSION_LIST_SUMMARY } from '../../shared/types/orchestrationSession';
import type { ProfileSyncStatus } from '../../shared/types/profileSync';
import { BROWSER_PAGE_ZOOM_CHANNEL, BROWSER_PAGE_ZOOM_KEY_CHANNEL, BROWSER_TAB_NOTICE_CHANNEL, BROWSER_VIEW_LIVE_CHANNEL } from '../../shared/types/browser';
import {
  WINDOW_CONTROLS_OVERLAY_ARG,
  type WindowControlsOverlayColors,
} from './utils/windowControlsOverlay';
import type { CreateSessionRequest, Session } from './types/session';
import type { AppConfig } from './types/config';
import type { UpdateConfigRequest } from '../../shared/types/config';
import type { CreateProjectRequest, UpdateProjectRequest, Project } from '../../frontend/src/types/project';
import type {
  RemoteDaemonClientRecord,
  RemoteDaemonConnectionPair,
  RemoteDaemonClientSettings,
  RemoteDaemonConfig,
  RemoteDaemonHostConfig,
  RemoteDaemonHostRuntimeState,
  RemoteHostConnectionCodeResult,
  RemoteDaemonImportResult,
  RemoteHostSetupRequest,
  RemoteHostSetupResult,
  RemoteHostSetupTerminalCommandResult,
  RemotePaneConnectionState,
  RestorePhase,
  RemoteConnectionCheckStage,
  RemoteHostSetupProgress,
  RemotePaneConnectionProfile,
} from '../../shared/types/remoteDaemon';
import type { TailnetMachineList, WorkspaceAccessSummary, WorkspaceAccessUpdate } from '../../shared/types/workspaceAccess';
import type { GlassesAccessState, GlassesRevokeEverywhereResult } from '../../shared/types/glasses';
import type { VoiceKeyCheck } from '../../shared/voice/voiceKeys';
import type { HostNavigationMemory } from '../../shared/types/hostNavigation';
import type { SessionWorkspaceLayout } from '../../shared/types/sessionWorkspaceLayout';
import type { PanelActivationRequest, SessionPanelLayout, ToolPanel } from '../../shared/types/panels';
import type { PaneChatAgent } from '../../shared/types/paneChat';
import type { DiffScope, FileDiffRequest } from '../../shared/types/gitDiff';
import type { PanelAgentStatusEvent } from '../../shared/types/agentStatus';
import type { NotifyCommand, NotifyNavigateTarget, NotifySnapshot, NotifyWindowSize } from '../../shared/types/notify';
import type { RemoteScreenNoticeAction, RemoteScreenNoticeState } from '../../shared/types/remoteScreenNotice';
import type { LinkedDocument } from '../../shared/types/linkedDocument';
import type { ComputerScreenEvent, ComputerScreensApi } from '../../shared/types/computerScreen';
import type { MachineCommand, MachineConnectionsEvent, MachineLatency, MachineReadChannel, MachineResult, MachineState } from '../../shared/types/machineConnections';
import { MACHINE_MIRROR_CHANNELS, type MachineChatEvent, type MachineMirrorListing } from '../../shared/types/machineMirror';
import type { SessionSnapshot } from '../../shared/types/sessionSnapshot';
import type {
  OrchestrationAssociationInput,
  OrchestrationSessionCreateInput,
  OrchestrationSessionArchiveSelection,
  OrchestrationSessionSelector,
  OrchestrationSessionProfileReloadRequest, OrchestrationSessionProfileSwitchRequest,
  SessionActivity,
  OrchestrationSessionUpdateInput,
} from '../../shared/types/orchestrationSession';
import type { AgentUsageSnapshot } from '../../shared/types/agentUsage';
import type { SubmitFeedbackRequest } from '../../shared/types/feedback';
import type { RunpanePaneFocusRequestedEvent } from '../../shared/types/runpaneOrchestration';
import type { PaneLinkTarget } from '../../shared/types/paneLinks';
import type { ProjectEnvVarInput } from '../../shared/types/projectEnvVars';
import type { ArchiveProgressSnapshot } from '../../shared/types/archiveProgress';
import type { ListeningPortsSnapshot } from '../../shared/types/listeningPorts';
import type { RelayLinkOpenedEvent, RelayPairedEvent, RelayStatus } from '../../shared/types/relay';
import { START_LINK_ANSWER_CHANNEL, START_LINK_PENDING_CHANNEL, START_LINK_REQUEST_CHANNEL, type StartLinkAnswer, type StartLinkRequest } from '../../shared/types/startLinks';
import type { SshRouteProgress } from './daemon/sshRouteSetup';
import type {
  PanePermissionRequest as PermissionRequest,
  PanePermissionResponse as PermissionResponse,
  PanePermissionResolvedEvent as PermissionResolvedEvent,
} from '../../shared/types/permissions';
// The main build bundles this runtime dependency into preload.js; the sandbox
// verification step rejects any remaining require other than Electron itself.
import { boundary, decodeBoundary, type JsonObject } from '../../shared/validation/boundaryDecoder';
import { decodeAppearanceSnapshotArg, type ThemeChoice } from '../../shared/types/appearance';
import { decodeLaunchChatArg } from '../../shared/types/hostNavigation';
import type { CustomThemeState } from '../../shared/types/customTheme';
import type { TerminalSizeEvent } from '../../shared/types/terminalSize';

interface LogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  message: string;
  source?: string;
}

// Buffer analytics events that arrive before the renderer registers its callback.
// This prevents race conditions where main-process events (e.g. app_opened) are
// sent before the React useEffect listener is attached.
type AnalyticsEvent = { eventName: string; properties: JsonObject };
const analyticsEventBuffer: AnalyticsEvent[] = [];
let analyticsForwardCallback: ((event: AnalyticsEvent) => void) | null = null;

ipcRenderer.on('analytics:main-event', (_event: Electron.IpcRendererEvent, data: AnalyticsEvent) => {
  if (analyticsForwardCallback) {
    analyticsForwardCallback(data);
  } else {
    analyticsEventBuffer.push(data);
  }
});

interface DialogOptions {
  title?: string;
  defaultPath?: string;
  buttonLabel?: string;
  filters?: { name: string; extensions: string[] }[];
  properties?: string[];
}

interface DashboardUpdateData {
  type: 'status' | 'session' | 'project';
  projectId?: number;
  sessionId?: string;
  data: unknown;
}

interface GitStatusUpdateData {
  sessionId: string;
  gitStatus: {
    state: string;
    ahead?: number;
    behind?: number;
    additions?: number;
    deletions?: number;
    filesChanged?: number;
  };
}

interface SessionOutputData {
  sessionId: string;
  type: 'stdout' | 'stderr' | 'json' | 'error';
  data: unknown;
  timestamp: string;
  panelId?: string;
}

type TerminalOutputEvent = import('../../shared/types/panels').TerminalOutputEvent;

interface Folder {
  id: string;
  name: string;
  project_id: number;
  parent_folder_id?: string | null;
  display_order: number;
  created_at: string;
  updated_at: string;
}

interface VersionInfo {
  current: string;
  latest: string;
  hasUpdate: boolean;
  releaseUrl?: string;
  downloadUrl?: string;
  releaseNotes?: string;
}

interface UpdaterInfo {
  version: string;
  releaseDate?: string;
  releaseNotes?: string;
  path?: string;
  sha512?: string;
  size?: number;
}

// Increase max listeners for ipcRenderer to prevent warnings when many components listen to events
ipcRenderer.setMaxListeners(50);

// ptyHost renderer port wiring.
//
// Main posts `webContents.postMessage('ptyHost-port', null, [rendererPort])`
// after `did-finish-load`. The renderer end is a DOM-style `MessagePort` —
// use `.onmessage`, not `.on('message')`. The port CANNOT cross contextBridge
// directly, so we keep it in this preload-scoped closure and expose a typed
// function surface on `window.electronAPI.ptyHost` below.
//
// Terminal bytes do not use this port: they reach the renderer once, over the
// `terminal:output` channel, for ptyHost and legacy PTYs alike.
const ptyHostInboundSchema = boundary.object({
  type: boundary.literal('exit'),
  ptyId: boundary.string,
  exitCode: boundary.nullable(boundary.number),
  signal: boundary.nullable(boundary.number),
});

type PtyExitCallback = (exitCode: number | null, signal: number | null) => void;

let ptyHostPort: MessagePort | null = null;
const ptyExitSubscribers = new Map<string, Set<PtyExitCallback>>();

ipcRenderer.on('ptyHost-port', (event) => {
  const [port] = event.ports;
  if (!port) {
    console.error('[ptyHost] ptyHost-port IPC arrived with no port');
    return;
  }
  // Renderer-world MessagePort is DOM-style: use .start() + .onmessage.
  port.start();
  port.onmessage = (e: MessageEvent) => {
    let frame;
    try {
      frame = decodeBoundary(e.data, ptyHostInboundSchema);
    } catch {
      return;
    }
    const subs = ptyExitSubscribers.get(frame.ptyId);
    if (subs) {
      for (const cb of subs) {
        try {
          cb(frame.exitCode, frame.signal);
        } catch (err) {
          console.error('[ptyHost] exit subscriber threw', err);
        }
      }
    }
  };
  ptyHostPort = port;
});

// Channels main sends that reach the page as DOM CustomEvents of the same name, with the payload
// in `detail`: components listen with `window.addEventListener('panel:event', ...)`.
const DOM_EVENT_CHANNELS = [
  'panel:event',
  'project-script-changed',
  'project-script-closing',
  'script-session-changed',
  'script-closing',
  'browser-panel:popup-requested',
  // A call runs on a browser tab: its hidden page paints while it does (P4).
  'browser-panel:busy',
  // The browser tabs agents hold: their pages stay alive while hidden (P4).
  'browser-panel:held',
  // An agent clicked in a browser tab's page: draw its cursor there.
  'browser-panel:agent-cursor',
  // A browser tab's page took keyboard focus (a click inside it never reaches this DOM).
  'browser-panel:page-focused',
  // Escape pressed in a page (a browser tab's, an approval's) while the Pane find bar searching it is open.
  'browser-panel:find-escape',
  'browser-panel:file-refused',
  // A line under a browser tab's address bar: an app link to confirm, a sign-in sent out, a download.
  BROWSER_TAB_NOTICE_CHANNEL,
  // View live from a browser tab's page menu.
  BROWSER_VIEW_LIVE_CHANNEL,
  // A browser tab's zoom changed, and a zoom key meant for its page.
  BROWSER_PAGE_ZOOM_CHANNEL,
  BROWSER_PAGE_ZOOM_KEY_CHANNEL,
  // A docs page's link that opens a new window.
  'docs:open-link',
];
for (const channel of DOM_EVENT_CHANNELS) {
  ipcRenderer.on(channel, (_event, detail) => {
    try {
      window.dispatchEvent(new CustomEvent(channel, { detail }));
    } catch (e) {
      // Do not let event dispatch failures break the app
      console.error(`Failed to dispatch ${channel} to window:`, e);
    }
  });
}

// Bridge synthetic keydown events from main process (used for Ctrl+W interception
// and forwarding app hotkeys from webview panels whose keyboard events don't reach
// the renderer's window listener).
ipcRenderer.on('synthetic-keydown', (_event: Electron.IpcRendererEvent, data: ForwardedKey) => {
  try {
    const target = document.activeElement || document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', forwardedKeydownInit(data)));
  } catch (e) {
    console.error('Failed to dispatch synthetic-keydown to window:', e);
  }
});

// In development mode, capture console logs and send them to main process for Claude Code debugging
if (process.env.NODE_ENV !== 'production') {
  const originalConsole = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    info: console.info,
    debug: console.debug
  };

  // Override console methods to capture frontend logs
  (['log', 'warn', 'error', 'info', 'debug'] as const).forEach(level => {
    console[level] = (...args: Parameters<typeof console.log>) => {
      // Call original console first so they still appear in DevTools
      originalConsole[level](...args);
      
      // Send to main process for file logging
      try {
        invokeIpc('console:log', {
          level,
          args: args.map(arg => serializeConsoleArg(arg)),
          timestamp: new Date().toISOString(),
          source: 'renderer'
        });
      } catch (error) {
        // Don't break if IPC fails
        originalConsole.error('Failed to send console log to main process:', error);
      }
    };
  });
}

function serializeConsoleArg(arg: Parameters<typeof console.log>[number]): string {
  try {
    return decodeBoundary(arg, boundary.string);
  } catch {
    try {
      return JSON.stringify(arg, null, 2);
    } catch {
      return String(arg);
    }
  }
}

// Response type for IPC calls
interface IPCResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
}

function invokeIpc(channel: string, ...args: unknown[]) {
  if (isDaemonOwnedChannel(channel)) {
    return ipcRenderer.invoke('daemon:invoke', channel, ...args);
  }

  return ipcRenderer.invoke(channel, ...args);
}

/** A subscriber to one channel main sends on: it hands the payload to the callback and returns its unsubscribe. */
function on<Args extends unknown[] = []>(channel: string) {
  return (callback: (...args: Args) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, ...args: Args) => callback(...args);
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  };
}

/** The same for a callback that takes nothing, whatever main sends. */
const onSignal = (channel: string) => (callback: () => void): (() => void) => on(channel)(() => callback());

let machineEventListeners = 0;
let machineMirrorListeners = 0;

// Main has no network event; a reconnecting remote host retries when the renderer sees the network return.
window.addEventListener('online', () => ipcRenderer.send('remote-daemon:network-online'));

contextBridge.exposeInMainWorld('electronAPI', {
  /** The Profiles tab (T-63): this computer's Agent Farm plugins, their files and photos. */
  profiles: {
    list: (): Promise<IPCResponse> => ipcRenderer.invoke('profiles:list'),
    read: (plugin: string, file: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:read', plugin, file),
    save: (plugin: string, changes: { path: string; content: string }[]): Promise<IPCResponse> => ipcRenderer.invoke('profiles:save', plugin, changes),
    newProfile: (name: string, agent: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:new-profile', name, agent),
    newFile: (plugin: string, profile: string, kind: string, name: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:new-file', plugin, profile, kind, name),
    restore: (plugin: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:restore', plugin),
    photos: (): Promise<IPCResponse> => ipcRenderer.invoke('profiles:photos'),
    setPhoto: (ref: string, svg: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:set-photo', ref, svg),
    removePhoto: (ref: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:remove-photo', ref),
    setDetails: (plugin: string, profile: string, details: { title: string; description: string }): Promise<IPCResponse> => ipcRenderer.invoke('profiles:set-details', plugin, profile, details),
    parseYaml: (source: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:parse-yaml', source),
    dismissRecovery: (id: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:dismiss-recovery', id),
    openRecovery: (id: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:open-recovery', id),
    /** The gallery, when a registry is set: browsing, and installing exactly the version `galleryPreview` showed. */
    galleryState: (): Promise<IPCResponse> => ipcRenderer.invoke('profiles:gallery-state'),
    gallerySearch: (query: string, offset: number): Promise<IPCResponse> => ipcRenderer.invoke('profiles:gallery-search', query, offset),
    galleryPage: (profile: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:gallery-page', profile),
    galleryPreview: (profile: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:gallery-preview', profile),
    galleryAccept: (command: string, profile: string, fingerprint: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:gallery-accept', command, profile, fingerprint),
    galleryChange: (change: string, profile: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:gallery-change', change, profile),
    galleryMerge: (profile: string): Promise<IPCResponse> => ipcRenderer.invoke('profiles:gallery-merge', profile),
    syncStatus: (): Promise<IPCResponse> => ipcRenderer.invoke('profiles:sync-status'),
    syncNow: (): Promise<IPCResponse> => ipcRenderer.invoke('profiles:sync-now'),
    /** Each computer's sync state, whenever a sync starts or ends (T-63 PR 6). */
    onSyncStatus: on<[status: ProfileSyncStatus]>('profiles:sync-status'),
    /** A profile changed here: a save, or one that arrived from another computer. */
    onChanged: onSignal('profiles:changed'),
  },
  /** Settings → Secrets: this computer's Pane secret store. Values go in only; nothing returns one. */
  paneSecrets: {
    list: (): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:list'),
    set: (project: string, name: string, value: string, website?: PaneSecretWebsite, groups?: string[] | null): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:set', project, name, value, website, groups),
    edit: (project: string, name: string, edit: PaneSecretEdit): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:edit', project, name, edit),
    delete: (project: string, name: string): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:delete', project, name),
    setReference: (project: string, name: string, reference: string, website?: PaneSecretWebsite, groups?: string[] | null): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:set-reference', project, name, reference, website, groups),
    startLease: (request: SecretLeaseStartRequest): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:start-lease', request),
    endLease: (leaseId: string): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:end-lease', leaseId),
    endAllLeases: (): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:end-all-leases'),
    setLeaseLength: (project: string, lengthMs: number): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:set-lease-length', project, lengthMs),
    setMoveVault: (vault: string): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:set-move-vault', vault),
    listVaults: (): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:list-vaults'),
    moveToOnePassword: (project: string, name: string): Promise<IPCResponse> => ipcRenderer.invoke('pane-secrets:move-to-1password', project, name),
    /** Fires when leases start, renew or end here or on a machine this desktop follows. Carries no values. */
    onChanged: onSignal('pane-secrets:changed'),
  },
  /** The device tab (docs/DEVICES.md): the local screen, frames, and the person's own controls. */
  devices: {
    input: (panelId: string, input: DeviceInput): Promise<IPCResponse> => invokeIpc('devices:input', panelId, input),
    frame: (panelId: string, maxPx?: number): Promise<IPCResponse> => invokeIpc('devices:frame', panelId, maxPx),
    frameRate: (panelId: string): Promise<IPCResponse> => invokeIpc('devices:frame-rate', panelId),
    controls: (panelId: string): Promise<IPCResponse> => invokeIpc('devices:controls', panelId),
    capture: (panelId: string, image?: string): Promise<IPCResponse> => invokeIpc('devices:capture', panelId, image),
    stage: (panelId: string, agentPanelId: string, text: string): Promise<IPCResponse> => invokeIpc('devices:stage', panelId, agentPanelId, text),
    record: (panelId: string, action: 'start' | 'stop'): Promise<IPCResponse> => invokeIpc('devices:record', panelId, action),
    logs: (panelId: string, since: number): Promise<IPCResponse> => invokeIpc('devices:logs', panelId, since),
    driver: (panelId: string, who: 'person' | 'agent'): Promise<IPCResponse> => invokeIpc('devices:driver', panelId, who),
    visible: (panelId: string, clientId: string, visible: boolean): Promise<IPCResponse> => invokeIpc('devices:visible', panelId, clientId, visible),
    takeOver: (panelId: string): Promise<IPCResponse> => invokeIpc('devices:take-over', panelId),
    power: (panelId: string, action: 'boot' | 'restart' | 'shutdown'): Promise<IPCResponse> => invokeIpc('devices:power', panelId, action),
    settings: (): Promise<IPCResponse> => ipcRenderer.invoke('device-settings:get'),
    updateSettings: (patch: { enabled?: boolean; iosMachineId?: string | null; maxBooted?: number }): Promise<IPCResponse> => ipcRenderer.invoke('device-settings:update', patch),
  },
  /** Live dictation through the main process, which holds the key (main/src/ipc/dictationStream.ts). */
  dictationStream: {
    open: (): Promise<string> => ipcRenderer.invoke('dictation-stream:open'),
    send: (streamId: string, data: string | Uint8Array): void => ipcRenderer.send('dictation-stream:send', streamId, data),
    close: (streamId: string): void => ipcRenderer.send('dictation-stream:close', streamId),
    onMessage: on<[streamId: string, text: string]>('dictation-stream:message'),
    onClosed: on<[streamId: string]>('dictation-stream:closed'),
  },
  onNotesChanged: onSignal('notes:changed'),
  preferences: createPreferencesApi(invokeIpc),
  // Generic invoke method for direct IPC calls
  invoke: (channel: string, ...args: unknown[]) => invokeIpc(channel, ...args),
  
  // Basic app info
  getAppVersion: () => invokeIpc('get-app-version'),
  getPlatform: () => invokeIpc('get-platform'),
  isPackaged: () => invokeIpc('is-packaged'),

  // Window Controls Overlay: whether this window handed its title bar to the
  // page. Main decides (see shouldEnableWindowControlsOverlay) and passes the
  // answer through additionalArguments, so the renderer can branch on it during
  // its first render instead of awaiting IPC and flashing the wrong layout.
  windowControlsOverlayEnabled: process.argv.includes(WINDOW_CONTROLS_OVERLAY_ARG),
  appearanceSnapshot: decodeAppearanceSnapshotArg(process.argv),
  // The chat this launch reopens, drawn in the window's first frame (frontend/index.html).
  launchChat: decodeLaunchChatArg(process.argv),
  // This launch plays the first-launch animation (main decided; frontend/index.html puts up its ground).
  launchIntro: process.argv.includes(LAUNCH_INTRO_ARG),
  setTitleBarOverlay: (colors: WindowControlsOverlayColors): Promise<IPCResponse> =>
    invokeIpc('window:set-title-bar-overlay', colors),
  setBackgroundColor: (payload: { theme: ThemeChoice; color: string }): Promise<IPCResponse> =>
    invokeIpc('window:set-background-color', payload),
  // This machine's Custom theme (custom-theme.json); never the remote host's.
  customTheme: {
    get: (): Promise<IPCResponse<CustomThemeState>> => ipcRenderer.invoke('custom-theme:get'),
    reset: (): Promise<IPCResponse> => ipcRenderer.invoke('custom-theme:reset'),
  },
  // The first render with data: main then sends menu actions and pane:// links; see createWindow.
  notifyRendererReady: (): void => ipcRenderer.send('window:renderer-ready'),

  // Version checking
  checkForUpdates: (): Promise<IPCResponse> => invokeIpc('version:check-for-updates'),
  getVersionInfo: (): Promise<IPCResponse> => invokeIpc('version:get-info'),
  
  // Auto-updater
  updater: {
    getCapabilities: (): Promise<IPCResponse> => invokeIpc('updater:get-capabilities'),
    checkAndDownload: (): Promise<IPCResponse> => invokeIpc('updater:check-and-download'),
    downloadUpdate: (): Promise<IPCResponse> => invokeIpc('updater:download-update'),
    installUpdate: (): Promise<IPCResponse> => invokeIpc('updater:install-update'),
    copyUpdateCommand: (): Promise<IPCResponse> => invokeIpc('updater:copy-update-command'),
    openTerminalWithCommand: (): Promise<IPCResponse> => invokeIpc('updater:open-terminal-with-command'),
    getRestartState: (): Promise<IPCResponse<RestartToUpdateState>> => invokeIpc('updater:get-restart-state'),
    restartToUpdate: (source: RestartToUpdateSource): Promise<IPCResponse> => invokeIpc('updater:restart-to-update', source),
    snooze: (): Promise<IPCResponse<RestartToUpdateState>> => invokeIpc('updater:snooze'),
    setTonight: (enabled: boolean): Promise<IPCResponse<RestartToUpdateState>> => invokeIpc('updater:set-tonight', enabled),
    takeRestoreResult: (): Promise<IPCResponse<UpdateRestoreResult | null>> => invokeIpc('updater:take-restore-result'),
  },

  // System utilities
  openExternal: (url: string): Promise<IPCResponse> => invokeIpc('openExternal', url),
  openLocalPage: (fileUrl: string, panelId?: string): Promise<IPCResponse> => invokeIpc('openLocalPage', fileUrl, panelId),

  feedback: {
    submit: (request: SubmitFeedbackRequest): Promise<IPCResponse> => invokeIpc('feedback:submit', request),
  },

  diagnostics: {
    rendererFatal: (payload: {
      kind: string;
      message: string;
      stack?: string;
      componentStack?: string;
      url?: string;
      line?: number;
      column?: number;
    }): Promise<IPCResponse> => invokeIpc('diagnostics:renderer-fatal', payload),
  },

  // Files linked from approvals and to-dos (the channel keeps its old name for older phones and machines)
  documents: {
    readDoc: (file: string): Promise<LinkedDocument> => invokeIpc('autopilot:read-doc', file),
  },

  chatTab: {
    onReconnect: (callback: () => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: RemotePaneConnectionState) => { if (state.status === 'connected') callback(); };
      ipcRenderer.on('remote-daemon:connection-state-changed', listener);
      return () => ipcRenderer.removeListener('remote-daemon:connection-state-changed', listener);
    },
    create: (request: ChatTabCreate) => invokeIpc('chat-tab:create', request),
    switch: (panelId: string) => invokeIpc('chat-tab:switch', panelId),
    previewSessionSwitch: (sessionId: string) => invokeIpc('chat-tab:preview-session-switch', sessionId),
    switchSession: (sessionId: string, panelIds: string[]) => invokeIpc('chat-tab:switch-session', sessionId, panelIds),
    get: (panelId: string, limit?: number, options?: { start?: boolean }) => (options ? invokeIpc('chat-tab:get', panelId, limit ?? null, options) : invokeIpc('chat-tab:get', panelId, limit)),
    history: (panelId: string, before: number, limit: number) => invokeIpc('chat-tab:history', panelId, before, limit),
    send: (panelId: string, request: ChatTabSend) => invokeIpc('chat-tab:send', panelId, request),
    receipt: (panelId: string, operationId: string) => invokeIpc('chat-tab:receipt', panelId, operationId).then(receipt => receipt ?? undefined),
    unqueue: (panelId: string, operationId: string) => invokeIpc('chat-tab:unqueue', panelId, operationId),
    sendNow: (panelId: string, operationId: string) => invokeIpc('chat-tab:send-now', panelId, operationId),
    editQueued: (panelId: string, operationId: string, text: string) => invokeIpc('chat-tab:edit-queued', panelId, operationId, text),
    clear: (panelId: string) => invokeIpc('chat-tab:clear', panelId),
    stopTask: (panelId: string, taskId: string) => invokeIpc('chat-tab:stop-task', panelId, taskId),
    configure: (panelId: string, configId: string, value: string) => invokeIpc('chat-tab:configure', panelId, configId, value),
    cancel: (panelId: string) => invokeIpc('chat-tab:cancel', panelId),
    permission: (panelId: string, requestId: string, optionId: string) => invokeIpc('chat-tab:permission', panelId, requestId, optionId),
    answer: (panelId: string, questionId: string, response: ChatTabAnswer) => invokeIpc('chat-tab:answer', panelId, questionId, response),
    restart: (panelId: string) => invokeIpc('chat-tab:restart', panelId),
    conversations: (panelId: string) => invokeIpc('chat-tab:conversations', panelId),
    resume: (panelId: string, sessionId: string) => invokeIpc('chat-tab:resume', panelId, sessionId),
    dismissBanner: (panelId: string) => invokeIpc('chat-tab:dismiss-banner', panelId),
    files: (panelId: string, query: string) => invokeIpc('chat-tab:files', panelId, query),
    signIn: (panelId: string) => invokeIpc('chat-tab:sign-in', panelId),
    keys: () => invokeIpc('chat-tab:keys'),
    setKey: (agent: string, key: string | null) => invokeIpc('chat-tab:set-key', agent, key),
    agents: () => invokeIpc('chat-tab:agents'),
    profiles: () => invokeIpc('chat-tab:profiles'),
    registry: (refresh?: boolean) => invokeIpc('chat-tab:registry', refresh ?? false),
    installAgent: (id: string, options?: { allowUnverified?: boolean }) => invokeIpc('chat-tab:install-agent', id, options ?? {}),
    removeAgent: (id: string) => invokeIpc('chat-tab:remove-agent', id),
    onEvent: on<[event: ChatTabEvent]>('chat-tab:event'),
    onState: (callback: (view: ChatTabView) => void) => {
      // chat-tab:view carries every agent's view; a host from before it (remote mode) sends only
      // chat-tab:state. A view seen on both is harmless: the viewer keeps the newest.
      const listener = (_event: Electron.IpcRendererEvent, view: ChatTabView) => callback(view);
      ipcRenderer.on('chat-tab:view', listener);
      ipcRenderer.on('chat-tab:state', listener);
      return () => {
        ipcRenderer.removeListener('chat-tab:view', listener);
        ipcRenderer.removeListener('chat-tab:state', listener);
      };
    },
  },
  paneChat: {
    getOrCreate: (): Promise<IPCResponse> => invokeIpc('pane-chat:get-or-create'),
    setAgent: (agent: PaneChatAgent): Promise<IPCResponse> => invokeIpc('pane-chat:set-agent', agent),
    introOffer: (): Promise<IPCResponse<{ eligible: boolean; openingPromptAtLaunch: boolean }>> => invokeIpc('pane-chat:intro-offer'),
  },
  sshHosts: {
    list: (): Promise<IPCResponse> => invokeIpc('ssh-hosts:list'),
    open: (alias: string, newTab: boolean): Promise<IPCResponse> => invokeIpc('ssh-hosts:open', alias, newTab),
  },

  orchestrationSessions: {
    runtimes: (): Promise<IPCResponse> => invokeIpc('orchestration-sessions:runtimes'),
    // The renderer's list reads summaries (T-127); a Session's activity log and profile come with `get`.
    list: (): Promise<IPCResponse> => invokeIpc('orchestration-sessions:list', SESSION_LIST_SUMMARY),
    select: (selector: OrchestrationSessionSelector): Promise<IPCResponse> => invokeIpc('orchestration-sessions:select', selector, SESSION_LIST_SUMMARY),
    create: (input: OrchestrationSessionCreateInput): Promise<IPCResponse> => invokeIpc('orchestration-sessions:create', input, { chatTabs: true, chatAgents: true }),
    get: (selector: OrchestrationSessionSelector): Promise<IPCResponse> => invokeIpc('orchestration-sessions:get', selector, { chatTabs: true, chatAgents: true, computerTabs: true }),
    peek: (selector: OrchestrationSessionSelector): Promise<IPCResponse> => invokeIpc('orchestration-sessions:peek', selector, { chatTabs: true, chatAgents: true, computerTabs: true }),
    open: (selector: OrchestrationSessionSelector, options?: { select?: boolean }): Promise<IPCResponse> => invokeIpc('orchestration-sessions:open', selector, { chatTabs: true, chatAgents: true, computerTabs: true }, options ?? {}),
    update: (selector: OrchestrationSessionSelector, input: OrchestrationSessionUpdateInput): Promise<IPCResponse> => invokeIpc('orchestration-sessions:update', selector, input),
    reorder: (sessionIds: string[]): Promise<IPCResponse> => invokeIpc('orchestration-sessions:reorder', { sessionIds }, SESSION_LIST_SUMMARY),
    setAgent: (selector: OrchestrationSessionSelector, agent: PaneChatAgent): Promise<IPCResponse> => invokeIpc('orchestration-sessions:set-agent', selector, agent),
    switchProfile: (selector: OrchestrationSessionSelector, request: OrchestrationSessionProfileSwitchRequest): Promise<IPCResponse> => invokeIpc('orchestration-sessions:switch-profile', selector, request),
    reloadProfile: (selector: OrchestrationSessionSelector, request?: OrchestrationSessionProfileReloadRequest): Promise<IPCResponse> => invokeIpc('orchestration-sessions:reload-profile', selector, request),
    associate: (selector: OrchestrationSessionSelector, association: OrchestrationAssociationInput): Promise<IPCResponse> => invokeIpc('orchestration-sessions:associate', selector, association),
    detach: (selector: OrchestrationSessionSelector, paneId?: string): Promise<IPCResponse> => invokeIpc('orchestration-sessions:detach', selector, paneId),
    overview: (selector: OrchestrationSessionSelector): Promise<IPCResponse> => invokeIpc('orchestration-sessions:overview', selector),
    activityList: (): Promise<IPCResponse> => invokeIpc('orchestration-sessions:activity-list'),
    archivePreview: (selector: OrchestrationSessionSelector): Promise<IPCResponse> => invokeIpc('orchestration-sessions:archive-preview', selector),
    archive: (selector: OrchestrationSessionSelector, selection: OrchestrationSessionArchiveSelection): Promise<IPCResponse> => invokeIpc('orchestration-sessions:archive', selector, selection),
    snooze: (selector: OrchestrationSessionSelector, request: { until: number; message?: string }): Promise<IPCResponse> => invokeIpc('orchestration-sessions:snooze', selector, request),
    wake: (selector: OrchestrationSessionSelector): Promise<IPCResponse> => invokeIpc('orchestration-sessions:wake', selector),
    saveTrigger: (selector: OrchestrationSessionSelector, input: SessionTriggerInput & { id?: string }): Promise<IPCResponse> => invokeIpc('orchestration-sessions:save-trigger', selector, input),
    previewSchedule: (cron: string): Promise<IPCResponse> => invokeIpc('orchestration-sessions:preview-schedule', cron),
    deleteTrigger: (selector: OrchestrationSessionSelector, id: string): Promise<IPCResponse> => invokeIpc('orchestration-sessions:delete-trigger', selector, { id }),
    runTrigger: (selector: OrchestrationSessionSelector, id: string): Promise<IPCResponse> => invokeIpc('orchestration-sessions:run-trigger', selector, { id }),
    seeTrigger: (selector: OrchestrationSessionSelector, id: string): Promise<IPCResponse> => invokeIpc('orchestration-sessions:see-trigger', selector, { id }),
  },

  // The one-time dialog about loops that became Session triggers: this computer's only.
  movedLoops: {
    get: (): Promise<IPCResponse<MovedLoopsNotice | null>> => invokeIpc('moved-loops:get'),
    seen: (): Promise<IPCResponse> => invokeIpc('moved-loops:close'),
    onSeen: onSignal(MOVED_LOOPS_SEEN_EVENT),
  },

  // Session Groups: the tiles above the Sessions list (docs/SESSIONS.md)
  sessionGroups: {
    list: (): Promise<IPCResponse> => invokeIpc('session-groups:list'),
    create: (input: SessionGroupInput): Promise<IPCResponse> => invokeIpc('session-groups:create', input),
    update: (group: string, input: SessionGroupInput): Promise<IPCResponse> => invokeIpc('session-groups:update', { group }, input),
    delete: (group: string): Promise<IPCResponse> => invokeIpc('session-groups:delete', { group }),
    reorder: (ids: string[]): Promise<IPCResponse> => invokeIpc('session-groups:reorder', { ids }),
    assign: (sessionIds: string[], group: string | null, yes?: PaneCloudAsk[]): Promise<IPCResponse> => invokeIpc('session-groups:assign', { sessionIds, group, yes }),
  },

  // Pane Cloud: which Sessions are saved to an organization (docs/SESSIONS.md)
  paneCloud: {
    state: (refresh?: boolean): Promise<IPCResponse> => invokeIpc('pane-cloud:state', refresh),
    change: (change: PaneCloudChange, yes?: PaneCloudAsk[]): Promise<IPCResponse> => invokeIpc('pane-cloud:change', change, yes),
    signIn: (): Promise<IPCResponse> => invokeIpc('pane-cloud:sign-in'),
    signOut: (): Promise<IPCResponse> => invokeIpc('pane-cloud:sign-out'),
    deleteSaved: (sessions: string[], organization: string): Promise<IPCResponse> => invokeIpc('pane-cloud:delete-saved', { sessions, organization }),
    sessions: (request: SavedSessionsRequest): Promise<IPCResponse> => invokeIpc('pane-cloud:sessions', request),
    search: (request: SavedSearchRequest): Promise<IPCResponse> => invokeIpc('pane-cloud:search', request),
    session: (request: SavedSessionRequest): Promise<IPCResponse> => invokeIpc('pane-cloud:session', request),
    messages: (request: SavedMessagesRequest): Promise<IPCResponse> => invokeIpc('pane-cloud:messages', request),
    file: (request: SavedFileRequest): Promise<IPCResponse> => invokeIpc('pane-cloud:file', request),
  },

  // Claude and ChatGPT accounts: names, defaults and what each vendor's tool says; never a login.
  accounts: {
    list: (): Promise<IPCResponse> => invokeIpc('accounts:list'),
    status: (id: AccountId): Promise<IPCResponse> => invokeIpc('accounts:status', { id }),
    add: (vendor: AccountVendor, name: string): Promise<IPCResponse> => invokeIpc('accounts:add', { vendor, name }),
    rename: (id: AccountId, name: string): Promise<IPCResponse> => invokeIpc('accounts:rename', { id, name }),
    remove: (id: AccountId): Promise<IPCResponse> => invokeIpc('accounts:remove', { id }),
    setDefault: (id: AccountId): Promise<IPCResponse> => invokeIpc('accounts:set-default', { id }),
    signIn: (id: AccountId, paneId?: string): Promise<IPCResponse> => invokeIpc('accounts:sign-in', paneId ? { id, paneId } : { id }),
    startSignIn: (id: AccountId, elsewhere: boolean): Promise<IPCResponse> => invokeIpc('accounts:sign-in-start', { id, elsewhere }),
    readSignIn: (run: string, from: number): Promise<IPCResponse> => invokeIpc('accounts:sign-in-read', { run, from }),
    typeInSignIn: (run: string, data: string): Promise<IPCResponse> => invokeIpc('accounts:sign-in-type', run, data),
    stopSignIn: (run: string, keep = false): Promise<IPCResponse> => invokeIpc('accounts:sign-in-stop', { run, keep }),
    forTab: (panelId: string): Promise<IPCResponse> => invokeIpc('accounts:for-tab', { panelId }),
    leftBehind: (id: AccountId, sessionId?: string): Promise<IPCResponse> => invokeIpc('accounts:left-behind', sessionId ? { id, sessionId } : { id }),
  },

  // Token usage, cost and rate-limit reporting
  usage: {
    getReport: (request?: { fromMs?: number; toMs?: number; bucket?: 'hour' | 'day' }): Promise<IPCResponse> => invokeIpc('usage:get-report', request),
    getStatus: (): Promise<IPCResponse> => invokeIpc('usage:get-status'),
    rescan: (): Promise<IPCResponse> => invokeIpc('usage:rescan'),
  },

  // Bring sessions from other agent tools into Pane
  sessionImport: {
    scan: (): Promise<SessionImportScan> => invokeIpc('session-import:scan'),
    run: (keys: string[]): Promise<SessionImportRunResult> => invokeIpc('session-import:run', keys),
    progress: (): Promise<SessionImportProgress> => invokeIpc('session-import:progress'),
  },

  // Leaderboard opt-in and submission
  leaderboard: {
    getStatus: (): Promise<IPCResponse> => invokeIpc('leaderboard:get-status'),
    join: (): Promise<IPCResponse> => invokeIpc('leaderboard:join'),
    leave: (): Promise<IPCResponse> => invokeIpc('leaderboard:leave'),
    sendNow: (): Promise<IPCResponse> => invokeIpc('leaderboard:send-now'),
    fetch: (window?: '7d' | '30d'): Promise<IPCResponse> => invokeIpc('leaderboard:fetch', window),
  },

  // Image export (save-to-file / OS share sheet)
  export: {
    saveImage: (data: string, defaultFilename: string): Promise<IPCResponse> =>
      invokeIpc('export:save-image', data, defaultFilename),
    shareImage: (data: string, filename: string): Promise<IPCResponse> =>
      invokeIpc('export:share-image', data, filename),
  },

  // Settings › Import & Export: always this computer's setup
  setup: {
    summary: (): Promise<IPCResponse> => invokeIpc('setup:summary'),
    export: (sections: SetupSectionId[]): Promise<IPCResponse> => invokeIpc('setup:export', sections),
    chooseImport: (): Promise<IPCResponse> => invokeIpc('setup:choose-import'),
    preview: (file: SetupFile, fileName: string): Promise<IPCResponse> => invokeIpc('setup:preview', file, fileName),
  },

  // To-dos (D-409): every to-do on this machine
  todos: {
    snapshot: (): Promise<IPCResponse> => invokeIpc('todos:snapshot'),
    detail: (number: number): Promise<IPCResponse> => invokeIpc('todos:detail', number),
    create: (input: TodoCreateInput): Promise<IPCResponse> => invokeIpc('todos:create', input),
    act: (action: TodoAction): Promise<IPCResponse> => invokeIpc('todos:act', action),
  },
  // Agent-to-agent messages (T-104): one tab's messages, sent and received, newest first
  agentMessages: {
    forPanel: (panelId: string, page?: { before?: string | number; limit?: number }): Promise<IPCResponse> => invokeIpc('agent-messages:for-panel', panelId, page ?? {}),
  },
  // Mission Control — live overview of every agent pane across all sessions
  missionControl: {
    listAgents: (options?: { includeArchived?: boolean }): Promise<IPCResponse> => invokeIpc('mission-control:list-agents', options),
    snapshots: (request: { panelIds: string[]; maxLines?: number }): Promise<IPCResponse> => invokeIpc('mission-control:snapshots', request),
  },

  // Session management
  sessions: {
    getAll: (): Promise<IPCResponse> => invokeIpc('sessions:get-all'),
    getAllWithProjects: (): Promise<IPCResponse> => invokeIpc('sessions:get-all-with-projects'),
    getArchivedWithProjects: (): Promise<IPCResponse> => invokeIpc('sessions:get-archived-with-projects'),
    restore: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:restore', sessionId),
    get: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get', sessionId),
    create: (request: CreateSessionRequest): Promise<IPCResponse> => invokeIpc('sessions:create', request),
    delete: (sessionId: string, options?: { checked?: boolean }): Promise<IPCResponse> => invokeIpc('sessions:delete', sessionId, options),
    permanentDelete: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:permanent-delete', sessionId),
    permanentDeleteArchived: (): Promise<IPCResponse> => invokeIpc('sessions:permanent-delete-archived'),
    sendInput: (sessionId: string, input: string): Promise<IPCResponse> => invokeIpc('sessions:input', sessionId, input),
    continue: (sessionId: string, prompt?: string, model?: string): Promise<IPCResponse> => invokeIpc('sessions:continue', sessionId, prompt, model),
    getOutput: (sessionId: string, limit?: number): Promise<IPCResponse> => invokeIpc('sessions:get-output', sessionId, limit),
    getJsonMessages: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-json-messages', sessionId),
    getStatistics: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-statistics', sessionId),
    getConversation: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-conversation', sessionId),
    getConversationMessages: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-conversation-messages', sessionId),
    getConversationMessageCount: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-conversation-message-count', sessionId),
    generateCompactedContext: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:generate-compacted-context', sessionId),
    markViewed: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:mark-viewed', sessionId),
    stop: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:stop', sessionId),
    
    // Execution and Git operations
    getExecutions: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-executions', sessionId),
    getExecutionDiff: (sessionId: string, executionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-execution-diff', sessionId, executionId),
    gitCommit: (sessionId: string, message: string): Promise<IPCResponse> => invokeIpc('sessions:git-commit', sessionId, message),
    gitDiff: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:git-diff', sessionId),
    getDiffManifest: (sessionId: string, scope: DiffScope): Promise<IPCResponse> => invokeIpc('sessions:get-diff-manifest', sessionId, scope),
    getFileDiff: (sessionId: string, scope: DiffScope, request: FileDiffRequest): Promise<IPCResponse> => invokeIpc('sessions:get-file-diff', sessionId, scope, request),

    // Main repo session
    getOrCreateMainRepoSession: (projectId: number): Promise<IPCResponse> => invokeIpc('sessions:get-or-create-main-repo', projectId),
    
    // Script operations
    hasRunScript: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:has-run-script', sessionId),
    runScript: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:run-script', sessionId),
    stopScript: (sessionId?: string): Promise<IPCResponse> => invokeIpc('sessions:stop-script', sessionId),
    runTerminalCommand: (sessionId: string, command: string): Promise<IPCResponse> => invokeIpc('sessions:run-terminal-command', sessionId, command),
    sendTerminalInput: (sessionId: string, data: string): Promise<IPCResponse> => invokeIpc('sessions:send-terminal-input', sessionId, data),
    preCreateTerminal: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:pre-create-terminal', sessionId),
    resizeTerminal: (sessionId: string, cols: number, rows: number): Promise<IPCResponse> => invokeIpc('sessions:resize-terminal', sessionId, cols, rows),
    
    // Prompt operations
    getPrompts: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-prompts', sessionId),
    
    // Git rebase operations
    rebaseMainIntoWorktree: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:rebase-main-into-worktree', sessionId),
    abortRebaseAndUseClaude: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:abort-rebase-and-use-claude', sessionId),
    squashAndRebaseToMain: (sessionId: string, commitMessage: string): Promise<IPCResponse> => invokeIpc('sessions:squash-and-rebase-to-main', sessionId, commitMessage),
    rebaseToMain: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:rebase-to-main', sessionId),
    
    // Git pull/push operations
    gitPull: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:git-pull', sessionId),
    gitPush: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:git-push', sessionId),
    gitFetch: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:git-fetch', sessionId),
    gitStash: (sessionId: string, message?: string): Promise<IPCResponse> => invokeIpc('sessions:git-stash', sessionId, message),
    gitStashPop: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:git-stash-pop', sessionId),
    gitSoftReset: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:git-soft-reset', sessionId),
    gitStageAndCommit: (sessionId: string, message: string): Promise<IPCResponse> => invokeIpc('sessions:git-stage-and-commit', sessionId, message),
    hasStash: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:has-stash', sessionId),
    setUpstream: (sessionId: string, remoteBranch: string): Promise<IPCResponse> => invokeIpc('sessions:set-upstream', sessionId, remoteBranch),
    getUpstream: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-upstream', sessionId),
    getRemoteBranches: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-remote-branches', sessionId),
    getGitStatus: (sessionId: string, nonBlocking?: boolean, isInitialLoad?: boolean): Promise<IPCResponse> => invokeIpc('sessions:get-git-status', sessionId, nonBlocking, isInitialLoad),
    getLastCommits: (sessionId: string, count: number): Promise<IPCResponse> => invokeIpc('sessions:get-last-commits', sessionId, count),
    getGitGraph: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-git-graph', sessionId),

    // Git operation helpers
    hasChangesToRebase: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:has-changes-to-rebase', sessionId),
    getGitCommands: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-git-commands', sessionId),
    generateName: (prompt: string): Promise<IPCResponse> => invokeIpc('sessions:generate-name', prompt),
    rename: (sessionId: string, newName: string): Promise<IPCResponse> => invokeIpc('sessions:rename', sessionId, newName),
    toggleFavorite: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:toggle-favorite', sessionId),

    // Resume session operations
    getResumable: (): Promise<IPCResponse> => invokeIpc('sessions:get-resumable'),
    resumeInterrupted: (sessionIds: string[]): Promise<IPCResponse> => invokeIpc('sessions:resume-interrupted', sessionIds),
    dismissInterrupted: (sessionIds: string[]): Promise<IPCResponse> => invokeIpc('sessions:dismiss-interrupted', sessionIds),
    
    // IDE operations
    openIDE: (sessionId: string, ideKey?: string): Promise<IPCResponse> => invokeIpc('sessions:open-ide', sessionId, ideKey),
    
    // Reorder operations
    reorder: (sessionOrders: Array<{ id: string; displayOrder: number }>): Promise<IPCResponse> => invokeIpc('sessions:reorder', sessionOrders),
    reorderInProject: (projectId: number, paneIds: string[]): Promise<IPCResponse> => invokeIpc('sessions:reorder-in-project', { projectId, paneIds }),
    sortPanes: (order: 'newest' | 'oldest'): Promise<IPCResponse> => invokeIpc('sessions:sort-panes', { order }),
    getPaneOrder: (): Promise<IPCResponse> => invokeIpc('sessions:get-pane-order'),
    
    // Image operations
    saveImages: (sessionId: string, images: Array<{ name: string; dataUrl: string; type: string }>): Promise<string[]> => invokeIpc('sessions:save-images', sessionId, images),
    
    // Text file operations
    saveLargeText: (sessionId: string, text: string): Promise<string> => invokeIpc('sessions:save-large-text', sessionId, text),
    
    // Log operations
    getLogs: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:get-logs', sessionId),
    clearLogs: (sessionId: string): Promise<IPCResponse> => invokeIpc('sessions:clear-logs', sessionId),
  },

  // Project management
  projects: {
    getAll: (): Promise<IPCResponse> => invokeIpc('projects:get-all'),
    getActive: (): Promise<IPCResponse> => invokeIpc('projects:get-active'),
    create: (projectData: CreateProjectRequest): Promise<IPCResponse> => invokeIpc('projects:create', projectData),
    activate: (projectId: string): Promise<IPCResponse> => invokeIpc('projects:activate', projectId),
    update: (projectId: string, updates: UpdateProjectRequest): Promise<IPCResponse> => invokeIpc('projects:update', projectId, updates),
    delete: (projectId: string): Promise<IPCResponse> => invokeIpc('projects:delete', projectId),
    detectBranch: (path: string): Promise<IPCResponse> => invokeIpc('projects:detect-branch', path),
    reorder: (projectOrders: Array<{ id: number; displayOrder: number }>): Promise<IPCResponse> => invokeIpc('projects:reorder', projectOrders),
    listBranches: (projectId: string): Promise<IPCResponse> => invokeIpc('projects:list-branches', projectId),
    refreshGitStatus: (projectId: number): Promise<IPCResponse> => invokeIpc('projects:refresh-git-status', projectId),
    runScript: (projectId: number): Promise<IPCResponse> => invokeIpc('projects:run-script', projectId),
    getRunningScript: (): Promise<IPCResponse> => invokeIpc('projects:get-running-script'),
    stopScript: (projectId?: number): Promise<IPCResponse> => invokeIpc('projects:stop-script', projectId),
    /**
     * Detects the project's config file (pane.json, conductor.json, .gitpod.yml, or
     * devcontainer.json) and returns a `DetectedProjectConfig` with `setup`, `run`,
     * and `archive` script strings plus a `source` label (e.g. "pane.json").
     * Used by ProjectSettings to show "From <source>" badges on script fields.
     * Reads from the project's main working directory, not a session worktree.
     */
    detectConfig: (projectId: string): Promise<IPCResponse> => invokeIpc('projects:detect-config', projectId),
    /**
     * Resolves which run script should execute for a specific session.
     * Checks (in order): DB `project.run_script`, then config-file detection from the
     * session's worktree path (so branch-local pane.json changes are honoured), then
     * a `scripts/pane-run-script.js` file in the worktree.
     * Returns `{ command, source }` or null if nothing is configured.
     * Used by `PanelTabBar` to start/stop the dev server for a session.
     */
    resolveRunScript: (sessionId: string): Promise<IPCResponse> => invokeIpc('projects:resolve-run-script', sessionId),
    /** The project's environment variables. Pane secret and keychain variables carry only their reference, never the value. */
    getEnvVars: (projectId: number): Promise<IPCResponse> => invokeIpc('projects:get-env-vars', projectId),
    /** Replace the project's environment variables. A typed secret is stored as a Pane secret and dropped. */
    setEnvVars: (projectId: number, variables: ProjectEnvVarInput[]): Promise<IPCResponse> => invokeIpc('projects:set-env-vars', projectId, variables),
  },

  // Git operations
  git: {
    detectBranch: (path: string): Promise<IPCResponse<string>> => invokeIpc('projects:detect-branch', path),
    cancelStatusForProject: (projectId: number): Promise<{ success: boolean; error?: string }> => invokeIpc('git:cancel-status-for-project', projectId),
    executeProject: (projectId: number, args: string[]): Promise<IPCResponse> => invokeIpc('git:execute-project', { projectId, args }),
    cloneRepo: (url: string, destDir: string): Promise<IPCResponse> => invokeIpc('git:clone-repo', url, destDir),
  },

  // Folders
  folders: {
    getByProject: (projectId: number): Promise<IPCResponse> => invokeIpc('folders:get-by-project', projectId),
    create: (name: string, projectId: number, parentFolderId?: string | null): Promise<IPCResponse> => invokeIpc('folders:create', name, projectId, parentFolderId),
    update: (folderId: string, updates: { name?: string; display_order?: number; parent_folder_id?: string | null }): Promise<IPCResponse> => invokeIpc('folders:update', folderId, updates),
    delete: (folderId: string): Promise<IPCResponse> => invokeIpc('folders:delete', folderId),
    reorder: (projectId: number, folderOrders: Array<{ id: string; displayOrder: number }>): Promise<IPCResponse> => invokeIpc('folders:reorder', projectId, folderOrders),
    moveSession: (sessionId: string, folderId: string | null): Promise<IPCResponse> => invokeIpc('folders:move-session', sessionId, folderId),
    move: (folderId: string, parentFolderId: string | null): Promise<IPCResponse> => invokeIpc('folders:move', folderId, parentFolderId),
  },

  // Configuration
  config: {
    get: (): Promise<IPCResponse<AppConfig>> => invokeIpc('config:get'),
    update: (updates: UpdateConfigRequest): Promise<IPCResponse> => invokeIpc('config:update', updates),
    getSessionPreferences: (): Promise<IPCResponse> => invokeIpc('config:get-session-preferences'),
    updateSessionPreferences: (preferences: AppConfig['sessionCreationPreferences']): Promise<IPCResponse> => invokeIpc('config:update-session-preferences', preferences),
    getMonospaceFonts: (): Promise<IPCResponse> => invokeIpc('config:get-monospace-fonts'),
    chooseApnsKey: (): Promise<IPCResponse<{ privateKey: string; keyId: string | null } | null>> => invokeIpc('dialog:open-apns-key'),
    checkDeepgramKey: (key: string): Promise<VoiceKeyCheck> => invokeIpc('config:check-deepgram-key', key),
  },

  remoteDaemon: {
    restoreComplete: (restoreId: number, error?: string, phases?: RestorePhase[]): Promise<void> => ipcRenderer.invoke('remote-daemon:restore-complete', restoreId, error, phases),
    /** The renderer now handles restorations; main resends one it sent too early. */
    restoreReady: (): void => ipcRenderer.send('remote-daemon:restore-ready'),
    getConfig: (): Promise<IPCResponse<RemoteDaemonConfig>> => invokeIpc('remote-daemon:get-config'),
    getConnectionState: (): Promise<IPCResponse<RemotePaneConnectionState>> => invokeIpc('remote-daemon:get-connection-state'),
    getHostState: (): Promise<IPCResponse<RemoteDaemonHostRuntimeState>> => invokeIpc('remote-daemon:get-host-state'),
    setupHost: (input: RemoteHostSetupRequest): Promise<IPCResponse<RemoteHostSetupResult>> =>
      invokeIpc('remote-daemon:setup-host', input),
    getInteractiveSetupCommand: (input: RemoteHostSetupRequest): Promise<IPCResponse<RemoteHostSetupTerminalCommandResult>> =>
      invokeIpc('remote-daemon:get-interactive-setup-command', input),
    getInteractiveClientSetupCommand: (): Promise<IPCResponse<RemoteHostSetupTerminalCommandResult>> =>
      invokeIpc('remote-daemon:get-interactive-client-setup-command'),
    createConnectionPair: (input: { label: string; baseUrl: string }): Promise<IPCResponse<RemoteDaemonConnectionPair>> =>
      invokeIpc('remote-daemon:create-connection-pair', input),
    createHostConnectionCode: (input?: { label?: string }): Promise<IPCResponse<RemoteHostConnectionCodeResult>> =>
      invokeIpc('remote-daemon:create-host-connection-code', input),
    updateHostConfig: (updates: Partial<RemoteDaemonHostConfig>): Promise<IPCResponse<RemoteDaemonHostConfig>> =>
      invokeIpc('remote-daemon:update-host-config', updates),
    clearHostAccess: (): Promise<IPCResponse<RemoteDaemonConfig['host']>> =>
      invokeIpc('remote-daemon:clear-host-access'),
    disconnectHostClients: (clientIds?: string[]): Promise<IPCResponse<{ disconnectedCount: number }>> =>
      invokeIpc('remote-daemon:disconnect-host-clients', clientIds),
    upsertClientRecord: (record: RemoteDaemonClientRecord): Promise<IPCResponse<RemoteDaemonClientRecord[]>> =>
      invokeIpc('remote-daemon:upsert-client-record', record),
    deleteClientRecord: (clientId: string): Promise<IPCResponse<RemoteDaemonClientRecord[]>> =>
      invokeIpc('remote-daemon:delete-client-record', clientId),
    upsertConnectionProfile: (profile: RemotePaneConnectionProfile): Promise<IPCResponse<RemotePaneConnectionProfile[]>> =>
      invokeIpc('remote-daemon:upsert-connection-profile', profile),
    importConnectionCode: (code: string, options?: { connect?: boolean }): Promise<IPCResponse<RemoteDaemonImportResult>> =>
      invokeIpc('remote-daemon:import-connection-code', {
        code,
        connect: options?.connect,
      }),
    deleteConnectionProfile: (profileId: string): Promise<IPCResponse<RemoteDaemonClientSettings>> =>
      invokeIpc('remote-daemon:delete-connection-profile', profileId),
    updateClientState: (updates: Partial<Pick<RemoteDaemonClientSettings, 'activeProfileId' | 'mode'>>): Promise<IPCResponse<RemoteDaemonClientSettings>> =>
      invokeIpc('remote-daemon:update-client-state', updates),
    getWorkspaceAccess: (): Promise<IPCResponse<WorkspaceAccessSummary>> => invokeIpc('remote-daemon:get-workspace-access'),
    updateWorkspaceAccess: (update: WorkspaceAccessUpdate): Promise<IPCResponse<WorkspaceAccessSummary>> =>
      invokeIpc('remote-daemon:update-workspace-access', update),
    listTailnetMachines: (): Promise<IPCResponse<TailnetMachineList>> => invokeIpc('remote-daemon:list-tailnet-machines'),
    getGlasses: (): Promise<IPCResponse<GlassesAccessState>> => invokeIpc('remote-daemon:get-glasses'),
    revokeGlasses: (id: string): Promise<IPCResponse<GlassesAccessState>> => invokeIpc('remote-daemon:revoke-glasses', id),
    revokeGlassesEverywhere: (phoneId: string): Promise<IPCResponse<GlassesRevokeEverywhereResult>> =>
      invokeIpc('remote-daemon:revoke-glasses-everywhere', phoneId),
    setGlassesOrigin: (update: { origin: string; allowed: boolean }): Promise<IPCResponse<GlassesAccessState>> =>
      invokeIpc('remote-daemon:set-glasses-origin', update),
    saveTailnetMachine: (input: { name: string; password?: string }): Promise<IPCResponse<RemotePaneConnectionProfile>> =>
      invokeIpc('remote-daemon:save-tailnet-machine', input),
    runCheckFix: (checkId: number, stage: RemoteConnectionCheckStage): Promise<IPCResponse<RemotePaneConnectionState>> =>
      invokeIpc('remote-daemon:run-check-fix', { checkId, stage }),
    cancelSwitch: (computerId: string): Promise<IPCResponse<{ cancelled: boolean; outcome?: 'cancelled' | 'committed' | 'nothing' }>> =>
      invokeIpc('remote-daemon:cancel-switch', computerId),
    onSetupProgress: on<[progress: RemoteHostSetupProgress]>('remote-daemon:setup-progress'),
    onConnectionStateChanged: on<[state: RemotePaneConnectionState]>('remote-daemon:connection-state-changed'),
    onHostStateChanged: on<[state: RemoteDaemonHostRuntimeState]>('remote-daemon:host-state-changed'),
  },

  // Prompts
  prompts: {
    getAll: (): Promise<IPCResponse> => invokeIpc('prompts:get-all'),
    getByPromptId: (promptId: string): Promise<IPCResponse> => invokeIpc('prompts:get-by-id', promptId),
  },

  // File operations
  file: {
    listProject: (projectId: number, path?: string): Promise<IPCResponse> => invokeIpc('file:list-project', { projectId, path }),
    readProject: (projectId: number, filePath: string): Promise<IPCResponse> => invokeIpc('file:read-project', { projectId, filePath }),
    writeProject: (projectId: number, filePath: string, content: string): Promise<IPCResponse> => invokeIpc('file:write-project', { projectId, filePath, content }),
  },

  // Dialog
  dialog: {
    openFile: (options?: DialogOptions): Promise<IPCResponse<string | null>> => invokeIpc('dialog:open-file', options),
    openDirectory: (options?: DialogOptions): Promise<IPCResponse<string | null>> => invokeIpc('dialog:open-directory', options),
  },

  // Permissions
  permissions: {
    respond: (requestId: string, response: PermissionResponse): Promise<IPCResponse> => invokeIpc('permission:respond', requestId, response),
    getPending: (): Promise<IPCResponse<PermissionRequest[]>> => invokeIpc('permission:getPending'),
  },

  // Dashboard
  dashboard: {
    getProjectStatus: (projectId: number): Promise<IPCResponse> => invokeIpc('dashboard:get-project-status', projectId),
    getProjectStatusProgressive: (projectId: number): Promise<IPCResponse> => invokeIpc('dashboard:get-project-status-progressive', projectId),
    onUpdate: on<[data: DashboardUpdateData]>('dashboard:update'),
    onSessionUpdate: on<[data: DashboardUpdateData]>('dashboard:session-update'),
  },

  // Onboarding
  onboarding: {
    detectEnvironment: (): Promise<IPCResponse> => invokeIpc('onboarding:detect-environment'),
    getGitHubAuthCommand: (): Promise<IPCResponse> => invokeIpc('onboarding:get-github-auth-command'),
    openGitHubAuthTerminal: (): Promise<IPCResponse> => invokeIpc('onboarding:open-github-auth-terminal'),
    startGitHubAuthTerminal: (cols?: number, rows?: number): Promise<IPCResponse> => invokeIpc('onboarding:start-github-auth-pty', cols, rows),
    writeGitHubAuthTerminal: (terminalId: string, data: string): Promise<IPCResponse> => invokeIpc('onboarding:write-github-auth-pty', terminalId, data),
    resizeGitHubAuthTerminal: (terminalId: string, cols: number, rows: number): Promise<IPCResponse> => invokeIpc('onboarding:resize-github-auth-pty', terminalId, cols, rows),
    killGitHubAuthTerminal: (terminalId: string): Promise<IPCResponse> => invokeIpc('onboarding:kill-github-auth-pty', terminalId),
    onGitHubAuthTerminalOutput: on<[data: { terminalId: string; data: string }]>('onboarding:github-auth-pty-output'),
    onGitHubAuthTerminalExit: on<[data: { terminalId: string; exitCode: number; signal: number | null }]>('onboarding:github-auth-pty-exit'),
    setupDefaultRepo: (): Promise<IPCResponse> => invokeIpc('onboarding:setup-default-repo'),
    findRepos: (): Promise<IPCResponse> => invokeIpc('onboarding:find-repos'),
    findWslRepos: (distro: string): Promise<IPCResponse> => invokeIpc('onboarding:find-wsl-repos', distro),
    checkFolder: (folder: string): Promise<IPCResponse> => invokeIpc('onboarding:check-folder', folder),
    findAgents: (): Promise<IPCResponse> => invokeIpc('onboarding:find-agents'),
    firstSteps: (): Promise<IPCResponse> => invokeIpc('onboarding:first-steps'),
    supportProject: (): Promise<IPCResponse> => invokeIpc('onboarding:support-project'),
  },

  // UI State management
  uiState: {
    getExpanded: (): Promise<IPCResponse> => invokeIpc('ui-state:get-expanded'),
    saveExpanded: (projectIds: number[], folderIds: string[]): Promise<IPCResponse> => invokeIpc('ui-state:save-expanded', projectIds, folderIds),
    saveExpandedProjects: (projectIds: number[]): Promise<IPCResponse> => invokeIpc('ui-state:save-expanded-projects', projectIds),
    saveExpandedFolders: (folderIds: string[]): Promise<IPCResponse> => invokeIpc('ui-state:save-expanded-folders', folderIds),
    saveSessionSortAscending: (ascending: boolean): Promise<IPCResponse> => invokeIpc('ui-state:save-session-sort-ascending', ascending),
    saveSidebarSectionExpanded: (section: 'pinned' | 'repositories' | 'sshHosts' | 'sessions' | 'inGroups' | 'archived', expanded: boolean): Promise<IPCResponse> => invokeIpc('ui-state:save-sidebar-section-expanded', section, expanded),
    saveExpandedSessions: (sessionIds: string[]): Promise<IPCResponse> => invokeIpc('ui-state:save-expanded-sessions', sessionIds),
    saveExpandedArchivedProjects: (projectIds: number[]): Promise<IPCResponse> => invokeIpc('ui-state:save-expanded-archived-projects', projectIds),
    // Per-host navigation memory. The caller names the host because the renderer
    // can still be showing the outgoing host while main has switched runtimes.
    getNavigationMemory: (hostId: string | null): Promise<IPCResponse> => invokeIpc('ui-state:get-navigation-memory', hostId),
    saveNavigationMemory: (hostId: string | null, memory: HostNavigationMemory): Promise<IPCResponse> => invokeIpc('ui-state:save-navigation-memory', hostId, memory),
    // The chat tab a launch reopens, or null for Home.
    getLaunchChat: (): Promise<IPCResponse> => invokeIpc('ui-state:get-launch-chat'),
    // Per-host Session tiling, the layout counterpart of navigation memory.
    getSessionWorkspaceLayout: (hostId: string | null): Promise<IPCResponse> => invokeIpc('ui-state:get-session-workspace-layout', hostId),
    saveSessionWorkspaceLayout: (hostId: string | null, layout: SessionWorkspaceLayout | null): Promise<IPCResponse> => invokeIpc('ui-state:save-session-workspace-layout', hostId, layout),
    // Per-host, per-Pane split and tabs this desktop last showed.
    getPaneLayout: (hostId: string | null, paneId: string): Promise<IPCResponse> => invokeIpc('ui-state:get-pane-layout', hostId, paneId),
    savePaneLayout: (hostId: string | null, paneId: string, layout: SessionPanelLayout | null): Promise<IPCResponse> => invokeIpc('ui-state:save-pane-layout', hostId, paneId, layout),
  },

  // Event listeners for real-time updates
  events: {
    /** Config changed in main (Settings, another window, or a hand edit of config.json). */
    onCustomThemeUpdated: on<[state: CustomThemeState]>('custom-theme:updated'),
    onConfigUpdated: on<[config: AppConfig]>('config:updated'),
    onPermissionRequest: on<[request: PermissionRequest]>('permission:request'),
    onPermissionResolved: on<[event: PermissionResolvedEvent]>('permission:resolved'),
    // Session events
    onSessionCreationFailed: on<[failure: { name: string; error: string }]>('session:creation-failed'),
    onSessionCreated: on<[session: Session]>('session:created'),
    onSessionUpdated: on<[session: Session]>('session:updated'),
    onArchiveProgress: on<[progress: ArchiveProgressSnapshot]>('archive:progress'),
    onListeningPortsChanged: on<[snapshot: ListeningPortsSnapshot]>('ports:changed'),
    /** This computer's relay (QR pairing) moved to a new phase. */
    onRelayStatusChanged: on<[status: RelayStatus]>('relay:status-changed'),
    /** A phone or computer used this computer's pairing code or link. */
    onRelayPaired: on<[event: RelayPairedEvent]>('relay:paired'),
    /** A `pane://pair` link reached this Pane: the renderer shows its confirm page. */
    onRelayLinkOpened: on<[event: RelayLinkOpenedEvent]>('relay:link-opened'),
    /** A `pane://new` link asks the person to start an agent: the renderer shows the confirm dialog. */
    onStartLinkRequest: on<[request: StartLinkRequest]>(START_LINK_REQUEST_CHANNEL),
    /** A step of Add a device › SSH connecting a host. */
    onSshRouteProgress: on<[progress: SshRouteProgress]>('ssh:route-progress'),
    onPaneOpenLink: on<[target: PaneLinkTarget]>('pane:open-link'),
    onRemoteSettingsChanged: onSignal('remote:settings-changed'),
    onSessionGroupsChanged: onSignal('session-groups:changed'),
    onPaneCloudChanged: onSignal('pane-cloud:changed'),
    onAccountsChanged: onSignal('accounts:changed'),
    onTodosChanged: onSignal('todos:changed'),
    onAgentMessagesChanged: onSignal('agent-messages:changed'),
    onPaneFocusRequested: on<[data: RunpanePaneFocusRequestedEvent]>('pane:focus-requested'),
    onSessionDeleted: on<[session: Pick<Session, 'id'>]>('session:deleted'),
    onSessionsLoaded: on<[sessions: Session[]]>('sessions:loaded'),
    onSessionFilesChanged: on<[data: { sessionId: string; paths: string[] | null }]>('session:files-changed'),
    onGitStatusUpdated: on<[data: GitStatusUpdateData]>('git-status-updated'),
    onGitStatusLoading: on<[data: { sessionId: string }]>('git-status-loading'),
    onSessionOutput: on<[output: SessionOutputData]>('session:output'),
    onSessionLog: on<[data: LogEntry]>('session-log'),
    onSessionLogsCleared: on<[data: { sessionId: string }]>('session-logs-cleared'),
    onSessionOutputAvailable: on<[info: { sessionId: string; hasNewOutput: boolean }]>('session:output-available'),
    onOrchestrationSessionsChanged: on<[change: { sessionId: string; kind: string; selectionChanged?: boolean }]>('orchestration-sessions:changed'),
    onOrchestrationSessionActivity: on<[activity: SessionActivity]>('orchestration-sessions:activity'),
    onOrchestrationSessionsOverviewUpdated: on<[change: { sessionId?: string; panelId?: string; state?: string }]>('orchestration-sessions:overview-updated'),
    
    // Project events
    onProjectUpdated: on<[project: Project]>('project:updated'),
    onProjectListChanged: onSignal('project:list-changed'),
    
    // Panel events
    // The host or an agent brought a tab forward; act only when showing that Pane.
    onPanelActivationRequested: on<[request: PanelActivationRequest]>('panel:activeChanged'),
    onPanelCreated: on<[panel: ToolPanel]>('panel:created'),
    onPanelUpdated: on<[panel: ToolPanel]>('panel:updated'),
    onPanelDeleted: on<[data: { panelId: string; sessionId: string }]>('panel:deleted'),
    onPanelActivityStatus: on<[data: { panelId: string; sessionId: string; status: 'active' | 'idle'; lastActivityAt?: string }]>('panel:activityStatus'),
    onPanelAgentStatus: on<[data: PanelAgentStatusEvent]>('panel:agentStatus'),
    
    // Folder events
    onFolderCreated: on<[folder: Folder]>('folder:created'),
    onFolderUpdated: on<[folder: Folder]>('folder:updated'),
    onFolderDeleted: on<[folderId: string]>('folder:deleted'),
    
    // Panel events
    onPanelPromptAdded: on<[data: { panelId: string; content: string }]>('panel:prompt-added'),
    
    onPanelResponseAdded: on<[data: { panelId: string; content: string }]>('panel:response-added'),
    
    onTerminalOutput: on<[output: TerminalOutputEvent]>('terminal:output'),

    onTerminalRelaunched: on<[data: { sessionId: string; panelId: string }]>('terminal:relaunched'),

    onTerminalSize: on<[size: TerminalSizeEvent]>('terminal:size'),

    onTerminalCliReady: on<[data: { panelId: string }]>('terminal:cliReady'),

    onTerminalExited: on<[data: { sessionId: string; panelId: string; exitCode: number; signal: number | null }]>('terminal:exited'),

    onTerminalAlternateScreen: on<[data: { panelId: string; active: boolean }]>('terminal:alternateScreen'),

    // Fired once per terminal spawn when the `usePtyHost` setting is on and
    // the ptyHost supervisor is live. Carries the host-allocated `ptyId` so
    // `TerminalPanel.tsx` can ack flow-control bytes over the ptyHost port.
    // Fires again on auto-reattach after a supervisor restart with the new ptyId.
    onTerminalPtyReady: on<[data: { sessionId: string; panelId: string; ptyId: string }]>('terminal:ptyReady'),

    // Spotlight events
    onSpotlightStatusChanged: on<[data: { sessionId: string; projectId: number; active: boolean }]>('spotlight:status-changed'),
    onSpotlightSyncError: on<[data: { sessionId: string; projectId: number; error: string }]>('spotlight:sync-error'),
    onSpotlightTamperDetected: on<[data: { sessionId: string; projectId: number; message: string }]>('spotlight:tamper-detected'),

    // Generic event cleanup
    removeAllListeners: (channel: string) => {
      ipcRenderer.removeAllListeners(channel);
    },
    
    // Main process logging
    onMainLog: on<[level: string, message: string]>('main-log'),

    // Version updates
    onVersionUpdateAvailable: on<[versionInfo: VersionInfo]>('version:update-available'),
    
    // Auto-updater events
    onUpdaterCheckingForUpdate: onSignal('updater:checking-for-update'),
    onUpdaterUpdateAvailable: on<[info: UpdaterInfo]>('updater:update-available'),
    onUpdaterUpdateNotAvailable: on<[info: UpdaterInfo]>('updater:update-not-available'),
    onUpdaterDownloadProgress: on<[progressInfo: { percent: number; bytesPerSecond: number; total: number; transferred: number }]>('updater:download-progress'),
    onUpdaterUpdateDownloaded: on<[info: UpdaterInfo]>('updater:update-downloaded'),
    onRestartToUpdateState: on<[state: RestartToUpdateState]>('updater:restart-state'),
    onUpdaterError: on<[error: Error]>('updater:error'),
    
    onTerminalFontUpdated: on<[data: { terminalFontFamily: string; terminalFontSize: number }]>('config:terminal-font-updated'),
    onNativeAppearanceUpdated: on<[data: { prefersDark: boolean }]>('window:appearance-native-updated'),

    // Process management events
    onZombieProcessesDetected: on<[data: { count: number; processes: string[] }]>('zombie-processes-detected'),

    // Window focus state from BrowserWindow (more reliable than document.hasFocus())
    onAppMenuAction: on<[action: 'open-about' | 'open-settings']>('app:menu-action'),
    onWindowFocusChanged: on<[focused: boolean]>('window:focus-changed'),
    onRemoteDaemonResyncRequested: (callback: (event: { hostChanged: boolean; restoreId?: number; repeat?: boolean; machineId?: string }) => void) => {
      const wrappedCallback = (_event: Electron.IpcRendererEvent, payload?: { hostChanged?: boolean; restoreId?: number; repeat?: boolean; machineId?: string }) => callback({ hostChanged: payload?.hostChanged === true, restoreId: payload?.restoreId, repeat: payload?.repeat === true, machineId: payload?.machineId });
      ipcRenderer.on('remote-daemon:resync-required', wrappedCallback);
      return () => ipcRenderer.removeListener('remote-daemon:resync-required', wrappedCallback);
    },
  },

  // Panels API for Claude panels and other panel types
  panels: {
    createPanel: (sessionId: string, type: string, name: string, config?: JsonObject, metadata?: JsonObject): Promise<IPCResponse> =>
      invokeIpc('panels:create', { sessionId, type, title: name, initialState: config, metadata }),
    getSessionPanels: (sessionId: string): Promise<IPCResponse> => invokeIpc('panels:list', sessionId, { chatTabs: true, chatAgents: true, computerTabs: true }),
    deletePanel: (panelId: string): Promise<IPCResponse> => invokeIpc('panels:delete', panelId),
    renamePanel: (panelId: string, name: string): Promise<IPCResponse> => invokeIpc('panels:update', panelId, { title: name }),
    setActivePanel: (sessionId: string, panelId: string): Promise<IPCResponse> => invokeIpc('panels:set-active', sessionId, panelId),
    resizeTerminal: (panelId: string, cols: number, rows: number): Promise<IPCResponse> => invokeIpc('panels:resize-terminal', panelId, cols, rows),
    sendTerminalInput: (panelId: string, data: string): Promise<IPCResponse> => invokeIpc('panels:send-terminal-input', panelId, data),
    getOutput: (panelId: string, limit?: number): Promise<IPCResponse> => invokeIpc('panels:get-output', panelId, limit),
    getConversationMessages: (panelId: string): Promise<IPCResponse> => invokeIpc('panels:get-conversation-messages', panelId),
    getJsonMessages: (panelId: string): Promise<IPCResponse> => invokeIpc('panels:get-json-messages', panelId),
    getPrompts: (panelId: string): Promise<IPCResponse> => invokeIpc('panels:get-prompts', panelId),
    sendInput: (panelId: string, input: string): Promise<IPCResponse> => invokeIpc('panels:send-input', panelId, input),
    continue: (panelId: string, input: string, model?: string): Promise<IPCResponse> => invokeIpc('panels:continue', panelId, input, model),
  },

  // Logs panel operations
  logs: {
    runScript: (sessionId: string, command: string, cwd: string): Promise<IPCResponse> => invokeIpc('logs:runScript', sessionId, command, cwd),
    stopScript: (panelId: string): Promise<IPCResponse> => invokeIpc('logs:stopScript', panelId),
    isRunning: (sessionId: string): Promise<IPCResponse> => invokeIpc('logs:isRunning', sessionId),
  },

  // Debug utilities
  debug: {
    getTableStructure: (tableName: 'folders' | 'sessions'): Promise<IPCResponse> => invokeIpc('debug:get-table-structure', tableName),
  },

  // Nimbalyst integration
  nimbalyst: {
    checkInstalled: (): Promise<IPCResponse> => invokeIpc('nimbalyst:check-installed'),
    openWorktree: (worktreePath: string): Promise<IPCResponse> => invokeIpc('nimbalyst:open-worktree', worktreePath),
  },

  // Analytics tracking
  analytics: {
    getIdentity: () => invokeIpc('analytics:get-identity'),
    onMainEvent: (callback: (event: AnalyticsEvent) => void) => {
      // Replay any events that arrived before this callback was registered
      for (const buffered of analyticsEventBuffer) {
        callback(buffered);
      }
      analyticsEventBuffer.length = 0;
      analyticsForwardCallback = callback;
      return () => {
        analyticsForwardCallback = null;
      };
    },
    syncDistinctId: (distinctId: string): void => {
      ipcRenderer.send('analytics:sync-distinct-id', distinctId);
    },
    redeemAttribution: (): Promise<IPCResponse<void>> => invokeIpc('analytics:redeem-attribution'),
  },

  // Spotlight
  spotlight: {
    enable: (sessionId: string): Promise<IPCResponse> => invokeIpc('spotlight:enable', sessionId),
    disable: (sessionId: string): Promise<IPCResponse> => invokeIpc('spotlight:disable', sessionId),
    getStatus: (projectId: number): Promise<IPCResponse> => invokeIpc('spotlight:get-status', projectId),
  },

  // Resource monitor
  resourceMonitor: {
    getSnapshot: (): Promise<IPCResponse> => invokeIpc('resource-monitor:get-snapshot'),
  },

  // Agent subscription usage
  agentUsage: {
    get: (force = false): Promise<IPCResponse<AgentUsageSnapshot>> =>
      invokeIpc('agent-usage:get', force),
  },

  // Desktop notifications: Dictate's handoff (Pane skips its own alert) and Settings' test
  notifications: {
    isHandedOff: async (): Promise<boolean> => decodeBoundary(await invokeIpc('notifications:handed-off'), boundary.boolean),
    test: (): Promise<TestNotificationResult> => invokeIpc('notifications:test'),
    openSettings: (): Promise<void> => invokeIpc('notifications:open-settings'),
  },

  // An approval's page with scripts on, walled off (D-680): served from memory at its own pane-page:// address.
  approvalPages: {
    register: (html: string): Promise<string> => ipcRenderer.invoke('approval-page:register', html),
    release: (url: string): Promise<void> => ipcRenderer.invoke('approval-page:release', url),
  },

  // Pane Notify: the queue's snapshot and the actions every surface sends back
  notify: {
    getSnapshot: (): Promise<NotifySnapshot> => invokeIpc('notify:snapshot'),
    run: (command: NotifyCommand): Promise<void> => invokeIpc('notify:command', command),
    onSnapshot: on<[snapshot: NotifySnapshot]>('notify:snapshot'),
    /** A new question arrived and Sound is on; the main window plays the beep. */
    onChime: onSignal('notify:chime'),
    /** Main asks the main window to show the Notify inbox or Settings → Notify. */
    onNavigate: on<[target: NotifyNavigateTarget]>('notify:navigate'),
    /** The round only: fit the window to its card. */
    resizeWindow: (size: NotifyWindowSize): void => ipcRenderer.send('notify:window-size', size),
  },

  // The notice on this Mac while a phone shows its screen: setup, then Stop
  remoteScreenNotice: {
    getState: (): Promise<RemoteScreenNoticeState | null> => ipcRenderer.invoke('remote-screen:notice-state'),
    onState: on<[state: RemoteScreenNoticeState]>('remote-screen:notice-state'),
    act: (action: RemoteScreenNoticeAction): void => ipcRenderer.send('remote-screen:notice-action', action),
  },

  // Every machine the desktop knows: this computer and each saved machine, addressed by id
  machines: {
    list: (): Promise<MachineState[]> => ipcRenderer.invoke('machines:list'),
    read: (machineId: string, channel: MachineReadChannel, args: unknown[] = []): Promise<MachineResult> =>
      ipcRenderer.invoke('machines:read', machineId, channel, args),
    run: (machineId: string, command: MachineCommand): Promise<MachineResult> => ipcRenderer.invoke('machines:run', machineId, command),
    retry: (machineId: string): Promise<void> => ipcRenderer.invoke('machines:retry', machineId),
    latency: (machineId: string): Promise<MachineLatency> => ipcRenderer.invoke('machines:latency', machineId),
    onEvent: (callback: (event: MachineConnectionsEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, event: MachineConnectionsEvent) => callback(event);
      ipcRenderer.on('machines:event', listener);
      // Main sends these only while a listener is subscribed.
      if (machineEventListeners++ === 0) ipcRenderer.send('machines:subscribe', true);
      return () => {
        ipcRenderer.removeListener('machines:event', listener);
        if (--machineEventListeners === 0) ipcRenderer.send('machines:subscribe', false);
      };
    },
  },

  // Other computers' screens shown as tabs in this window
  computerScreens: {
    check: machineId => ipcRenderer.invoke('computer-screen:check', machineId),
    open: (machineId, takeOver) => ipcRenderer.invoke('computer-screen:open', machineId, takeOver),
    close: machineId => ipcRenderer.send('computer-screen:close', machineId),
    send: (machineId, input) => ipcRenderer.send('computer-screen:send', machineId, input),
    keys: (machineId, keys) => ipcRenderer.send('computer-screen:keys', machineId, keys),
    paste: machineId => ipcRenderer.send('computer-screen:paste', machineId),
    onEvent: on<[event: ComputerScreenEvent]>('computer-screen:event'),
  } satisfies ComputerScreensApi,

  // The desktop mirror of the owner's other machines (T-116 PR 6), and the one remote chat this window shows.
  machineMirror: {
    list: (): Promise<MachineMirrorListing[]> => ipcRenderer.invoke(MACHINE_MIRROR_CHANNELS.list),
    session: (machineId: string, sessionId: string): Promise<SessionSnapshot | null> => ipcRenderer.invoke(MACHINE_MIRROR_CHANNELS.session, machineId, sessionId),
    onChanged: (callback: (change: { machineId: string }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, change: { machineId: string }) => callback(change);
      ipcRenderer.on(MACHINE_MIRROR_CHANNELS.changed, listener);
      if (machineMirrorListeners++ === 0) ipcRenderer.send(MACHINE_MIRROR_CHANNELS.subscribe, true);
      return () => {
        ipcRenderer.removeListener(MACHINE_MIRROR_CHANNELS.changed, listener);
        if (--machineMirrorListeners === 0) ipcRenderer.send(MACHINE_MIRROR_CHANNELS.subscribe, false);
      };
    },
    /** The chat on another machine this window shows, or null; its events then arrive on `onChatEvent`. */
    followChat: (target: { machineId: string; panelId: string } | null): void => ipcRenderer.send(MACHINE_MIRROR_CHANNELS.followChat, target),
    onChatEvent: on<[event: MachineChatEvent]>(MACHINE_MIRROR_CHANNELS.chatEvent),
  },

  // Window state queries (invoke, not event subscriptions)
  window: {
    consumeUncleanShutdown: async (): Promise<boolean> => decodeBoundary(await invokeIpc('app:consume-unclean-shutdown'), boundary.boolean),
    /** More › Quit and stop agents, where Pane has no native menu: quits even when set to keep running. */
    quitAndStopAgents: (): Promise<void> => invokeIpc('app:quit-and-stop-agents'),
    isFocused: async (): Promise<boolean> => decodeBoundary(await invokeIpc('window:is-focused'), boundary.boolean),
    reportVisibility: (visible: boolean): void => {
      ipcRenderer.send('window:visibility-changed', visible);
    },
    openPaneLink: async (link: string): Promise<void> => {
      await invokeIpc('window:open-pane-link', link);
    },
    answerStartLink: async (answer: StartLinkAnswer): Promise<void> => {
      await invokeIpc(START_LINK_ANSWER_CHANNEL, answer);
    },
    // SAFETY: main returns the StartLinkRequest it sent on pane:start-link-request, or null.
    pendingStartLink: async (): Promise<StartLinkRequest | null> => (await invokeIpc(START_LINK_PENDING_CHANNEL)) as StartLinkRequest | null,
  },

  // ptyHost: typed wrapper over the per-window MessagePort. The raw port is
  // kept in preload scope; only these functions cross the contextBridge.
  //
  // `onExit` returns an unsubscribe function matching the existing
  // event-subscription convention elsewhere on `electronAPI.events`.
  //
  // `write` / `ack` post frames back over the port; main handles them in
  // `PtyHostSupervisor.onRendererMessage`.
  ptyHost: {
    onExit: (ptyId: string, cb: PtyExitCallback): (() => void) => {
      let set = ptyExitSubscribers.get(ptyId);
      if (!set) {
        set = new Set();
        ptyExitSubscribers.set(ptyId, set);
      }
      set.add(cb);
      return () => {
        const current = ptyExitSubscribers.get(ptyId);
        if (!current) return;
        current.delete(cb);
        if (current.size === 0) {
          ptyExitSubscribers.delete(ptyId);
        }
      };
    },
    ack: (ptyId: string, bytes: number): void => {
      if (!ptyHostPort) return;
      ptyHostPort.postMessage({ type: 'ack', ptyId, bytes });
    },
    write: (ptyId: string, data: string): void => {
      if (!ptyHostPort) return;
      ptyHostPort.postMessage({ type: 'write', ptyId, data });
    },
  },
});

// Expose electron event listeners and utilities for permission requests
contextBridge.exposeInMainWorld('electron', {
  openExternal: (url: string) => invokeIpc('openExternal', url),
  invoke: (channel: string, ...args: unknown[]) => invokeIpc(channel, ...args),
  on: (channel: string, callback: (...args: unknown[]) => void) => {
    const validChannels = [
      'permission:request',
      'permission:resolved',
    ];
    if (validChannels.includes(channel)) {
      ipcRenderer.on(channel, (_event, ...args) => callback(...args));
    }
  },
  off: (channel: string, callback: (...args: unknown[]) => void) => {
    const validChannels = [
      'permission:request',
      'permission:resolved',
    ];
    if (validChannels.includes(channel)) {
      ipcRenderer.removeListener(channel, callback);
    }
  },
});
