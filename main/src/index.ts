// Answer --version before any import below logs or touches the database.
import { getViteDevPort, isOsIntegrationDisabled, launchesWithoutFocus } from './utils/env';
import './versionQuery';
// Before anything spawns: drop the AppImage runtime's variables that children must not inherit.
import './appImageEnv';
// Run a script given as the first argument as Node, before the app can open a window.
import './scriptLaunch';
// Before anything reads a worktree: stop Electron locking .asar files that are not Pane's own.
import './asarGuard';
import { getChatTabManager } from './services/chatTabs';
import { driverSendingKey, pageMayHaveTakenFocus, personLeftPage, syntheticInputInFlight } from './services/browser/pageDriver';
import { HOLD_MS, KeyHold, replayEvents, type FocusSettled, type HeldKey } from './services/browser/keyHold';
import { pageZoomer } from './services/browser/pageZoom';
import type { ZoomStep } from '../../shared/utils/zoomSteps';
import { disposeDevices, setDeviceMachines } from './ipc/devices';
import { acknowledgeUpdateQuiescence } from './services/updateShutdown';

import { registerStartupNotice } from './ipc/startup-notice';

import { hasHeadlessDaemonLaunchArg, hasRemoteSetupLaunchArg } from './utils/runtimeMode';
import { getAppDirectory } from './utils/appDirectory';
import { keepTestLaunchInactive, raiseWindow, showAtLaunch } from './utils/windowActivation';
import { withTimeoutFallback } from './utils/withTimeout';
import { readFileSync } from 'fs';
import { join } from 'path';
import { boundary, decodeBoundary } from '../../shared/validation/boundaryDecoder';
import type { PaneCommandValue } from './daemon/commandRegistry';
import type { PaneEventArgument } from './core/eventSink';

const launchHeadlessDaemon = hasHeadlessDaemonLaunchArg();
const launchRemoteSetup = hasRemoteSetupLaunchArg();

// Fix GTK 2/3 and GTK 4 conflict on Linux (Electron 36 issue)
// This MUST be done before importing electron
import { app, clipboard, powerMonitor, protocol } from 'electron';
// Imported here, before its use below: the compiled requires run in this order.
import { APPROVAL_PAGE_SCHEME } from '../../shared/types/approvalPage';

protocol.registerSchemesAsPrivileged([{
  scheme: 'pane-media',
  privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true },
}, {
  // Approval pages (D-680): standard, so each page's host is an origin of its own.
  scheme: APPROVAL_PAGE_SCHEME,
  privileges: { standard: true, secure: true },
}]);

keepTestLaunchInactive();

if (process.platform === 'darwin') {
  // Work around unrecoverable Skia Graphite rendering glitches on macOS.
  // https://github.com/electron/electron/pull/49608
  app.commandLine.appendSwitch('disable-skia-graphite');
}

function getStartupTerminalPowerMode(): 'performance' | 'batterySaver' {
  try {
    const rawConfig = decodeBoundary(JSON.parse(
      readFileSync(join(getAppDirectory(), 'config.json'), 'utf-8').replace(/^\uFEFF/u, ''),
    ), boundary.object({ terminalPowerMode: boundary.optional(boundary.string) }));

    return rawConfig.terminalPowerMode === 'batterySaver'
      ? 'batterySaver'
      : 'performance';
  } catch {
    return 'performance';
  }
}

if (process.platform === 'linux') {
  app.commandLine.appendSwitch('gtk-version', '3');

  if (launchHeadlessDaemon || launchRemoteSetup) {
    // Ozone has already picked its platform by the time this script runs, so
    // appending --ozone-platform here cannot select headless: no-display Linux
    // launches must pass `--ozone-platform=headless` as argv. (Before Electron
    // 38, ELECTRON_OZONE_PLATFORM_HINT=headless did that for us; the variable
    // was removed in 38 and is a no-op from 39 on.) --disable-gpu is still read
    // late enough to take effect here.
    app.commandLine.appendSwitch('disable-gpu');
  }
}

if (getStartupTerminalPowerMode() === 'batterySaver') {
  app.commandLine.appendSwitch('force_low_power_gpu');
}

// Set Windows AUMID to match electron-builder's appId so Windows resolves
// the installed Start Menu shortcut for notification icon and display name.
// Dev builds get their own id: Electron writes a Start Menu shortcut for the
// running exe, and one claiming the installed id makes notification clicks
// launch a bare electron.exe.
if (process.platform === 'win32') {
  app.setAppUserModelId(app.isPackaged ? 'com.dcouple.pane' : 'com.dcouple.pane.dev');
}

// Now import the rest of electron
import { autoUpdater as nativeAutoUpdater, BrowserWindow, ipcMain, screen, dialog, session, Notification, WebContents, webContents, type BrowserWindowConstructorOptions, type IpcMainEvent } from 'electron';
import * as path from 'path';
import * as os from 'os';
import type { SessionManager } from './services/sessionManager';
import type { ConfigManager } from './services/configManager';
import {
  activePaneChords,
  appZoomForInput,
  applyAppZoom,
  isPrintKey,
  pageZoomForInput,
  areKeyboardShortcutsEnabled,
  createMenuKeyState,
  isWindowCloseInput,
  menuKeyTakenFromWindow,
  settingsMenuAccelerator,
} from './utils/keyboardShortcuts';
import { createWebviewSequenceState, webviewKeysToForward } from './utils/webviewKeyForwarding';
import {
  parseStoredOverlayColors,
  shouldEnableWindowControlsOverlay,
  WINDOW_CONTROLS_OVERLAY_ARG,
  WINDOW_CONTROLS_OVERLAY_COLORS_KEY,
  WINDOW_CONTROLS_OVERLAY_HEIGHT,
  type WindowControlsOverlayColors,
} from './utils/windowControlsOverlay';
import { parseStoredBackgroundColors, WINDOW_BACKGROUND_COLORS_KEY } from './utils/windowBackgroundColor';
import {
  applyNativeThemeSource,
  buildWindowAppearanceOptions,
  ensureNativeThemeForwarding,
  resolveOsPrefersDark,
} from './services/appearanceService';
import { claimLaunchIntro } from './services/launchIntro';
import type { AppConfig } from './types/config';
import { normalizeAppearance } from '../../shared/types/appearance';
import type { WorktreeManager } from './services/worktreeManager';
import type { GitStatusManager } from './services/gitStatusManager';
import type { DatabaseService } from './database/database';
import type { RunCommandManager } from './services/runCommandManager';
import type { VersionChecker, VersionInfo } from './services/versionChecker';
import type { Logger } from './utils/logger';
import type { ArchiveProgressManager } from './services/archiveProgressManager';
import type { AnalyticsManager } from './services/analyticsManager';
import { readWebAttribution, resolveAnalyticsIdentity } from './services/analyticsIdentity';
import { resourceMonitorService } from './services/resourceMonitorService';
import { applyAppDirectoryOverrideFromArgs, isPackagedOnDefaultDirectory, migrateDataDirectory } from './utils/appDirectory';
import { analyticsEnvironment } from './utils/analyticsEnvironment';
import { getCurrentWorktreeName } from './utils/worktreeUtils';
import { setupAutoUpdater } from './autoUpdater';
import { getUpdateCapabilities } from './utils/updateCapabilities';
import { UIStateManager } from './services/uiStateManager';
import { getActiveRemoteHostId } from '../../shared/types/remoteDaemon';
import { encodeLaunchChatArg } from '../../shared/types/hostNavigation';
import { cancelRestartToUpdate, getRestartToUpdateState, restartToUpdate, setRunningInBackground, setUpdateAvailable, setUpdateReady, startRestartToUpdate } from './services/restartToUpdate/restartToUpdate';
import { startsInBackground } from './services/restartToUpdate/restoreNote';
import { QuitController, type QuitAnswer, type RunningWork } from './services/quit/quitController';
import { keepAwakePluggedInUpdate, keepsAwakePluggedIn, quitQuestion } from './services/quit/quitQuestion';
import { onQuitWithoutAsking, quitWithoutAsking } from './services/quit/quitWithoutAsking';
import { hasTray } from './services/quit/trayHost';
import { readRunningWork } from './services/quit/runningWork';
import { logsManager } from './services/panels/logPanel/logsManager';
import type { ClaudeCodeManager } from './services/panels/claude/claudeCodeManager';
import { setupConsoleWrapper } from './utils/consoleWrapper';
import * as fs from 'fs';
import { terminalPanelManager } from './services/terminalPanelManager';
import { markTerminalPanelsInterrupted } from './services/terminalShutdown';
import { panelManager } from './services/panelManager';
import { worktreePoolManager } from './services/worktreePoolManager';
import { removePaneFsmonitorConfig } from './services/gitPerformanceConfig';
import { usageManager } from './services/usage/usageManager';
import { SharedCredentialSync } from './services/sharedCredentialSync';
import { SessionGroupSync } from './services/sessionGroupSync';
import { sessionGroupStore } from './services/sessionGroups';
import { profileSync } from './ipc/profiles';
import { startSecretLeases } from './services/secretLeaseRuntime';
import { MachineConnections } from './services/machineConnections';
import { MachineMirror } from './services/machineMirror';
import { readTailscaleStatus, tailnetLoginMatches, tailnetRelayKey } from './services/tailnetMachines';
import { MACHINE_MIRROR_FOLDER } from '../../shared/types/machineMirror';
import { registerMachineConnectionHandlers } from './ipc/machineConnections';
import { registerComputerScreenHandlers } from './ipc/computerScreens';
import { ComputerScreens } from './services/computerScreens';
import { registerMachineMirrorHandlers, type MachineMirrorHandlers } from './ipc/machineMirror';
import { followSavedMachines, idleSeconds, prepareNotifyForQuit } from './ipc/notify';
import { PersonActivity } from './services/personActivity';
import { connectedComputers, personPresence } from './daemon/personPresence';
import { LeaderboardService } from './services/leaderboardService';
import { registerLeaderboardHandlers } from './ipc/leaderboard';
import { PtyHostSupervisor } from './ptyHost/ptyHostSupervisor';
import { syncAutoStartOnBoot } from './utils/autoStart';
import { addRunpaneToUserPathBestEffort } from './services/runpaneShim';
import { syncPaneMcpForApp } from './services/paneMcpRegistration';
import { registerAppImageLinkHandler } from './utils/linuxLinkHandler';
import { findPaneLinkArg, forwardPaneLinkToRunningPane, isPanePairLink, OPEN_PANE_LINK_CHANNEL, PANE_LINK_SCHEME, parsePaneLink } from './services/paneLinks';
import { createPaneDaemonHost, type PaneDaemonHost } from './daemon/bootstrap';
import { remotePaneClientController } from './daemon/client/remotePaneClient';
import { startHeadlessPaneProcess } from './daemon/startHeadless';
import { runRemoteSetupCli } from './daemon/setupRemoteHostCli';
import { PowerSaveManager } from './services/powerSaveManager';
import { warmShellPath } from './utils/shellPath';
import { closeTabWindows, routeWebviewPopups } from './services/webviewPopups';
import { chromeUserAgent } from './services/browser/chromeUserAgent';
import { closeHostedPagesWithWindow, isBrowserPageHost, popupTabFor, printKeyPressed, pasteInTab, printTab, refuseSignIn, resumeHostingPages, setBrowserTabsQuitting } from './services/browser/browserHost';
import { openExternalUrl } from './utils/openExternalUrl';
import { offerAppLink, openOfferedAppLink } from './services/browser/appLinks';
import { PaneError, paneErrorText, reasonOf } from '../../shared/paneError';
import { BROWSER_PAGE_ZOOM_CHANNEL, BROWSER_PAGE_ZOOM_KEY_CHANNEL, BROWSER_PRINT_KEY_CHANNEL, BROWSER_TAB_NOTICE_CHANNEL, BROWSER_VIEW_LIVE_CHANNEL, type BrowserTabNotice } from '../../shared/types/browser';
import type { PaneWebviewContext } from './core/runtime';
import { DOCS_BROWSER_PARTITION } from '../../shared/constants/browserPartitions';
import { hardenWebviewPreferences, limitPagePermissions, readWebviewReferrer } from './services/webviewPreferences';
import { keepOwnPage, OWN_WINDOW_PREFERENCES, withoutQueryOrHash } from './services/ownWindow';
import { approvalPagePreferences, confineApprovalPage, isApprovalPageWebview } from './services/approvalPageRules';
import { approvalPageSession, registerApprovalPageIpc } from './services/approvalPageSession';
import { closeInlineDevTools, openInlineDevTools, resizeInlineDevTools } from './services/browser/browserPanelHost';
import { APP_MENU_ACTION_CHANNEL, attachEditContextMenu, installApplicationMenu, type AppMenuAction } from './services/nativeMenus';
import { fitBoundsToWorkAreas, parseSavedWindowState, trackWindowState, WINDOW_STATE_KEY } from './utils/windowState';

export let mainWindow: BrowserWindow | null = null;

// Map webContentsId → {panelId, sessionId} for webview popup interception.
// Populated by browser-panel:register-webview IPC, consumed by did-attach-webview handler.
// Entries go when their page is destroyed (browserPanelHost.ts).
export const webviewContextMap = new Map<number, PaneWebviewContext>();

/** Shows a line under a browser tab's address bar: an app link to confirm, a sign-in that refused Pane, a download. */
function sendTabNotice(panelId: string, notice: BrowserTabNotice): void {
  mainWindow?.webContents.send(BROWSER_TAB_NOTICE_CHANNEL, { panelId, notice });
}

// Browser-tab webviews whose Pane find bar is open, so Escape in the page closes it.
const findActiveWebviews = new Set<number>();
/** Pages shown inside one of Pane's find surfaces (an approval's linked page): Pane's find keys are Pane's there. */
const paneFindWebviews = new Set<number>();
/** The browser tab with focus in Pane's window but not in its page (its toolbar, find bar or streamed page): the zoom keys are its. */
let focusedBrowserTab: string | undefined;

let devToolsHandlersRegistered = false;
let appearanceConfigSyncRegistered = false;

// Track partitions that already have the localhost header-stripping hook registered,
// so we don't add duplicate listeners when multiple webviews share the same partition.
const preparedPageSessions = new WeakSet<Electron.Session>();

// Module-level shutdown guard to prevent multiple shutdown attempts
let shutdownInProgress = false;
// On macOS, closing the window hides it unless Pane is quitting.
let appIsQuitting = false;
function setQuitting(value: boolean): void {
  appIsQuitting = value;
  setBrowserTabsQuitting(value);
}
// A logout, a shutdown or a kill: Pane asks nothing and ends as fast as it can.
let systemIsEnding = false;
let mainWindowRevealed = false;

/** A key as the keyboard sent it, from before-input-event. */
function heldKey(input: Electron.Input): HeldKey | undefined {
  if (input.type !== 'keyDown' && input.type !== 'keyUp') return undefined;
  const modifiers = (['shift', 'control', 'alt', 'meta'] as const).filter(name => input[name]);
  return { type: input.type, key: input.key, code: input.code, modifiers };
}

/** Holds the person's keys a page catches after an agent's click took focus, until the window has it back. */
const keyHold = new KeyHold({
  later: run => {
    const timer = setTimeout(run, HOLD_MS);
    return () => clearTimeout(timer);
  },
  toWindow: keys => {
    const contents = mainWindow?.webContents;
    if (!contents || contents.isDestroyed()) return;
    for (const key of keys) for (const event of replayEvents(key)) contents.sendInputEvent(event);
  },
});
/** Pane's own page, as the main window loaded it. */
let paneDocument: string | null = null;
// The renderer's first render with data; menu actions and pane:// links wait for it.
let rendererReady = false;
let flushWindowState: (() => void) | null = null;
// A menu action chosen before the renderer is ready waits for it.
let pendingMenuAction: AppMenuAction | null = null;
const RENDERER_READY_CHANNEL = 'window:renderer-ready';
const RENDERER_READY_TIMEOUT_MS = 3_000;
interface AnalyticsLaunchContext {
  appVersion?: string;
  previousVersion?: string | null;
  isFirstLaunch?: boolean;
}

let analyticsLaunchContext: AnalyticsLaunchContext = {};

type RendererDiagnosticPayload = {
  kind?: string;
  message?: string;
  stack?: string;
  componentStack?: string;
  url?: string;
  line?: number;
  column?: number;
};

function safeDiagnosticValue(value: PaneEventArgument, maxLength = 4_000): string {
  let serialized: string;
  if (value instanceof Error) {
    serialized = `${value.name}: ${value.message}\n${value.stack || ''}`;
  } else if (decodeString(value) !== undefined) {
    serialized = decodeString(value) ?? '';
  } else {
    try {
      serialized = JSON.stringify(value) ?? String(value);
    } catch {
      serialized = String(value);
    }
  }

  return serialized.length > maxLength
    ? `${serialized.slice(0, maxLength)} ... [truncated ${serialized.length - maxLength} chars]`
    : serialized;
}

function decodeString(value: PaneEventArgument): string | undefined {
  try {
    return decodeBoundary(value, boundary.string);
  } catch {
    return undefined;
  }
}

function formatRendererDiagnostic(payload: RendererDiagnosticPayload): string {
  return [
    `kind=${JSON.stringify(payload.kind || 'unknown')}`,
    `message=${JSON.stringify(safeDiagnosticValue(payload.message || ''))}`,
    payload.url ? `url=${JSON.stringify(payload.url)}` : undefined,
    payload.line !== undefined ? `line=${payload.line}` : undefined,
    payload.column !== undefined ? `column=${payload.column}` : undefined,
    payload.stack ? `stack=${JSON.stringify(safeDiagnosticValue(payload.stack))}` : undefined,
    payload.componentStack ? `componentStack=${JSON.stringify(safeDiagnosticValue(payload.componentStack))}` : undefined,
  ].filter(Boolean).join(' ');
}

/**
 * Set the application title based on development mode and worktree
 */
function setAppTitle() {
  if (!app.isPackaged) {
    const worktreeName = getCurrentWorktreeName(process.cwd());
    if (worktreeName) {
      const title = `Pane [${worktreeName}]`;
      if (mainWindow) {
        mainWindow.setTitle(title);
      }
      return title;
    }
  }
  
  // Default title
  const title = 'Pane';
  if (mainWindow) {
    mainWindow.setTitle(title);
  }
  return title;
}
// Service instances (configManager exported for shell preference access)
export let configManager: ConfigManager;
let sharedCredentialSync: SharedCredentialSync | null = null;
let sessionGroupSync: SessionGroupSync | null = null;
/** This computer's copy of the chat Sessions on the owner's other machines (T-116 PR 5). */
let machineMirror: MachineMirror | null = null;
/** Told once the mirror exists, so windows that subscribed earlier hear it (review SF-2). */
let machineMirrorHandlers: MachineMirrorHandlers | null = null;
let machineConnections: MachineConnections | null = null;
let personActivity: PersonActivity | null = null;
let logger: Logger;
export let sessionManager: SessionManager;
let worktreeManager: WorktreeManager;
let claudeCodeManager: ClaudeCodeManager;
let gitStatusManager: GitStatusManager;
let databaseService: DatabaseService;
let runCommandManager: RunCommandManager;
let versionChecker: VersionChecker;
let archiveProgressManager: ArchiveProgressManager;
let leaderboardService: LeaderboardService;
let analyticsManager: AnalyticsManager;
// Observing preserves Node/Electron's existing fatal exception behavior.
// Fatal unhandled rejections also reach this monitor under Node's default mode.
process.on('uncaughtExceptionMonitor', (error) => {
  analyticsManager?.captureException(error, 'main-uncaught');
});
let paneDaemonHost: PaneDaemonHost | null = null;
let pendingPaneLink: string | undefined;
let paneLinksReady = false;

function openPaneLink(link: string): void {
  if (!paneLinksReady || !paneDaemonHost) {
    pendingPaneLink = link;
    return;
  }
  pendingPaneLink = undefined;
  // Another computer's one-time link opens the confirm page, in local and remote mode alike.
  if (isPanePairLink(link)) {
    showMainWindow();
    mainWindow?.webContents.send('relay:link-opened', { link });
    return;
  }
  try {
    const target = parsePaneLink(link);
    // An open link names the active host's Panes, which only the renderer holds in remote mode.
    // A start link names a repository saved on this computer, so this computer's Pane starts it.
    if (remotePaneClientController.isRemoteModeActive() && target.kind !== 'new') {
      showMainWindow();
      mainWindow?.webContents.send('pane:open-link', target);
      return;
    }
  } catch (error) {
    showPaneLinkError(error instanceof Error ? error.message : String(error));
    return;
  }
  void paneDaemonHost.commandRegistry.invoke(OPEN_PANE_LINK_CHANNEL, [link]).then((result) => {
    console.log('[Main] Opened pane link:', JSON.stringify(result));
    const failure = decodeBoundary(result, boundary.object({ success: boundary.boolean, error: boundary.optional(boundary.string) }));
    if (!failure.success) showPaneLinkError(failure.error ?? 'Pane did not say why.');
  }).catch((error) => showPaneLinkError(error instanceof Error ? error.message : String(error)));
}

/** A link from outside Pane that does nothing says why, rather than failing silently. */
function showPaneLinkError(detail: string): void {
  console.warn('[Main] Could not open pane link:', detail);
  showMainWindow();
  const options = { type: 'warning' as const, message: 'Pane could not open this link', detail };
  void (mainWindow && !mainWindow.isDestroyed() ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options));
}
let powerSaveManager: PowerSaveManager | null = null;

function sendMenuAction(action: AppMenuAction): void {
  if (!rendererReady || !mainWindow || mainWindow.isDestroyed()) {
    pendingMenuAction = action;
    return;
  }
  showMainWindow();
  mainWindow.webContents.send(APP_MENU_ACTION_CHANNEL, action);
}

/**
 * Pane keeps running without its window: agents, approvals and phone access carry on, and the tray
 * icon, or opening Pane again, brings the window back.
 */
function stayInBackground(): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  flushWindowState?.();
  // While Pane starts, its window may not have shown yet: now it must not appear until Pane is opened.
  mainWindowRevealed = true;
  hideWindow(win, () => {
    setRunningInBackground(true);
    app.dock?.hide();
    paneDaemonHost?.services.notifyService?.setRunningInBackground(true);
    void hasTray().then((tray) => {
      if (tray || !Notification.isSupported()) return;
      const notice = new Notification({
        title: 'Pane is still running',
        body: 'Open Pane again to come back. To stop it, choose Quit and stop agents in its More menu.',
      });
      notice.on('click', showMainWindow);
      notice.show();
    });
  });
}

/** Pane has its window again, however it was opened. */
function leaveBackground(): void {
  setRunningInBackground(false);
  paneDaemonHost?.services.notifyService?.setRunningInBackground(false);
  // dock.show() also activates Pane.
  if (app.dock?.isVisible() === false && !launchesWithoutFocus()) void app.dock.show();
}

/** macOS can't hide a full-screen window, so it leaves full screen first. */
function hideWindow(win: BrowserWindow, hidden: () => void = () => {}): void {
  const hide = () => {
    win.hide();
    hidden();
  };
  if (process.platform === 'darwin' && win.isFullScreen()) {
    win.once('leave-full-screen', hide);
    win.setFullScreen(false);
  } else {
    hide();
  }
}

/** "Keep 4 agents running?", over Pane's window. */
async function askBeforeQuitting(running: RunningWork, signal: AbortSignal): Promise<QuitAnswer> {
  const tray = await hasTray();
  const config = configManager.getConfig();
  const question = quitQuestion(running, { platform: process.platform, tray, keepsAwake: keepsAwakePluggedIn(config) });
  // Without a window to attach to, macOS would hold the main process, and every agent, until the answer.
  showMainWindow();
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    message: question.message,
    detail: question.detail,
    checkboxLabel: question.checkboxLabel,
    checkboxChecked: question.checkboxLabel !== undefined,
    buttons: ['Keep running', 'Quit and stop agents', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    signal,
  };
  const { response, checkboxChecked } = await (mainWindow && !mainWindow.isDestroyed()
    ? dialog.showMessageBox(mainWindow, options)
    : dialog.showMessageBox(options));
  if (signal.aborted || response === 2) return 'cancel';
  if (response === 1) return 'stop';
  await configManager.updateConfig({ quitBehavior: 'keep-running' });
  if (question.checkboxLabel && checkboxChecked) await configManager.updateConfig(keepAwakePluggedInUpdate(config));
  return 'keep-running';
}

const quitController = new QuitController({
  behavior: () => configManager?.getConfig().quitBehavior ?? 'ask',
  running: readRunningWork,
  ask: askBeforeQuitting,
  stayInBackground,
  quit: () => app.quit(),
});

/** Marks every running agent interrupted, so the next launch resumes it. */
async function markAgentsInterrupted(): Promise<Map<string, string[]>> {
  const interrupted = await markTerminalPanelsInterrupted(
    terminalPanelManager.getAllPanelIds(),
    panelId => panelManager.getPanel(panelId),
    (panelId, updates) => panelManager.updatePanel(panelId, updates),
  );
  for (const sessionId of interrupted.keys()) databaseService?.updateSession(sessionId, { status: 'interrupted' });
  return interrupted;
}

/** Other computers' screens this window shows, and whether one of them has the window's keyboard. */
let computerScreens: ComputerScreens | undefined;
let computerHasKeys = false;

/** Whether Pane's own page in its main window sent this, not a page a link opened there or a frame in it. */
function sentByPane(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  return frame !== null && frame === mainWindow?.webContents.mainFrame && withoutQueryOrHash(frame.url) === paneDocument;
}

/** "Quit and stop agents" from the sidebar. A page a link opened in Pane's window, or a frame in it, can't end agents. */
function quitFromSidebar(event: Electron.IpcMainInvokeEvent): void {
  if (!sentByPane(event)) {
    throw new PaneError('ERR_QUIT_SENDER', 'Only Pane itself can quit and stop agents, and another page asked. Nothing was stopped.', 'Quit Pane from its own menu.');
  }
  quitWithoutAsking();
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  raiseWindow(mainWindow);
  // macOS reports 'show' only once part of the window is uncovered.
  leaveBackground();
}

/**
 * Tells a logout, a shutdown and a kill from a person quitting, since all of them arrive as an
 * ordinary quit. Windows needs nothing here: it ends Pane without a quit (`session-end`).
 */
function watchSystemQuit(): void {
  const ending = () => {
    systemIsEnding = true;
    quitController.approve();
    // The system may end Pane before the shutdown below has waited for its agents.
    void markAgentsInterrupted();
  };
  const electronPowerMonitor: NodeJS.EventEmitter = powerMonitor;
  // Electron asks Linux to delay a shutdown only when 'shutdown' isn't the first event listened for.
  electronPowerMonitor.on('resume', () => {});
  electronPowerMonitor.on('shutdown', (event: Electron.Event) => {
    ending();
    // macOS sends the quit itself right after this. On Linux holding the shutdown back, for at most
    // logind's few seconds, gives Pane time to save.
    if (process.platform !== 'linux') return;
    event.preventDefault();
    app.quit();
  });
  if (process.platform === 'win32') return;
  // Electron installs its own handlers, which quit too, once its ready event has returned.
  setImmediate(() => {
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
      process.once(signal, () => {
        ending();
        app.quit();
      });
    }
  });
}

/**
 * The installed Pane runs once per data directory. Chromium keeps the lock in
 * userData, which unpackaged builds and --pane-dir/PANE_DIR instances share with
 * the installed app, so those run beside it without taking the lock.
 */
function acquireSingleInstanceLock(): boolean {
  if (!isPackagedOnDefaultDirectory()) {
    return true;
  }
  return app.requestSingleInstanceLock();
}

// ptyHost supervisor — forked as an Electron UtilityProcess on app ready,
// but only when the `usePtyHost` setting is enabled (default: on for Windows). When
// disabled, the supervisor is never forked and every manager transparently
// falls through to the legacy in-main `pty.spawn` path.
let ptyHostSupervisor: PtyHostSupervisor | null = null;

/**
 * Getter for the ptyHost supervisor. Managers route spawn/write/resize/kill
 * through this when `configManager.getUsePtyHost()` returns true and the
 * supervisor fork succeeded. Returns null when the setting is off OR when
 * fork failed — callers must handle the null case and fall back to the
 * legacy `pty.spawn` path.
 */
export function getPtyHostSupervisor(): PtyHostSupervisor | null {
  return ptyHostSupervisor;
}

// Store app start time for session duration tracking
let appStartTime: number;

// Store original console methods before overriding
// These must be captured immediately when the module loads
const originalLog: typeof console.log = console.log;
const originalError: typeof console.error = console.error;
const originalWarn: typeof console.warn = console.warn;
const originalInfo: typeof console.info = console.info;
let isHandlingConsoleError = false;

const isDevelopment = process.env.NODE_ENV !== 'production' && !app.isPackaged;

// Reset debug log files at startup in development mode
if (!launchHeadlessDaemon && !launchRemoteSetup && isDevelopment) {
  const frontendLogPath = path.join(process.cwd(), 'frontend-debug.log');
  const backendLogPath = path.join(process.cwd(), 'backend-debug.log');

  try {
    fs.writeFileSync(frontendLogPath, '');
    fs.writeFileSync(backendLogPath, '');
  } catch (error) {
    // Don't crash if we can't reset the log files
    console.error('Failed to reset debug log files:', error);
  }
}

// Set up console wrapper to reduce logging in production
if (!launchHeadlessDaemon && !launchRemoteSetup) {
  setupConsoleWrapper();
}

if (!launchHeadlessDaemon && !launchRemoteSetup) {
  const overrideDir = applyAppDirectoryOverrideFromArgs();
  if (overrideDir) {
    console.log(`[Main] Using custom Pane directory: ${overrideDir}`);
  }

  // Migrate data directory from ~/.foozol to ~/.pane (one-time migration for existing users)
  migrateDataDirectory();
}

// Install Devtron in development
if (isDevelopment) {
  // Devtron can be installed manually in DevTools console with: require('devtron').install()
}

/**
 * Last overlay colours the renderer derived from the active theme. Read at
 * window creation, which happens before any renderer code runs, so a returning
 * user never sees the system-default plate flash before their theme applies.
 */
function readStoredOverlayColors(): WindowControlsOverlayColors | null {
  try {
    return parseStoredOverlayColors(
      databaseService?.getUserPreference(WINDOW_CONTROLS_OVERLAY_COLORS_KEY) ?? null
    );
  } catch (error) {
    console.error('Failed to read stored window controls overlay colors:', error);
    return null;
  }
}

function readStoredBackgroundColors() {
  try {
    return parseStoredBackgroundColors(
      databaseService?.getUserPreference(WINDOW_BACKGROUND_COLORS_KEY) ?? null,
    );
  } catch (error) {
    console.error('Failed to read stored window background colors:', error);
    return {};
  }
}

function readSavedWindowState() {
  try {
    return parseSavedWindowState(databaseService?.getUserPreference(WINDOW_STATE_KEY) ?? null);
  } catch (error) {
    console.error('Failed to read saved window state:', error);
    return null;
  }
}

/** The chat this launch reopens, for the window's first frame; none when it cannot be read. */
function readLaunchChatArg(): string[] {
  // A pane:// link that launched Pane opens its own view, not the launch chat.
  if (pendingPaneLink) return [];
  try {
    const uiState = new UIStateManager(databaseService, () => getActiveRemoteHostId(configManager.getConfig().remoteDaemon));
    const outline = uiState.getLaunchChatOutline(databaseService);
    return outline ? [encodeLaunchChatArg(outline)] : [];
  } catch (error) {
    console.warn('[Main] Could not read the chat this launch reopens:', error);
    return [];
  }
}

async function createWindow() {
  // Strip iframe-blocking headers for localhost URLs (enables embedded browser panel)
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: [
      'http://localhost:*/*', 'http://127.0.0.1:*/*',
      'https://localhost:*/*', 'https://127.0.0.1:*/*',
      'http://[::1]:*/*', 'https://[::1]:*/*'
    ] },
    (details, callback) => {
      const responseHeaders = { ...details.responseHeaders };

      // Remove X-Frame-Options and strip frame-ancestors from CSP (case-insensitive)
      for (const key of Object.keys(responseHeaders)) {
        if (key.toLowerCase() === 'x-frame-options') {
          delete responseHeaders[key];
        }
        if (key.toLowerCase() === 'content-security-policy') {
          responseHeaders[key] = responseHeaders[key].map((value: string) =>
            value.replace(/frame-ancestors\s+[^;]+;?\s*/gi, '')
          );
        }
      }

      callback({ responseHeaders });
    }
  );

  const windowControlsOverlay = shouldEnableWindowControlsOverlay(process.platform, process.env);
  const appearance = normalizeAppearance(configManager.getConfig()).appearance;
  const osPrefersDark = resolveOsPrefersDark();
  const customTheme = configManager.customTheme;
  applyNativeThemeSource(appearance, customTheme.getState().base);
  // Appearance edits that arrive through the config file watcher (not the
  // config:update IPC) must re-point nativeTheme too, or System mode resolves
  // against a themeSource still pinned by a previous Fixed palette.
  if (!appearanceConfigSyncRegistered) {
    appearanceConfigSyncRegistered = true;
    configManager.on('config-updated', (updated: AppConfig) => {
      applyNativeThemeSource(normalizeAppearance(updated).appearance, customTheme.getState().base);
    });
    customTheme.on('changed', () => {
      applyNativeThemeSource(normalizeAppearance(configManager.getConfig()).appearance, customTheme.getState().base);
    });
  }
  const appearanceOptions = buildWindowAppearanceOptions(
    appearance,
    osPrefersDark,
    readStoredBackgroundColors(),
    customTheme.getState().base,
  );

  // An icon path Electron cannot load is worse than none: on Windows it sets an
  // empty HICON, which clears the icon the window would otherwise inherit from
  // Pane.exe and leaves the taskbar showing the default. main's copy:assets puts
  // the file here and scripts/verify-packaged-icon.js fails the build if it is
  // ever missing again, so this only guards a broken tree.
  const windowIconPath = path.join(__dirname, '../assets/icon.png');

  // The first launch after install plays the launch animation over the app as it loads; its dark
  // ground is the window's colour from the first frame (services/launchIntro.ts).
  const launchIntro = claimLaunchIntro(databaseService, process.env);

  const savedWindowState = readSavedWindowState();
  const restoredBounds = savedWindowState
    && fitBoundsToWorkAreas(savedWindowState.bounds, screen.getAllDisplays().map((display) => display.workArea));

  const mainWindowOptions: BrowserWindowConstructorOptions = {
    ...(restoredBounds ?? { width: 1400, height: 900 }),
    // Shown on its first painted frame: the launch outline (frontend/index.html).
    show: false,
    backgroundColor: launchIntro.backgroundColor ?? appearanceOptions.backgroundColor,
    webPreferences: {
      ...OWN_WINDOW_PREFERENCES,
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      // The renderer has to know whether it owns the title bar before its first
      // paint, so this travels in argv rather than over async IPC.
      additionalArguments: [
        ...appearanceOptions.additionalArguments,
        ...(windowControlsOverlay ? [WINDOW_CONTROLS_OVERLAY_ARG] : []),
        ...readLaunchChatArg(),
        ...launchIntro.additionalArguments,
      ],
    },
  };
  if (fs.existsSync(windowIconPath)) {
    mainWindowOptions.icon = windowIconPath;
  }
  if (process.platform === 'darwin') {
    mainWindowOptions.titleBarStyle = 'hiddenInset';
    mainWindowOptions.trafficLightPosition = { x: 10, y: 10 };
  } else if (windowControlsOverlay) {
    // The OS keeps the buttons (and Windows keeps Snap Layouts with them); the
    // rest of the strip becomes WindowTitleBar. Colours are seeded from the last
    // theme the renderer reported so the plate is not a grey block until the
    // first paint lands — see the theme bridge in ThemeProvider.
    const storedColors = launchIntro.overlayColors ?? readStoredOverlayColors();
    mainWindowOptions.titleBarStyle = 'hidden';
    mainWindowOptions.titleBarOverlay = storedColors
      ? { ...storedColors, height: WINDOW_CONTROLS_OVERLAY_HEIGHT }
      : { height: WINDOW_CONTROLS_OVERLAY_HEIGHT };
  }
  const win = new BrowserWindow(mainWindowOptions);
  const launchInBackground = startsInBackground(getAppDirectory());
  mainWindow = win;
  keepOwnPage(win.webContents, openExternalUrl);
  win.webContents.once('did-navigate', (_event, url) => { paneDocument = withoutQueryOrHash(url); });
  resumeHostingPages();
  ensureNativeThemeForwarding(() => mainWindow);

  const revealWindow = (reason: 'first paint' | 'timeout') => {
    if (mainWindowRevealed || win.isDestroyed()) return;
    mainWindowRevealed = true;
    if (launchInBackground) {
      console.log('[Main] Restarted to update from the background; the window stays hidden');
      stayInBackground();
      return;
    }
    console.log(`[Main] Showing window (${reason})`);
    showAtLaunch(win, savedWindowState);
  };
  const markRendererReady = () => {
    clearTimeout(rendererFallback);
    ipcMain.removeListener(RENDERER_READY_CHANNEL, onRendererReady);
    if (rendererReady || win.isDestroyed()) return;
    rendererReady = true;
    if (pendingMenuAction) {
      win.webContents.send(APP_MENU_ACTION_CHANNEL, pendingMenuAction);
      pendingMenuAction = null;
    }
    // A pane:// link that launched Pane opens once the renderer can act on it.
    paneLinksReady = true;
    if (pendingPaneLink) openPaneLink(pendingPaneLink);
  };
  const onRendererReady = (event: IpcMainEvent) => {
    if (event.sender === win.webContents) markRendererReady();
  };
  win.once('ready-to-show', () => revealWindow('first paint'));
  ipcMain.on(RENDERER_READY_CHANNEL, onRendererReady);
  // A renderer that fails before its first paint or render must not leave the window hidden.
  const rendererFallback = setTimeout(() => {
    revealWindow('timeout');
    markRendererReady();
  }, RENDERER_READY_TIMEOUT_MS);

  flushWindowState = trackWindowState(win, (state) => {
    try {
      databaseService?.setUserPreference(WINDOW_STATE_KEY, JSON.stringify(state));
    } catch (error) {
      console.error('Failed to save window state:', error);
    }
  });

  win.on('close', (event) => {
    if (appIsQuitting) return;
    event.preventDefault();
    // macOS keeps the window and its renderer so reopening from the Dock is instant.
    if (process.platform === 'darwin') hideWindow(win);
    // Elsewhere closing the window quits Pane, or leaves it running, as Settings says.
    else app.quit();
  });
  win.on('show', leaveBackground);
  // Windows ends Pane as soon as this returns and sends no quit, so agents are marked here to resume
  // next time. Every step up to the saved rows is synchronous or an already settled promise.
  win.on('session-end', () => void markAgentsInterrupted());

  attachEditContextMenu(win.webContents);

  // Set main window on analytics manager for IPC forwarding
  if (analyticsManager) {
    analyticsManager.setMainWindow(mainWindow);
  }

  // Increase max listeners to prevent warning when many panels are active
  // Each panel can register multiple event listeners
  mainWindow.webContents.setMaxListeners(100);

  // Hand the renderer its per-window ptyHost data port on every load. This must
  // be registered before loadURL/loadFile below: those promises resolve on
  // did-finish-load, so a listener added after them never fires and terminals
  // silently drop all output once they switch to the port. `on` (not `once`)
  // re-attaches after renderer reloads, which replace the preload's port.
  mainWindow.webContents.on('did-finish-load', () => {
    if (ptyHostSupervisor && mainWindow && !mainWindow.isDestroyed()) {
      ptyHostSupervisor.attachWindow(mainWindow.webContents);
    }
  });

  // Security and opacity hook for every webview tag, including the docs dialog
  mainWindow.webContents.on('will-attach-webview', (_event, webPreferences, params) => {
    hardenWebviewPreferences(webPreferences);
    readWebviewReferrer(params);
    // An approval page (D-680): scripts on, walled off, with Pane's own preload in an isolated world.
    if (isApprovalPageWebview(params)) approvalPagePreferences(webPreferences, __dirname);
  });
  // Before any webview names the partition: it must be created with this session's setup.
  approvalPageSession();
  registerApprovalPageIpc();

  // Set up popup interception on webviews IMMEDIATELY when they attach (before any page loads).
  // This prevents the race condition where a page calls window.open() before dom-ready fires.
  // The context map (panelId/sessionId) is populated later by the browser-panel:register-webview IPC.
  mainWindow.webContents.on('did-attach-webview', (_event, wvContents: WebContents) => {
    attachEditContextMenu(wvContents, () => {
      const context = webviewContextMap.get(wvContents.id);
      if (!context?.viewLive) return [];
      return [{ label: 'View live', click: () => mainWindow?.webContents.send(BROWSER_VIEW_LIVE_CHANNEL, { panelId: context.panelId }) }];
    });
    const openOutside = (url: string) => void openExternalUrl(url).catch((error) => {
      console.error('[BrowserPanel] Did not open popup URL externally:', error);
    });
    routeWebviewPopups(wvContents, {
      contextOf: id => webviewContextMap.get(id),
      openBrowserTab: request => mainWindow?.webContents.send('browser-panel:popup-requested', request),
      // The docs dialog opens its new-window links like any link from your work (Settings > Links).
      openExternal: url => wvContents.session === session.fromPartition(DOCS_BROWSER_PARTITION) ? mainWindow?.webContents.send('docs:open-link', url) : openOutside(url),
      openPaneLink,
      offerApp: ({ url, panelId }) => offerAppLink(url, panelId, sendTabNotice),
      refuseSignIn: ({ url, site, panelId, blocked }) => { if (panelId) refuseSignIn(panelId, site, url, blocked && 'blocked'); },
      popupTab: popupTabFor,
    });

    // An approval page goes nowhere and opens nothing; its links reach Pane through its preload (D-680).
    if (wvContents.session === approvalPageSession()) confineApprovalPage(wvContents);

    wvContents.setBackgroundThrottling(true);
    // One cleanup per guest, however many times its find bar opens and closes.
    const guestId = wvContents.id;
    wvContents.once('destroyed', () => { findActiveWebviews.delete(guestId); paneFindWebviews.delete(guestId); });

    // Forward Pane's hotkeys from webview to renderer (see webviewKeyForwarding.ts).
    // Webviews are separate processes — keyboard events inside them never reach
    // the renderer's window listener where the hotkey system lives. Pane's find
    // keys (Cmd/Ctrl+F, Cmd/Ctrl+G, Shift+Cmd/Ctrl+G) are taken from browser
    // tabs and from pages inside a Pane find surface (an approval's pages, which
    // the renderer names with browser-panel:set-pane-find), and Escape
    // only while the find bar searching that page is open; every other key
    // stays with the page.
    // A page keeps the first step of a two-step key (⌘K is many sites' search);
    // this remembers it so ⌘K ⌘M still reaches Pane (D-250).
    // Clicks inside a page never reach Pane's DOM, so the split it sits in
    // learns it is the active one from here (P3: keys act on the split you are in).
    wvContents.on('focus', () => {
      const context = webviewContextMap.get(wvContents.id);
      if (context) mainWindow?.webContents.send('browser-panel:page-focused', { panelId: context.panelId });
    });
    const keySequence = createWebviewSequenceState();
    const zoomer = pageZoomer(wvContents);
    zoomer.onChange(zoom => {
      const context = webviewContextMap.get(wvContents.id);
      if (context) mainWindow?.webContents.send(BROWSER_PAGE_ZOOM_CHANNEL, { panelId: context.panelId, zoom });
    });
    wvContents.on('input-event', (_event, input) => {
      if (input.type !== 'mouseWheel' || !input.modifiers?.includes('control')) return;
      if (!webviewContextMap.has(wvContents.id) || syntheticInputInFlight(wvContents.id)) return;
      void zoomer.personPinched().catch(cause => console.warn('[BrowserPanel] Could not zoom the page:', cause));
    });
    wvContents.on('before-input-event', (event, input) => {
      // The person's keys that reach a page an agent's click may just have focused wait until the window has focus back.
      const key = heldKey(input);
      if (key && !driverSendingKey(wvContents.id)) {
        const mayHold = key.type === 'keyDown' && webviewContextMap.has(wvContents.id) && pageMayHaveTakenFocus(wvContents.id);
        if (keyHold.pageKey(wvContents.id, key, mayHold)) {
          event.preventDefault();
          return;
        }
      }
      if (input.type !== 'keyDown') return;
      // An agent's keys belong to the page: Meta+W from browser_press never closes a Pane tab.
      if (syntheticInputInFlight(wvContents.id)) return;
      const isBrowserTab = webviewContextMap.has(wvContents.id);
      const forwarded = webviewKeysToForward(input, {
        config: configManager.getConfig(),
        isBrowserTab,
        // An approval's linked page or web page: Pane's find searches it. Any other page keeps its keys.
        paneFind: isBrowserTab || paneFindWebviews.has(wvContents.id),
        findActive: findActiveWebviews.has(wvContents.id),
      }, keySequence);
      if (forwarded.length === 0) {
        // ⌘= / ⌘- / ⌘⇧0 zoom a browser tab's page, and from any other page (the docs dialog's) Pane's window.
        const pageZoom = isBrowserTab ? pageZoomForInput(input, configManager.getConfig()) : null;
        if (pageZoom) {
          event.preventDefault();
          void zoomer.step(pageZoom).catch(cause => console.warn('[BrowserPanel] Could not zoom the page:', cause));
          return;
        }
        // A page has the key first and says when it leaves it (browserPagePreload.ts). A PDF's viewer, which
        // runs none of Pane's code, never does.
        if (isBrowserTab && isPrintKey(input, configManager.getConfig()) && wvContents.focusedFrame && !/^(https?|file):/i.test(wvContents.focusedFrame.url)) {
          event.preventDefault();
          printKeyPressed(wvContents);
          return;
        }
        const zoom = appZoomForInput(input, configManager.getConfig());
        if (zoom && mainWindow && !mainWindow.isDestroyed()) {
          event.preventDefault();
          applyAppZoom(mainWindow.webContents, zoom);
        }
        return;
      }

      event.preventDefault();
      if (input.key === 'Escape') {
        // Names the tab, since focus in Pane's window may be anywhere while the page has it.
        const context = webviewContextMap.get(wvContents.id);
        // A browser tab is named by its tab; an approval's page by its guest, which its surface searches.
        mainWindow?.webContents.send('browser-panel:find-escape', context ? { panelId: context.panelId } : { webContentsId: wvContents.id });
        return;
      }
      for (const press of forwarded) {
        mainWindow?.webContents.send('synthetic-keydown', {
          key: press.key,
          code: press.code,
          ctrlKey: press.control,
          metaKey: press.meta,
          shiftKey: press.shift,
          altKey: press.alt,
        });
      }
    });

    // Apply the same localhost header-stripping to the webview's session/partition.
    // Without this, webview partitions don't inherit the defaultSession's onHeadersReceived
    // hook, so localhost apps that send X-Frame-Options headers would be blocked.
    // Only register once per session to avoid duplicate listeners accumulating.
    // The approval pages' session keeps the rules it was made with: it refuses everything.
    const wvSession = wvContents.session;
    if (wvSession !== session.defaultSession && wvSession !== approvalPageSession() && !preparedPageSessions.has(wvSession)) {
      preparedPageSessions.add(wvSession);
      // A page asking the OS to open an app link (zoommtg:, slack:) waits for the person's OK in its tab (appLinks.ts).
      limitPagePermissions(wvSession, (url, contents) => {
        const context = contents ? webviewContextMap.get(contents.id) : undefined;
        if (context) offerAppLink(url, context.panelId, sendTabNotice);
      });
      wvSession.webRequest.onHeadersReceived(
        { urls: [
          'http://localhost:*/*', 'http://127.0.0.1:*/*',
          'https://localhost:*/*', 'https://127.0.0.1:*/*',
          'http://[::1]:*/*', 'https://[::1]:*/*'
        ] },
        (details, callback) => {
          const responseHeaders = { ...details.responseHeaders };
          for (const key of Object.keys(responseHeaders)) {
            if (key.toLowerCase() === 'x-frame-options') {
              delete responseHeaders[key];
            }
            if (key.toLowerCase() === 'content-security-policy') {
              responseHeaders[key] = responseHeaders[key].map((value: string) =>
                value.replace(/frame-ancestors\s+[^;]+;?\s*/gi, '')
              );
            }
          }
          callback({ responseHeaders });
        }
      );
    }
  });

  // Browser tab handlers; inline DevTools live in browserPanelHost.ts.
  // Guard: only register once (createWindow can be called again on macOS activate).
  if (!devToolsHandlersRegistered) {
  devToolsHandlersRegistered = true;
  ipcMain.handle('browser-panel:open-app-link', async (_, id: string) => {
    try {
      await openOfferedAppLink(id);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof PaneError ? paneErrorText(error) : error instanceof Error ? error.message : 'Pane could not open the app' };
    }
  });
  ipcMain.handle('browser-panel:set-pane-find', (_, wcId: number) => {
    // The guest's 'destroyed' handler (did-attach-webview) removes it when it goes.
    const guest = webContents.fromId(wcId);
    if (guest && !guest.isDestroyed()) paneFindWebviews.add(wcId);
    return { success: true };
  });
  ipcMain.handle('browser-panel:set-find-active', (_, wcId: number, active: boolean) => {
    // The guest's 'destroyed' handler (did-attach-webview) removes it when it goes.
    const guest = webContents.fromId(wcId);
    if (active && guest && !guest.isDestroyed()) findActiveWebviews.add(wcId);
    else findActiveWebviews.delete(wcId);
    return { success: true };
  });
  ipcMain.handle('browser-panel:zoom', async (_, wcId: number, step: ZoomStep) => {
    const guest = webviewContextMap.has(wcId) ? webContents.fromId(wcId) : undefined;
    if (!guest || guest.isDestroyed()) return { success: false, error: 'The page is not open yet' };
    try {
      await pageZoomer(guest).step(step);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Pane could not zoom the page' };
    }
  });
  ipcMain.handle('browser-panel:paste', (_, panelId: string) => { pasteInTab(panelId); });
  ipcMain.handle('browser-panel:print', async (_, panelId: string) => {
    try {
      await printTab(panelId);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof PaneError ? paneErrorText(error) : reasonOf(error) };
    }
  });
  // The browser tab whose toolbar, find bar or streamed page has focus in the window, for the zoom and print keys.
  ipcMain.handle('browser-panel:set-focused', (_, panelId: string, focused: boolean) => {
    if (focused) focusedBrowserTab = panelId;
    else if (focusedBrowserTab === panelId) focusedBrowserTab = undefined;
    return { success: true };
  });
  // A page took the window's keyboard focus: the window gives it back when an agent's click moved it.
  ipcMain.handle('browser-panel:page-took-focus', (_, wcId: number) => ({ success: true, keep: !pageMayHaveTakenFocus(wcId) }));
  // The window says where focus settled after a page had it: keys the page caught go back only to where they were typed.
  ipcMain.handle('browser-panel:page-focus-settled', (_, wcId: number, where: FocusSettled) => {
    if (where !== 'kept') personLeftPage(wcId);
    keyHold.settled(wcId, where);
    return { success: true };
  });
  ipcMain.handle('browser-panel:open-devtools-inline', async (_, pageWcId: number, bounds: Electron.Rectangle) => {
    try {
      if (!mainWindow) return { success: false, error: 'WebContents or window not found' };
      openInlineDevTools(mainWindow, pageWcId, bounds);
      return { success: true };
    } catch (error) {
      console.error('[IPC] Failed to open inline devtools:', error);
      return { success: false, error: error instanceof PaneError ? paneErrorText(error) : error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('browser-panel:resize-devtools', async (_, pageWcId: number, bounds: Electron.Rectangle) => {
    resizeInlineDevTools(pageWcId, bounds);
    return { success: true };
  });

  ipcMain.handle('browser-panel:close-devtools', async (_, pageWcId: number) => {
    try {
      closeInlineDevTools(pageWcId);
      return { success: true };
    } catch (error) {
      console.error('[IPC] Failed to close devtools:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  } // end devToolsHandlersRegistered guard

  // Prevent Ctrl+W / Cmd+W from closing the Electron window so the renderer
  // can use it to close tabs, and take a macOS menu key a Pane command owns now
  // (⌘H remapped, the ⌘M of ⌘K ⌘M) from the menu. We intercept at
  // before-input-event, where preventDefault also stops menu shortcuts, and
  // re-emit the key as a DOM keydown via IPC so the renderer's hotkey system sees it.
  // View › Zoom's keys are answered here too, on this window (appZoomForInput).
  const menuKeys = createMenuKeyState();
  // A reloaded window has no focus until its tabs report it again.
  mainWindow.webContents.on('did-finish-load', () => { focusedBrowserTab = undefined; });
  // The page that showed other computers' screens is going.
  mainWindow.webContents.on('did-start-navigation', (details) => { if (details.isMainFrame && !details.isSameDocument) computerScreens?.closeAll(); });
  mainWindow.webContents.on('render-process-gone', () => computerScreens?.closeAll());
  mainWindow.webContents.on('destroyed', () => computerScreens?.closeAll());
  mainWindow.webContents.on('before-input-event', (event, input) => {
    // Another computer's screen has the keyboard: every key goes to the page, which sends it there.
    if (computerHasKeys) return;
    // Keys after ones a page caught wait behind them, so the person's text arrives in order.
    const key = heldKey(input);
    if (key && keyHold.windowKey(key)) {
      event.preventDefault();
      return;
    }
    const config = configManager.getConfig();
    const shortcutsOn = areKeyboardShortcutsEnabled(config);
    const takeFromMenu = shortcutsOn && menuKeyTakenFromWindow(input, config, menuKeys);
    if (input.type === 'keyDown' && shortcutsOn && (isWindowCloseInput(input) || takeFromMenu)) {
      event.preventDefault();
      mainWindow?.webContents.send('synthetic-keydown', {
        key: input.key,
        code: input.code,
        ctrlKey: input.control,
        metaKey: input.meta,
        shiftKey: input.shift,
        altKey: input.alt,
      });
      return;
    }
    const pageZoom = focusedBrowserTab ? pageZoomForInput(input, config) : null;
    if (pageZoom) {
      event.preventDefault();
      mainWindow?.webContents.send(BROWSER_PAGE_ZOOM_KEY_CHANNEL, { panelId: focusedBrowserTab, step: pageZoom });
      return;
    }
    if (focusedBrowserTab && isPrintKey(input, config)) {
      event.preventDefault();
      mainWindow?.webContents.send(BROWSER_PRINT_KEY_CHANNEL, { panelId: focusedBrowserTab });
      return;
    }
    // Main zooms the window itself: the menu never matches a plain ⌘= (appZoomForInput).
    const zoom = appZoomForInput(input, config);
    if (zoom && mainWindow) {
      event.preventDefault();
      applyAppZoom(mainWindow.webContents, zoom);
    }
  });

  if (isDevelopment) {
    const devPort = getViteDevPort();
    await mainWindow.loadURL(`http://localhost:${devPort}`);
    // DevTools stay closed unless asked for: PANE_OPEN_DEVTOOLS=1 pnpm dev.
    if (process.env.PANE_OPEN_DEVTOOLS === '1') {
      mainWindow.webContents.openDevTools();
    }

  } else {
    // In production, use app.getAppPath() to get the root directory
    // This works correctly whether the app is packaged in ASAR or not
    const indexPath = path.join(app.getAppPath(), 'frontend/dist/index.html');
    console.log('Loading index.html from:', indexPath);

    try {
      await mainWindow.loadFile(indexPath);
    } catch (error) {
      console.error('Failed to load index.html:', error);
      console.error('App path:', app.getAppPath());
      console.error('__dirname:', __dirname);
      
      // Fallback: try relative path (for edge cases)
      const fallbackPath = path.join(__dirname, '../../../../frontend/dist/index.html');
      console.error('Trying fallback path:', fallbackPath);
      try {
        await mainWindow.loadFile(fallbackPath);
      } catch (fallbackError) {
        console.error('Fallback path also failed:', fallbackError);
      }
    }
  }

  // Set the app title based on development mode and worktree
  setAppTitle();

  // Always apply the configured scale. Chromium can retain a zoom level for
  // this origin across windows, including when the configured scale is 1x.
  mainWindow.webContents.setZoomFactor(configManager.getConfig().uiScale ?? 1);

  mainWindow.on('closed', () => {
    mainWindow = null;
    // Hidden windows holding browser tabs' pages never keep Pane open without its window.
    closeHostedPagesWithWindow();
    closeTabWindows();
    mainWindowRevealed = false;
    rendererReady = false;
    // No window is no one looking; a new window's renderer reports itself on screen.
    paneDaemonHost?.services.backgroundActivity?.setWindowState({ focused: false, visible: false });
  });

  // Log any console messages from the renderer
  mainWindow.webContents.on('console-message', (event) => {
    const { level, message, lineNumber, sourceId } = event;
    // Skip messages that are already prefixed to avoid circular logging
    if (message.includes('[Main Process]') || message.includes('[Renderer]')) {
      return;
    }
    // Also skip Electron security warnings and other system messages
    if (message.includes('Electron Security Warning') || sourceId.includes('electron/js2c')) {
      return;
    }

    // In development, log ALL console messages to help with debugging
    if (isDevelopment) {
      const timestamp = new Date().toISOString();
      const logMessage = `[${timestamp}] [FRONTEND ${level.toUpperCase()}] ${message}`;

      // Also write to debug log file for Claude Code to read
      const debugLogPath = path.join(process.cwd(), 'frontend-debug.log');
      const logLine = `${logMessage} (${path.basename(sourceId)}:${lineNumber})\n`;

      try {
        fs.appendFileSync(debugLogPath, logLine);
      } catch (error) {
        // Don't crash if we can't write to the log file
        console.error('Failed to write to debug log:', error);
      }
    }
  });

  // Override console methods to forward to renderer and logger
  console.log = (...args: PaneEventArgument[]) => {
    // Format the message
    const message = args.map(arg => safeDiagnosticValue(arg)).join(' ');

    // Write to logger if available
    if (logger) {
      logger.info(message);
    } else {
      originalLog.apply(console, args);
    }

    // In development, also write to backend debug log file
    if (isDevelopment) {
      const timestamp = new Date().toISOString();
      const logMessage = `[${timestamp}] [BACKEND LOG] ${message}`;
      const debugLogPath = path.join(process.cwd(), 'backend-debug.log');
      const logLine = `${logMessage}\n`;

      try {
        fs.appendFileSync(debugLogPath, logLine);
      } catch (error) {
        // Don't crash if we can't write to the log file
        originalLog('[Main] Failed to write to backend debug log:', error);
      }
    }

    // Forward to renderer
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.send('main-log', 'log', message);
      } catch (e) {
        // If sending to renderer fails, use original console to avoid recursion
        originalLog('[Main] Failed to send log to renderer:', e);
      }
    }
  };

  console.error = (...args: PaneEventArgument[]) => {
    // Prevent infinite recursion by checking if we're already in an error handler
    if (isHandlingConsoleError) {
      return originalError.apply(console, args);
    }
    
    isHandlingConsoleError = true;
    
    try {
      // If logger is not initialized or we're in the logger itself, use original console
      if (!logger) {
        originalError.apply(console, args);
        return;
      }

      const message = args.map(arg => safeDiagnosticValue(arg)).join(' ');

      // Extract Error object if present
      const errorObj = args.find((arg): arg is Error => arg instanceof Error);

      // Use logger but with recursion protection
      logger.error(message, errorObj);

      // In development, also write to backend debug log file
      if (isDevelopment) {
        const timestamp = new Date().toISOString();
        const logMessage = `[${timestamp}] [BACKEND ERROR] ${message}`;
        const debugLogPath = path.join(process.cwd(), 'backend-debug.log');
        const logLine = `${logMessage}\n`;

        try {
          fs.appendFileSync(debugLogPath, logLine);
        } catch (error) {
          // Don't crash if we can't write to the log file
          originalError('[Main] Failed to write to backend debug log:', error);
        }
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        try {
          mainWindow.webContents.send('main-log', 'error', message);
        } catch (e) {
          // If sending to renderer fails, use original console to avoid recursion
          originalError('[Main] Failed to send error to renderer:', e);
        }
      }
    } catch {
      // If anything fails in the error handler, fall back to original
      originalError.apply(console, args);
    } finally {
      isHandlingConsoleError = false;
    }
  };

  console.warn = (...args: PaneEventArgument[]) => {
    const message = args.map(arg => safeDiagnosticValue(arg)).join(' ');

    // Extract Error object if present for warnings too
    const errorObj = args.find((arg): arg is Error => arg instanceof Error);

    if (logger) {
      logger.warn(message, errorObj);
    } else {
      originalWarn.apply(console, args);
    }

    // In development, also write to backend debug log file
    if (isDevelopment) {
      const timestamp = new Date().toISOString();
      const logMessage = `[${timestamp}] [BACKEND WARNING] ${message}`;
      const debugLogPath = path.join(process.cwd(), 'backend-debug.log');
      const logLine = `${logMessage}\n`;

      try {
        fs.appendFileSync(debugLogPath, logLine);
      } catch (error) {
        // Don't crash if we can't write to the log file
        originalWarn('[Main] Failed to write to backend debug log:', error);
      }
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.send('main-log', 'warn', message);
      } catch (e) {
        // If sending to renderer fails, use original console to avoid recursion
        originalWarn('[Main] Failed to send warning to renderer:', e);
      }
    }
  };

  console.info = (...args: PaneEventArgument[]) => {
    const message = args.map(arg => safeDiagnosticValue(arg)).join(' ');

    if (logger) {
      logger.info(message);
    } else {
      originalInfo.apply(console, args);
    }

    // In development, also write to backend debug log file
    if (isDevelopment) {
      const timestamp = new Date().toISOString();
      const logMessage = `[${timestamp}] [BACKEND INFO] ${message}`;
      const debugLogPath = path.join(process.cwd(), 'backend-debug.log');
      const logLine = `${logMessage}\n`;

      try {
        fs.appendFileSync(debugLogPath, logLine);
      } catch (error) {
        // Don't crash if we can't write to the log file
        originalInfo('[Main] Failed to write to backend debug log:', error);
      }
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.send('main-log', 'info', message);
      } catch (e) {
        // If sending to renderer fails, use original console to avoid recursion
        originalInfo('[Main] Failed to send info to renderer:', e);
      }
    }
  };

  console.debug = (...args: PaneEventArgument[]) => {
    const message = args.map(arg => safeDiagnosticValue(arg)).join(' ');

    // In development, also write to backend debug log file
    if (isDevelopment) {
      const timestamp = new Date().toISOString();
      const logMessage = `[${timestamp}] [BACKEND DEBUG] ${message}`;
      const debugLogPath = path.join(process.cwd(), 'backend-debug.log');
      const logLine = `${logMessage}\n`;

      try {
        fs.appendFileSync(debugLogPath, logLine);
      } catch (error) {
        // Don't crash if we can't write to the log file
        console.error('[Main] Failed to write to backend debug log:', error);
      }
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.send('main-log', 'debug', message);
      } catch (e) {
        // If sending to renderer fails, use original console to avoid recursion
        console.error('[Main] Failed to send debug to renderer:', e);
      }
    }
  };

  // Handle renderer process crashes with recovery
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[RendererLifecycle] render-process-gone:', details.reason, details);
    if (details.reason === 'crashed' || details.reason === 'oom') {
      analyticsManager?.captureException(undefined, details.reason === 'oom' ? 'renderer-oom' : 'renderer-crash');
    }
    if (details.reason === 'crashed' || details.reason === 'oom' || details.reason === 'killed') {
      // Attempt to reload the renderer
      console.log('[Main] Attempting to recover renderer...');
      try {
        mainWindow?.webContents.reload();
      } catch (err) {
        console.error('[Main] Failed to reload renderer after crash:', err);
      }
    }
  });

  mainWindow.webContents.on('unresponsive', () => {
    console.warn('[RendererLifecycle] unresponsive');
  });

  mainWindow.webContents.on('responsive', () => {
    console.log('[RendererLifecycle] responsive');
  });

  // Handle window focus/blur/minimize for smart git status polling and
  // renderer-side notification gating. Send focus state to renderer so
  // useNotifications can use the reliable BrowserWindow source of truth
  // instead of document.hasFocus() (which lies when DevTools is focused).
  mainWindow.on('focus', () => {
    mainWindow?.webContents.send('window:focus-changed', true);
    paneDaemonHost?.services.backgroundActivity?.setWindowState({ focused: true });
    if (gitStatusManager) {
      gitStatusManager.handleVisibilityChange(false); // false = visible/focused
    }
    resourceMonitorService.handleVisibilityChange(false);
  });

  mainWindow.on('blur', () => {
    mainWindow?.webContents.send('window:focus-changed', false);
    paneDaemonHost?.services.backgroundActivity?.setWindowState({ focused: false });
    if (gitStatusManager) {
      gitStatusManager.handleVisibilityChange(true); // true = hidden/blurred
    }
    resourceMonitorService.handleVisibilityChange(true);
  });

  mainWindow.on('minimize', () => {
    mainWindow?.webContents.send('window:focus-changed', false);
    paneDaemonHost?.services.backgroundActivity?.setWindowState({ focused: false, visible: false });
    if (gitStatusManager) {
      gitStatusManager.handleVisibilityChange(true); // true = hidden/minimized
    }
    resourceMonitorService.handleVisibilityChange(true);
  });

  mainWindow.on('restore', () => {
    // Don't assume restore = focused. The OS will fire 'focus' if/when the user
    // actually focuses the window; that is what restarts git/resource work.
    const focused = mainWindow?.isFocused() ?? false;
    mainWindow?.webContents.send('window:focus-changed', focused);
    paneDaemonHost?.services.backgroundActivity?.setWindowState({ focused, visible: true });
  });
}

async function initializeServices() {
  const electronPaneEventSink = {
    send(channel: string, ...args: PaneEventArgument[]) {
      machineConnections?.forwardLocal(channel, args);
      if (!remotePaneClientController.shouldForwardLocalRendererEvent(channel)) {
        return;
      }

      const window = mainWindow;
      if (!window || window.isDestroyed()) {
        return;
      }

      window.webContents.send(channel, ...args);
    },
  };

  paneDaemonHost = await createPaneDaemonHost({
    app,
    getMainWindow: () => mainWindow,
    getPtyHostRuntime: () => ptyHostSupervisor,
    getWebviewContextMap: () => webviewContextMap,
    rendererEventSink: electronPaneEventSink,
  });

  const services = paneDaemonHost.services;
  if (!services.logger || !services.archiveProgressManager || !services.analyticsManager) {
    throw new Error('Pane daemon host did not initialize required core services');
  }
  configManager = services.configManager;
  databaseService = services.databaseService;
  sessionManager = services.sessionManager;
  worktreeManager = services.worktreeManager;
  claudeCodeManager = services.claudeCodeManager;
  gitStatusManager = services.gitStatusManager;
  runCommandManager = services.runCommandManager;
  versionChecker = services.versionChecker;
  logger = services.logger;
  archiveProgressManager = services.archiveProgressManager;
  analyticsManager = services.analyticsManager;
  const backgroundActivity = services.backgroundActivity;
  // Linux reports a locked screen only when asked; the keep-awake poll asks while agents work.
  powerSaveManager = new PowerSaveManager(configManager, sessionManager, terminalPanelManager, {
    logger,
    onPoll: () => backgroundActivity?.evaluate('the Linux power poll ran'),
  });
  backgroundActivity?.on('change', (away: boolean) => usageManager.setPaused(away));
  usageManager.setPaused(backgroundActivity?.isAway() ?? false);
  powerSaveManager.sync();
  const navigationMemory = new UIStateManager(databaseService);
  startRestartToUpdate({
    getMainWindow: () => mainWindow,
    configManager,
    readNavigation: () => {
      const hostId = getActiveRemoteHostId(configManager.getConfig().remoteDaemon);
      const memory = navigationMemory.getNavigationMemory(hostId);
      return memory ? { hostId, memory } : null;
    },
    archiveProgressManager,
  });

  leaderboardService = new LeaderboardService(configManager);
  registerLeaderboardHandlers(ipcMain, leaderboardService);
  usageManager.onScanComplete(() => { void leaderboardService.submitAfterScan(); });

  // One connection per saved machine, shared by key sharing and All machines; started with key sharing.
  const { commandRegistry } = paneDaemonHost;
  machineConnections = new MachineConnections({
    configManager,
    invokeLocal: (channel, args) => commandRegistry.invoke(channel, args),
    routes: remotePaneClientController,
    // D-500: a saved computer is yours when its Tailscale owner is this computer's Tailscale login.
    ownership: {
      check: (tailnet) => tailnetLoginMatches(tailnet, readTailscaleStatus),
      save: (computerId, mine, relay) => remotePaneClientController.saveOwnership(computerId, mine, relay),
      relayKey: (tailnet, secret) => tailnetRelayKey(tailnet, secret, readTailscaleStatus),
    },
  });
  registerMachineConnectionHandlers(ipcMain, machineConnections, {
    // A Session started with a profile on another computer runs that computer's copy, brought up to date first.
    beforeCreateSession: (machineId, plugin) => profileSync()?.bringCurrent(plugin, machineId) ?? Promise.resolve(),
  });
  computerScreens = new ComputerScreens({
    machines: machineConnections,
    clipboard,
    emit: event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('computer-screen:event', event); },
    keysChanged: (on) => {
      computerHasKeys = on;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.setIgnoreMenuShortcuts(on);
    },
  });
  registerComputerScreenHandlers(ipcMain, computerScreens, sentByPane);
  // This computer's own Sessions list beside the mirrored machines, for its rows in a window showing another machine (T-116 D-20).
  machineMirrorHandlers = registerMachineMirrorHandlers(ipcMain, () => machineMirror, machineConnections, {
    index: async () => (await paneDaemonHost?.services.sessionSnapshots?.index()) ?? [],
    snapshot: async sessionId => paneDaemonHost?.services.sessionSnapshots?.snapshot(sessionId),
  });
  // A switch to a machine this connection heard from in the last 30 s skips the connection checklist.
  remotePaneClientController.setRecentAnswers((computerId, ms) => machineConnections?.answeredWithin(computerId, ms) ?? null);
  // The window reached a machine its background connection still counts as offline: that connection retries now.
  remotePaneClientController.on('state-changed', () => {
    const state = remotePaneClientController.getConnectionState();
    if (state.mode === 'remote' && state.status === 'connected' && state.activeProfileId) machineConnections?.retryIfOffline(state.activeProfileId);
  });
  setDeviceMachines(machineConnections);
  const machines = machineConnections;
  const activity = new PersonActivity({ idleSeconds: () => idleSeconds(Infinity), presence: personPresence, computers: () => [...machines.toldOfActivity(), ...connectedComputers.list()] });
  personActivity = activity;
  activity.check();
  machines.subscribe(event => { if (event.type === 'machines') activity.check(); });
  connectedComputers.onArrive(() => activity.check());
  powerMonitor.on('lock-screen', () => activity.check());
  powerMonitor.on('unlock-screen', () => activity.check());
  powerMonitor.on('suspend', () => { activity.sleep(); machines.suspend(); });
  powerMonitor.on('resume', () => { machines.resume(); activity.wake(); });
  // The Notify inbox, badge and tray count cover every saved machine, in any mode.
  followSavedMachines(machineConnections);
  machines.followSessionMembers(services);

  // Read before the first identity lookup overwrites it, so the renderer can
  // tell when the desktop id changed since the last launch.
  const previousAnalyticsDistinctId = configManager.getAnalyticsDistinctId();
  ipcMain.handle('analytics:get-identity', async () => {
    try {
      const installId = await configManager.getOrCreateAnalyticsInstallId();
      const currentVersion = analyticsLaunchContext.appVersion || app.getVersion();
      const previousVersion =
        analyticsLaunchContext.previousVersion !== undefined
          ? analyticsLaunchContext.previousVersion
          : databaseService.getLastAppVersion();
      const isFirstLaunch = analyticsLaunchContext.isFirstLaunch ?? previousVersion === null;
      const identity = await resolveAnalyticsIdentity(configManager.getAnalyticsDistinctId(), installId);
      const webDistinctId = readWebAttribution(getAppDirectory());
      if (webDistinctId) {
        identity.webDistinctId = webDistinctId;
      }
      identity.appVersion = currentVersion;
      identity.platform = os.platform();
      identity.electronVersion = process.versions.electron;
      identity.environment = analyticsEnvironment(app.isPackaged);
      identity.webAttributionPresent = webDistinctId !== undefined;
      identity.isFirstLaunch = isFirstLaunch;
      identity.previousVersion = previousVersion;
      identity.previousDistinctId = previousAnalyticsDistinctId;
      await configManager.setAnalyticsIdentity(identity);
      return { success: true, data: identity };
    } catch (error) {
      console.error('[Analytics] Failed to resolve identity:', error);
      return { success: false, error: 'Failed to resolve analytics identity' };
    }
  });

  ipcMain.handle('analytics:redeem-attribution', async () => {
    try {
      await fs.promises.unlink(path.join(getAppDirectory(), 'attribution_ref')).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error;
        }
      });
      return { success: true };
    } catch (error) {
      console.error('[Analytics] Failed to redeem attribution:', error);
      return { success: false, error: 'Failed to redeem analytics attribution' };
    }
  });

  // Receive the renderer's PostHog distinct ID so shutdown analytics use the same identity
  ipcMain.on('analytics:sync-distinct-id', async (_event: Electron.IpcMainEvent, distinctId: string) => {
    try {
      await configManager.setAnalyticsDistinctId(distinctId);
    } catch (error) {
      console.error('[Analytics] Failed to persist distinct ID:', error);
    }
  });

  // Console log IPC handler. The preload console wrapper (dev-only) forwards
  // every renderer console call here for frontend-debug.log capture. Renderer
  // callers can also invoke this directly and set `toMainLog: true` to also
  // land the message in the main Logger's pane-*.log — used for surfacing
  // WebGL lifecycle events so ARM-Windows validation can confirm WebGL loaded
  // in production builds, where the preload wrapper is inactive.
  ipcMain.handle('console:log', (_event, logData: { level: string; args: string[]; timestamp: string; source: string; toMainLog?: boolean }) => {
    const { level, args, timestamp, source, toMainLog } = logData;
    const message = args.join(' ');

    if (isDevelopment) {
      const logLine = `[${timestamp}] [${source.toUpperCase()} ${level.toUpperCase()}] ${message}\n`;
      const debugLogPath = path.join(process.cwd(), 'frontend-debug.log');
      try {
        fs.appendFileSync(debugLogPath, logLine);
      } catch (error) {
        console.error('Failed to write console log to debug file:', error);
      }
      console.log(`[Frontend ${level}] ${message}`);
    }

    if (toMainLog) {
      const forwarded = `[${source}] ${message}`;
      if (level === 'error') {
        logger.error(forwarded);
      } else if (level === 'warn') {
        logger.warn(forwarded);
      } else {
        logger.info(forwarded);
      }
    }
  });

  ipcMain.handle('diagnostics:renderer-fatal', (_event, payload: RendererDiagnosticPayload) => {
    logger.error(`[RendererFatal] ${formatRendererDiagnostic(payload || {})}`);
    const error = new Error();
    error.stack = payload?.stack;
    // The first line is used only to classify built-in types, never transmitted.
    const name = error.stack?.split(':', 1)[0];
    if (name) error.name = name;
    const source = payload?.kind === 'error-boundary' ? 'react-boundary'
      : payload?.kind === 'unhandledrejection' ? 'renderer-rejection' : 'renderer-error';
    analyticsManager.captureException(error, source);
    return { success: true };
  });
}

// Web pages (browser tabs, their hidden pages and sign-in popups, the docs viewer) see a plain Chrome,
// in the app and in the headless daemon. It is the app's own fallback because a popup's first request
// ignores its session's user agent. Pane's window uses the default session, which keeps Electron's.
const electronUserAgent = app.userAgentFallback;
app.userAgentFallback = chromeUserAgent(electronUserAgent);
app.on('session-created', created => {
  if (created === session.defaultSession) created.setUserAgent(electronUserAgent);
});

if (launchRemoteSetup) {
  // A rejection here used to go unhandled, which left the process alive with no
  // output instead of failing: remote setup is a print-and-exit path, so a throw
  // that never reaches app.exit() reads as a hang.
  void runRemoteSetupCli(process.argv).then((exitCode) => {
    app.exit(exitCode);
  }).catch((error) => {
    console.error('[Main] Remote setup failed:', error instanceof Error ? (error.stack ?? error.message) : error);
    app.exit(1);
  });
} else if (launchHeadlessDaemon) {
  startHeadlessPaneProcess();
} else if (!acquireSingleInstanceLock()) {
  // The running Pane gets this launch's argv through second-instance.
  app.quit();
} else {
  // pane:// links: macOS delivers them as open-url (also before ready); Windows and Linux
  // start Pane with the link in argv. Links wait for the window, then go through the daemon.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    openPaneLink(url);
  });
  pendingPaneLink = findPaneLinkArg(process.argv);
  app.on('second-instance', (_event, argv) => {
    const link = findPaneLinkArg(argv);
    // On macOS the Dock, Finder and Spotlight reopen a running Pane through 'activate'; only a
    // process that ran the binary directly lands here, so without a link it doesn't raise the window.
    // Windows and Linux start a second process when the person opens Pane again.
    if (link || process.platform !== 'darwin') showMainWindow();
    if (link) openPaneLink(link);
  });
  // electron-updater sends this on every platform before its quit.
  nativeAutoUpdater.on('before-quit-for-update', () => {
    quitController.approve();
    // Squirrel closes every window before it installs an update.
    if (process.platform === 'darwin') setQuitting(true);
  });
  onQuitWithoutAsking(() => quitController.approve());

  app.whenReady().then(async () => {
    appStartTime = Date.now();
    watchSystemQuit();
    if (process.platform === 'darwin') {
      app.dock?.setIcon(path.join(__dirname, '../assets/icon-macos.png'));
    }
    // The menu's keys follow Pane's: an item steps aside from a key a Pane
    // command owns now, and Settings… shows Open Settings' current key. Config
    // loads in initializeServices, so the menu starts on the default keys and
    // is rebuilt from the person's once it has loaded.
    const installMenu = (config: Parameters<typeof activePaneChords>[0] & Parameters<typeof settingsMenuAccelerator>[0]) => {
      installApplicationMenu({
        isPackaged: app.isPackaged,
        onAction: sendMenuAction,
        onZoom: (zoom) => {
          if (mainWindow && !mainWindow.isDestroyed()) applyAppZoom(mainWindow.webContents, zoom);
        },
        onQuitAndStopAgents: quitWithoutAsking,
        paneChords: activePaneChords(config),
        settingsAccelerator: settingsMenuAccelerator(config),
        resetCustomTheme: configManager ? {
          enabled: configManager.customTheme.getState().theme !== null || configManager.customTheme.getState().error !== null,
          onClick: () => void configManager.customTheme.reset().catch((error) => console.error('[CustomTheme] Reset failed:', error)),
        } : undefined,
      });
    };
    installMenu({});

    // A second Pane launched only to open a link hands it to the running Pane and exits.
    if (pendingPaneLink && process.platform !== 'darwin' && await forwardPaneLinkToRunningPane(pendingPaneLink, getAppDirectory())) {
      app.exit(0);
      return;
    }
    if (!isOsIntegrationDisabled() && app.isPackaged) {
      if (!app.isDefaultProtocolClient(PANE_LINK_SCHEME)) app.setAsDefaultProtocolClient(PANE_LINK_SCHEME);
      registerAppImageLinkHandler();
    }

    console.log('[Main] App is ready, initializing services...');
    // Probe the login-shell PATH while services start, so the first command
    // after the window opens reads the cache instead of blocking on the shell.
    void warmShellPath();
    await initializeServices();
    installMenu(configManager.getConfig());
    configManager.on('config-updated', () => installMenu(configManager.getConfig()));
    configManager.customTheme.on('changed', () => installMenu(configManager.getConfig()));
    syncAutoStartOnBoot(app, configManager.getConfig().autoStartOnBoot !== false);
    void addRunpaneToUserPathBestEffort();
    if (!isOsIntegrationDisabled()) setTimeout(() => syncPaneMcpForApp({
      isPackaged: app.isPackaged,
      config: configManager.getConfig(),
      getProjects: () => databaseService.getAllProjects(),
    }), 5_000);
    console.log('[Main] Services initialized, creating window...');

  // Register before any renderer loads. useNotifications pulls this on mount
  // and will race a late registration inside createWindow/loadURL.
  ipcMain.handle('window:is-focused', () => mainWindow?.isFocused() ?? true);
  // The renderer knows when the window is covered or hidden (document.visibilityState); main does not.
  ipcMain.on('window:visibility-changed', (_event, visible: PaneCommandValue) => {
    paneDaemonHost?.services.backgroundActivity?.setWindowState({ visible: decodeBoundary(visible, boundary.boolean) });
  });
  // A clicked desktop notification opens its tab the way an OS pane:// link does.
  // The window comes forward even when the tab has since been closed.
  ipcMain.handle('window:open-pane-link', (_event, link: PaneCommandValue) => {
    showMainWindow();
    openPaneLink(decodeBoundary(link, boundary.string));
  });
  ipcMain.handle('app:quit-and-stop-agents', quitFromSidebar);
  registerStartupNotice(ipcMain, path.join(getAppDirectory(), '.running'));

  // Start the ptyHost supervisor before the window opens so the renderer's
  // preload listener for 'ptyHost-port' has a port to receive when the window
  // finishes loading. Gated on the `usePtyHost` setting: when off,
  // the supervisor is never forked and every spawn site falls through to the
  // legacy in-main `pty.spawn` path with zero ptyHost code executing.
  if (configManager.getUsePtyHost()) {
    try {
      ptyHostSupervisor = new PtyHostSupervisor();
      await ptyHostSupervisor.start();

      ptyHostSupervisor.on('renderer-ack', (ptyId: string, bytes: number) => {
        terminalPanelManager.acknowledgePtyHostBytes(ptyId, bytes);
      });

      // Auto-reattach: on ptyHost restart, every manager re-enters the spawn
      // path for its live panels. Order (per plan Task 6b / gotcha line 825):
      //   rejectPendingRpcs → keep manager maps → await nextReady → respawnAll
      // The supervisor keeps manager maps intact; the `ready-after-restart`
      // event marks "await nextReady" complete so we can drive respawnAll across
      // every manager in parallel.
      ptyHostSupervisor.on('ready-after-restart', () => {
        console.log('[ptyHost] ready-after-restart; fanning respawnAll across managers');
        const respawnTasks: Array<Promise<void>> = [
          terminalPanelManager.respawnAll(),
        ];
        if (claudeCodeManager) {
          respawnTasks.push(claudeCodeManager.respawnAll());
        }
        if (runCommandManager) {
          respawnTasks.push(runCommandManager.respawnAll());
        }
        if (sessionManager) {
          respawnTasks.push(sessionManager.respawnAll());
        }
        Promise.all(respawnTasks)
          .then(() => console.log('[ptyHost] respawnAll fan-out complete'))
          .catch((err) => console.error('[ptyHost] respawnAll fan-out error:', err));
      });
    } catch (error) {
      console.error('[ptyHost] supervisor failed to start; legacy pty.spawn path will be used', error);
      ptyHostSupervisor = null;
    }
  } else {
    console.log('[ptyHost] usePtyHost setting is disabled; skipping supervisor fork');
  }

  // Before the window loads, which can take seconds: Pane can be reopened meanwhile.
  app.on('activate', () => {
    if (mainWindow) {
      // Before the first reveal, the window's first paint decides when to show.
      if (mainWindowRevealed) showMainWindow();
      return;
    }
    // Hidden windows holding browser tabs' pages are not app windows.
    if (BrowserWindow.getAllWindows().every(isBrowserPageHost)) {
      console.log('[Main] Activating app, creating new window...');
      createWindow();
    }
  });

  await createWindow();
  console.log('[Main] Window created successfully');
  paneDaemonHost?.services.notifyService?.showAppInTray({
    runningAgents: () => terminalPanelManager.openAgentCount() + getChatTabManager().runningPanelIds().length,
    readyUpdate: () => getRestartToUpdateState().readyVersion,
    openPane: showMainWindow,
    restartToUpdate: () => restartToUpdate('tray'),
    quitAndStopAgents: quitWithoutAsking,
  });

  analyticsManager.startHeartbeat();

  // Track app lifecycle events
  try {
    const currentVersion = app.getVersion();
    const lastVersion = databaseService.getLastAppVersion();
    const isFirstLaunch = lastVersion === null;
    // Runs in the background; it reads lastVersion before recordAppOpen below replaces it.
    // Only the Pane that owns this data directory: it edits the repositories' git config.
    if (paneDaemonHost?.duties.housekeeping) void removePaneFsmonitorConfig(lastVersion, databaseService.getAllProjects().flatMap(project => {
      const context = project.path ? sessionManager.getProjectContextByProjectId(project.id) : null;
      return context ? [{ path: project.path, commandRunner: context.commandRunner }] : [];
    }));
    analyticsLaunchContext = {
      appVersion: currentVersion,
      previousVersion: lastVersion,
      isFirstLaunch,
    };

    if (lastVersion && lastVersion !== currentVersion) {
      analyticsManager.track('app_updated', {
        previous_version: lastVersion,
        new_version: currentVersion,
      });
    }

    // Reactivation detection — fire BEFORE recording this open so the
    // previous open is the one we compute the gap from. Distinct events
    // for 7d and 30d so dashboards can filter by intent (light churn vs
    // deep churn). PostHog distinct_id dedupes naturally for "how many
    // users came back" counts.
    const lastOpen = databaseService.getLastAppOpen();
    if (lastOpen?.opened_at) {
      const gapMs = Date.now() - new Date(lastOpen.opened_at).getTime();
      const gapDays = Math.floor(gapMs / (1000 * 60 * 60 * 24));
      if (gapDays >= 30) {
        analyticsManager.track('app_reactivated_after_30d', { gap_days: gapDays });
      } else if (gapDays >= 7) {
        analyticsManager.track('app_reactivated_after_7d', { gap_days: gapDays });
      }
    }

    analyticsManager.track('app_opened', {
      is_first_launch: isFirstLaunch,
    });

    databaseService.recordAppOpen(false, false, currentVersion);
  } catch (error) {
    console.error('[Main] Failed to track app lifecycle events:', error);
  }

  // Check for updates after window is created. The auto-updater is set up
  // here too: loading electron-updater blocks the main thread, which would
  // hold up the renderer's first requests if it ran as the window opens.
  setTimeout(async () => {
    setupAutoUpdater({ getMainWindow: () => mainWindow, configManager, onUpdateDownloaded: setUpdateReady });
    if (configManager.getConfig().autoCheckUpdates === false) return;
    console.log('[Main] Performing startup version check...');
    await versionChecker.checkOnStartup();
  }, 1000); // Small delay to ensure window is fully ready

  // Installs that cannot download in the background (macOS manual mode) show
  // "Update available" in the sidebar instead of "Restart to update".
  process.on('version-update-available', (versionInfo: VersionInfo) => {
    if (!app.isPackaged) return;
    void getUpdateCapabilities({ platform: process.platform, isPackaged: true, executablePath: process.execPath })
      .then(capabilities => {
        if (capabilities.mode === 'manual') setUpdateAvailable(versionInfo.latest);
      });
  });

// Initialize worktree pool — cleanup orphans and seed reserves
  setTimeout(async () => {
    // Reserves belong to the Pane that owns this data directory; a second one would delete them.
    if (!paneDaemonHost?.duties.housekeeping) return;
    try {
      const projects = databaseService.getAllProjects();
      // Cleanup leftover reserves from previous runs — await before seeding new ones
      await Promise.all(
        projects
          .filter(p => p.path)
          .map(project => {
            const ctx = sessionManager.getProjectContextByProjectId(project.id);
            if (!ctx) return Promise.resolve();
            return worktreePoolManager.cleanupOrphanedReserves(project.path!, ctx.commandRunner).catch(() => {});
          })
      );
      // Seed a reserve for the active project
      const activeProject = sessionManager.getActiveProject();
      if (activeProject?.path) {
        const ctx = sessionManager.getProjectContextByProjectId(activeProject.id);
        if (ctx) {
          worktreeManager.seedReserve(
            activeProject.path,
            activeProject.worktree_folder ?? undefined,
            ctx.pathResolver,
            ctx.commandRunner
          ).catch(() => {});
        }
      }
    } catch (error) {
      console.warn('[WorktreePool] Initialization failed:', error);
    }
  }, 5000); // Delay to not slow down app startup

  // Share integration keys with the hosts this desktop has paired with.
  if (machineConnections) {
    machineConnections.start();
    const connections = machineConnections;
    machineMirror = new MachineMirror({
      directory: join(getAppDirectory(), MACHINE_MIRROR_FOLDER),
      machines: {
        list: () => connections.list(),
        subscribe: listener => connections.subscribe(listener),
        read: (machineId, channel, args) => connections.read(machineId, channel, args),
      },
    });
    machineMirrorHandlers?.mirrorReady();
    void machineMirror.start().catch(error => console.warn('[Machine mirror] Could not start:', error));
    sharedCredentialSync = new SharedCredentialSync(configManager, machineConnections);
    sharedCredentialSync.start();
    // Session Groups, with their icons, order and instructions, are the same on every computer.
    sessionGroupSync = new SessionGroupSync(sessionGroupStore(getAppDirectory()), machineConnections);
    sessionGroupSync.start();
    // Every profile save reaches your other computers, and a computer that was away catches up (T-63 PR 6).
    profileSync()?.start(machineConnections);
    // Secret leases: renewal reminders, and pushing a lease again to a machine that lost it.
    startSecretLeases({ configManager, machines: machineConnections, notifyQueue: () => paneDaemonHost?.services.notifyService?.queue, packaged: app.isPackaged });
  }

  // Index agent CLI transcripts for the usage page. Read-only, and deferred so
  // a first pass over a large ~/.claude never delays window creation.
  setTimeout(() => {
    void usageManager.start().catch(error => {
      console.warn('[Usage] Failed to start transcript indexing:', error);
    });
  }, 8000);
  });

  // Pane hides its window rather than closing it, so this is a window lost some other way.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') quitWithoutAsking();
  });

  app.on('before-quit', async (event) => {
  // Write directly to debug log to ensure shutdown is visible even if console override fails
  const debugLogPath = path.join(process.cwd(), 'backend-debug.log');
  const logToFile = (msg: string) => {
    try {
      fs.appendFileSync(debugLogPath, `[${new Date().toISOString()}] [SHUTDOWN] ${msg}\n`);
    } catch { /* ignore */ }
  };

  logToFile('before-quit fired');

  // Pane exits by itself once the shutdown below is done. A second quit meanwhile must not end it sooner.
  event.preventDefault();
  if (shutdownInProgress) {
    logToFile('shutdown already in progress, skipping');
    return;
  }
  if (!quitController.request()) return;
  shutdownInProgress = true;
  setQuitting(true);
  flushWindowState?.();
  logToFile('shutdown started');

  // Check if there are active archive tasks (before try/finally so "Wait" can cancel quit)
  if (!systemIsEnding && archiveProgressManager && archiveProgressManager.hasActiveTasks()) {
    console.log('[Main] Archive tasks in progress, showing warning dialog...');
    // Quitting from the tray, the window is hidden and would hide the question with it.
    showMainWindow();
    const activeCount = archiveProgressManager.getActiveTaskCount();
    const choice = mainWindow
      ? dialog.showMessageBoxSync(mainWindow, {
          type: 'warning',
          title: 'Archive Tasks In Progress',
          message: `Pane is removing ${activeCount} worktree${activeCount > 1 ? 's' : ''} in the background.`,
          detail: 'Git worktree removal can take time, especially for large repositories with many files. If you quit now, the worktree directories may not be fully cleaned up and you may need to remove them manually.\n\nDo you want to quit anyway?',
          buttons: ['Wait', 'Quit Anyway'],
          defaultId: 0,
          cancelId: 0
        })
      : dialog.showMessageBoxSync({
          type: 'warning',
          title: 'Archive Tasks In Progress',
          message: `Pane is removing ${activeCount} worktree${activeCount > 1 ? 's' : ''} in the background.`,
          detail: 'Git worktree removal can take time, especially for large repositories with many files. If you quit now, the worktree directories may not be fully cleaned up and you may need to remove them manually.\n\nDo you want to quit anyway?',
          buttons: ['Wait', 'Quit Anyway'],
          defaultId: 0,
          cancelId: 0
        });

    if (choice === 0) {
      // User chose to wait - reset guard and cancel quit
      shutdownInProgress = false;
      setQuitting(false);
      quitController.cancel();
      cancelRestartToUpdate();
      return;
    }

    // User chose to quit anyway
    archiveProgressManager.clearAll();
  }

  // Closing the window on Windows and Linux takes it away at once; the shutdown below needs a few seconds.
  if (process.platform !== 'darwin' && mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();

  usageManager.stop();
  void sharedCredentialSync?.stop();
  sessionGroupSync?.stop();
  void machineMirror?.stop();
  profileSync()?.stop();
  analyticsManager?.stopHeartbeat();
  powerSaveManager?.dispose();
  powerSaveManager = null;

  // Safety net: force exit if graceful shutdown takes too long
  // Placed after the dialog so user interaction time isn't counted
  const shutdownSafetyTimeout = setTimeout(() => {
    logToFile('FORCED EXIT: shutdown timed out after 30s');
    app.exit(1);
  }, 30_000);

  try {
    // app.exit ends the page without its `beforeunload`, where it saves what it holds for a moment: the last words
    // typed in a group, a split just made, approvals archived with Undo still showing. A page that hangs isn't waited for.
    if (mainWindow && !mainWindow.isDestroyed()) {
      await withTimeoutFallback(
        mainWindow.webContents.executeJavaScript("void window.dispatchEvent(new Event('beforeunload'))").catch(() => undefined), 1_000, undefined,
      );
    }

    if (paneDaemonHost?.paneDaemonServer) {
      logToFile('Stopping local daemon server early');
      console.log('[Main] Stopping local daemon server early...');
      prepareNotifyForQuit();
      await paneDaemonHost.paneDaemonServer.stop();
      console.log('[Main] Local daemon server stopped');
    }

    // Terminals exiting because Pane is quitting are not owners releasing their
    // named locks; resumed agents still hold them after the restart.
    paneDaemonHost?.services.namedLockService?.suspendAutoRelease();

    // Chat tabs keep their saved state, so each comes back on the next launch.
    await getChatTabManager().stopAll().catch(error => console.error('[Main] Chat tabs could not all stop; continuing shutdown:', error));

    // Phase 1: Send Ctrl+C to all terminals to gracefully exit Claude instances
    // Claude needs to exit cleanly so it releases the session ID lock, allowing
    // us to resume with --resume <panelId> on next launch.
    const shutdownStartTime = Date.now();
    logToFile('Phase 1: sending Ctrl+C to all terminals');
    console.log('[Main] Graceful shutdown: sending Ctrl+C to all terminals...');
    const signaledPanels = await terminalPanelManager.interruptAllTerminals();
    logToFile(`Signaled ${signaledPanels.length} terminals: ${signaledPanels.join(', ')}`);

    // Phase 2: Save terminal states and mark CLI agent terminals as interrupted
    logToFile('Phase 2: saving terminal states');
    console.log('[Main] Saving terminal states...');
    await terminalPanelManager.saveAllTerminalStates();

    // Find all terminal panels running supported CLI agents and mark them as interrupted.
    // Each panel is decoded independently so malformed legacy state cannot abort cleanup.
    const interruptedPanels = await markAgentsInterrupted();
    for (const panelIds of interruptedPanels.values()) {
      for (const panelId of panelIds) {
        logToFile(`Marked terminal panel ${panelId} as interrupted`);
        console.log(`[Main] Marked terminal panel ${panelId} as interrupted`);
      }
    }

    logToFile(`Found ${interruptedPanels.size} session(s) with interrupted terminals`);

    console.log(`[Main] Graceful shutdown: found ${interruptedPanels.size} session(s) with interrupted terminals`);

    console.log(`[Main] Graceful shutdown: marked ${interruptedPanels.size} session${interruptedPanels.size !== 1 ? 's' : ''} as interrupted`);

    // After terminal states are saved, so slow devices never cost agents their resume: device_run
    // jobs stop, the devices Pane booted shut down (here and on linked Macs), then the device helpers
    // stop; devices the person booted keep running.
    await disposeDevices().catch(error => console.error('[Main] Device helpers could not all stop; continuing shutdown:', error));

    // Not sooner: closing an approval archived just now on another computer, and a device on a linked Mac, goes over these.
    personActivity?.quit();
    await machineConnections?.stop().catch(error => console.error('[Main] Connections to other computers could not all close; continuing shutdown:', error));

    // Kill all terminal panel PTY processes so Claude doesn't survive as an orphan
    logToFile('Destroying all terminal panel processes');
    console.log('[Main] Destroying all terminal panel processes...');
    await logsManager.cleanup().catch(error => console.error('[Main] Run scripts could not all stop; continuing shutdown:', error));
    await terminalPanelManager.terminateAllTerminals();
    console.log('[Main] Terminal panel processes destroyed');

    // Phase 3: Host/runtime cleanup
    console.log('[Main] Shutting down daemon host services...');

    if (paneDaemonHost) {
      await paneDaemonHost.shutdown();
      paneDaemonHost = null;
      console.log('[Main] Daemon host services stopped');
    }

    // After the managers killed their PTYs: stops the host and cancels a
    // pending restart, so nothing forks while the app exits.
    ptyHostSupervisor?.stop();

    acknowledgeUpdateQuiescence();

    // Track app closed event with session duration.
    // Send directly via HTTP instead of IPC — the renderer may already be
    // tearing down, so an IPC-forwarded event would likely be dropped.
    if (configManager && configManager.isAnalyticsEnabled() && appStartTime) {
      try {
        const settings = configManager.getAnalyticsSettings();
        const apiKey = settings.posthogApiKey || 'phc_wir25CCsjr2NsZGEdlWNdvwcNG1XDjhxc9RyL5KDCf1';
        const host = settings.posthogHost || 'https://runpane.com/api/c';
        const distinctId = configManager.getAnalyticsDistinctId() || `anon-${Date.now().toString(36)}`;
        const sessionDurationSeconds = Math.floor((Date.now() - appStartTime) / 1000);

        const { net } = await import('electron');
        const response = await net.fetch(`${host}/capture/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(1_500),
          body: JSON.stringify({
            api_key: apiKey,
            event: 'app_closed',
            properties: {
              distinct_id: distinctId,
              token: apiKey,
              install_id: settings.installId,
              session_duration_seconds: sessionDurationSeconds,
              app_version: app.getVersion(),
              platform: os.platform(),
              identity_source: settings.identitySource,
              github_username: settings.githubUsername,
              github_email: settings.githubEmail,
              git_email: settings.gitEmail,
              git_email_sha256: settings.gitEmailHash,
              git_user_name: settings.gitUserName,
              $lib: 'posthog-node',
            },
            timestamp: new Date().toISOString(),
          }),
        });
        await response.body?.cancel().catch(() => undefined);
      } catch (error) {
        console.error('[Analytics] Failed to track app_closed event:', error);
      }
    }

    const totalShutdownTime = Date.now() - shutdownStartTime;
    logToFile(`Graceful shutdown complete in ${Date.now() - shutdownStartTime}ms`);
    console.log(`[Main] Graceful shutdown complete in ${totalShutdownTime}ms`);

  } catch (error) {
    logToFile(`ERROR during shutdown: ${error}`);
    console.error('[Main] Error during graceful shutdown:', error);
    analyticsManager?.captureException(error, 'shutdown');
  } finally {
    clearTimeout(shutdownSafetyTimeout);

    // Remove crash sentinel — this was a clean shutdown
    try {
      const sentinelPath = path.join(getAppDirectory(), '.running');
      if (fs.existsSync(sentinelPath)) {
        fs.unlinkSync(sentinelPath);
      }
    } catch { /* best-effort */ }

    logToFile('Calling app.exit(0)');
    // Exit the app
    app.exit(0);
  }
  });
}

// Export getter function for mainWindow
export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}
