import { getChatTabManager } from '../services/chatTabs';
import { clipboard } from 'electron';
import type { IpcMain } from 'electron';
import { existsSync, readdirSync } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import { attachmentFileName } from '../utils/attachmentFileName';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { pathToFileURL } from 'url';
import { rejectWithPaneErrorText, type PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { getPaneEventSink, getPaneWebviewContextMap } from '../core/runtime';
import { panelManager } from '../services/panelManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { getMobilePushSender } from '../daemon/mobilePushSender';
import { databaseService } from '../services/database';
import { parseStoredPanelLayout } from '../services/sessionSnapshotSources';
import { BrowserPanelState, CreatePanelRequest, PanelEventType, SessionPanelLayout, ToolPanel, commandOf, pausedMarkOf } from '../../../shared/types/panels';
import type { AppServices } from './types';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import { PANE_CHAT_SESSION_ID } from '../../../shared/types/paneChat';
import { getAppSubdirectory } from '../utils/appDirectory';
import { sanitizeTerminalOutput } from '../utils/terminalOutputSanitizer';
import { getWSLHome, linuxToUNCPath, posixJoin, windowsPathToWSLMount } from '../utils/wslUtils';
import { boundary, decodeBoundary, decodeOptionalBoundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';
import { PaneError, paneErrorText, reasonOf } from '../../../shared/paneError';
import { readBrowserPanelFile } from '../services/browserPanelFiles';
import { prepareRemoteBrowserFiles } from '../daemon/client/remoteBrowserFiles';
import { clearPaneBrowserData } from '../services/browserData';
import { BROWSER_MOUNTS_CHANNEL, reportWindowMounts } from '../services/browser/browserHost';
import { registerWebview } from '../services/browser/browserPanelHost';
import { ChunkedUploadStore, type UploadStart } from '../services/chunkedUploadStore';
import { MACHINE_HEALTH_DEFAULTS } from '../../../shared/types/machineHealth';
import { agentConfig } from '../../../shared/agents';
import { decodeChatPanelState } from '../services/chatTabs/state';
import { movedPositions, moveTabBeside, tabMoveSchema, type TabMoved } from '../../../shared/panelOrder';

const execFileAsync = promisify(execFile);

/**
 * Check if a session's project is WSL-enabled and convert path if needed.
 */
function resolveImagePathForSession(filePath: string, sessionId: string): string {
  if (process.platform !== 'win32') return filePath;
  const session = databaseService.getSession(sessionId);
  if (!session?.project_id) return filePath;
  const project = databaseService.getProject(session.project_id);
  if (!project?.wsl_enabled) return filePath;
  return windowsPathToWSLMount(filePath);
}

function isWindowsAbsolutePath(value: string): boolean {
  return /^[a-zA-Z]:\\/.test(value);
}

function resolveTerminalInitializationCwd(
  panel: ToolPanel,
  requestedCwd?: string,
): string {
  const sessionId = panel.sessionId;
  const session = sessionId ? databaseService.getSession(sessionId) : null;
  const sessionWorktreePath = session?.worktree_path;
  const project = session?.project_id ? databaseService.getProject(session.project_id) : null;
  const fallbackCwd = process.cwd();

  if (!sessionWorktreePath) {
    return requestedCwd || fallbackCwd;
  }

  if (!requestedCwd || requestedCwd === fallbackCwd) {
    return sessionWorktreePath;
  }

  if (project?.wsl_enabled && isWindowsAbsolutePath(requestedCwd)) {
    console.warn(
      `[IPC] Ignoring Windows cwd for WSL terminal panel ${panel.id}; using session worktree ${sessionWorktreePath}`,
    );
    return sessionWorktreePath;
  }

  return requestedCwd;
}

/** Scrollback for a panel whose terminal is not live: read from panel_buffers, never from panel state. */
function readPersistedScrollback(panelId: string): string | null {
  return databaseService.getPanelBuffers(panelId)?.scrollback ?? null;
}

async function readCleanTerminalScrollback(panelId: string, lines: number): Promise<string | null> {
  const liveScrollback = await terminalPanelManager.getCleanTerminalScrollback(panelId, lines);
  if (liveScrollback !== null) return liveScrollback;

  const persistedScrollback = readPersistedScrollback(panelId);
  if (persistedScrollback === null || persistedScrollback === '') return null;

  return sanitizeTerminalOutput(persistedScrollback).split('\n').slice(-lines).join('\n');
}

/** A file's bytes: in memory (a paste), or a finished upload on disk that is moved into place. */
type LandingBytes = Buffer | { path: string };

/**
 * Save a pasted or uploaded image to the session's images folder and return
 * its path with an image number for UI ordering.
 */
async function landPastedImage(sessionId: string, bytes: LandingBytes, mimeType: string) {
  // Initialize counter from existing files on disk if not cached.
  // Note: this counts files in the host-side .pane/images/ for backwards compat —
  // it's just a counter for UI ordering, not a strict inventory of saved files.
  const hostImagesDir = getAppSubdirectory('images');
  if (!existsSync(hostImagesDir)) {
    await fs.mkdir(hostImagesDir, { recursive: true });
  }
  if (!sessionImageCounters.has(sessionId)) {
    const existing = readdirSync(hostImagesDir)
      .filter(f => f.startsWith(`${sessionId}_`));
    sessionImageCounters.set(sessionId, existing.length);
  }

  const count = (sessionImageCounters.get(sessionId) ?? 0) + 1;
  const timestamp = Date.now();
  const randomStr = Math.random().toString(36).substring(2, 9);
  const extension = MIME_EXTENSIONS[mimeType] ?? 'png';
  const filename = `${sessionId}_${count}_${timestamp}_${randomStr}.${extension}`;

  const resolvedPath = await saveFileForSession(sessionId, 'images', filename, bytes);

  // Commit counter only after successful save
  sessionImageCounters.set(sessionId, count);

  return { filePath: resolvedPath, imageNumber: count };
}

/**
 * Save a pasted or uploaded file (any type) to the session's files folder and return its path.
 * With `keepName` (a chat attachment, D-162) the file keeps its own name, inside a folder of
 * its own so two files with one name never collide; otherwise it gets a generated name.
 */
async function landPastedFile(sessionId: string, bytes: LandingBytes, originalFileName: string, keepName = false) {
  const extMatch = originalFileName.match(/\.([a-zA-Z0-9]+)$/);
  const extension = extMatch ? extMatch[1].toLowerCase() : 'bin';
  const timestamp = Date.now();
  const randomStr = Math.random().toString(36).substring(2, 9);
  const unique = `${sessionId}_${timestamp}_${randomStr}`;
  const filename = keepName ? `${unique}/${attachmentFileName(originalFileName)}` : `${unique}.${extension}`;

  const resolvedPath = await saveFileForSession(sessionId, 'files', filename, bytes);
  return { filePath: resolvedPath };
}

const pasteFileOptionsSchema = boundary.object({ keepName: boundary.optional(boundary.boolean) });

const uploadStartSchema: BoundarySchema<UploadStart> = boundary.object({
  uploadId: boundary.nonEmptyString,
  sessionId: boundary.nonEmptyString,
  fileName: boundary.nonEmptyString,
  mimeType: boundary.string,
  size: boundary.number,
  md5: boundary.string,
  keepName: boundary.optional(boundary.boolean),
});
const uploadChunkSchema = boundary.object({
  uploadId: boundary.nonEmptyString,
  offset: boundary.number,
  base64: boundary.string,
});

let chunkedUploads: ChunkedUploadStore | null = null;
/** Besides on every new upload, partial files nobody finished (a closed app, a lost phone) are swept this often. */
const UPLOAD_SWEEP_MS = 60 * 60 * 1000;
/** Uploads leave Machine health's critical level of free space untouched, as set in Settings. */
function uploadStore(configManager: AppServices['configManager']): ChunkedUploadStore {
  if (!chunkedUploads) {
    const store = new ChunkedUploadStore({
      dir: getAppSubdirectory('uploads'),
      reserveBytes: () => (configManager.getConfig().machineHealth?.diskCriticalGB ?? MACHINE_HEALTH_DEFAULTS.diskCriticalGB) * 1024 ** 3,
    });
    const sweep = () => void store.sweep().catch(error => console.warn('[Uploads] Could not delete abandoned uploads:', error));
    sweep();
    setInterval(sweep, UPLOAD_SWEEP_MS).unref();
    chunkedUploads = store;
  }
  return chunkedUploads;
}

/** Writes `bytes` to `target`; a finished upload is renamed into place, or copied across volumes. */
async function writeLanding(target: string, bytes: LandingBytes): Promise<void> {
  if (Buffer.isBuffer(bytes)) {
    await fs.writeFile(target, bytes);
    return;
  }
  try {
    await fs.rename(bytes.path, target);
  } catch (error) {
    // Another volume (a WSL share): copy, then drop the staged file.
    if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV')) throw error;
    await fs.copyFile(bytes.path, target);
    await fs.rm(bytes.path, { force: true });
  }
}

/**
 * Save file bytes for a session and return the path to pass to the CLI tool.
 *
 * For WSL-enabled sessions on Windows, writes directly to WSL's ~/.pane/<subdir>/
 * via the \\wsl.localhost UNC share and returns the native Linux path
 * (/home/<user>/.pane/<subdir>/<filename>). Claude Code CLI running inside WSL
 * can read this directly, unlike a /mnt/c/... DrvFs path which it silently
 * rejects when trying to attach pasted images.
 *
 * For native Mac/Linux, or WSL sessions where the UNC write fails, falls back
 * to writing to the host's .pane/<subdir>/ via getAppSubdirectory() and returns
 * the result of resolveImagePathForSession() — same behavior as before this
 * helper existed.
 */
async function saveFileForSession(
  sessionId: string,
  subdir: 'images' | 'files',
  filename: string,
  bytes: LandingBytes,
): Promise<string> {
  // Only attempt WSL-native save on Windows hosts with a WSL-enabled project.
  if (process.platform === 'win32') {
    const session = databaseService.getSession(sessionId);
    const projectId = session?.project_id;
    const project = projectId ? databaseService.getProject(projectId) : null;
    if (project?.wsl_enabled && project.wsl_distribution) {
      const distro = project.wsl_distribution;
      try {
        const wslHome = await getWSLHome(distro);
        if (wslHome) {
          const linuxDir = posixJoin(wslHome, '.pane', subdir);
          const linuxPath = posixJoin(linuxDir, filename);
          const uncPath = linuxToUNCPath(linuxPath, distro);
          // The file's own folder, when it keeps its name (D-162).
          const uncDir = path.win32.dirname(uncPath);
          if (!existsSync(uncDir)) {
            await fs.mkdir(uncDir, { recursive: true });
          }
          await writeLanding(uncPath, bytes);
          return linuxPath;
        }
      } catch (err) {
        // Fall through to native-host save below — no worse than the old behavior.
        console.warn(`[saveFileForSession] WSL-native save failed for ${distro}, falling back:`, err);
      }
    }
  }

  // Fallback: save to the host's .pane/<subdir>/ and let resolveImagePathForSession
  // convert to /mnt/c/... if the session happens to be WSL-enabled.
  const hostPath = path.join(getAppSubdirectory(subdir), filename);
  const hostDir = path.dirname(hostPath);
  if (!existsSync(hostDir)) {
    await fs.mkdir(hostDir, { recursive: true });
  }
  await writeLanding(hostPath, bytes);
  return resolveImagePathForSession(hostPath, sessionId);
}

// In-memory cache: sessionId -> imageCount for terminal image paste
// Initialized from disk on first paste per session to survive app restarts
export const sessionImageCounters = new Map<string, number>();

// MIME type to file extension mapping
interface MimeExtensionLookup {
  [mimeType: string]: string;
}

const MIME_EXTENSIONS: MimeExtensionLookup = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
};

// Cache WSL detection result
let isWSLCached: boolean | null = null;

async function isWSL(): Promise<boolean> {
  if (isWSLCached !== null) return isWSLCached;
  try {
    const { stdout } = await execFileAsync('uname', ['-r']);
    isWSLCached = stdout.toLowerCase().includes('microsoft');
  } catch {
    isWSLCached = false;
  }
  return isWSLCached;
}

// Find powershell.exe from WSL
async function findPowerShell(): Promise<string | null> {
  const candidates = [
    '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
    '/mnt/c/WINDOWS/System32/WindowsPowerShell/v1.0/powershell.exe',
    '/mnt/c/Windows/SysWOW64/WindowsPowerShell/v1.0/powershell.exe',
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  // Fallback: try PATH
  try {
    await execFileAsync('which', ['powershell.exe']);
    return 'powershell.exe';
  } catch {
    return null;
  }
}

/**
 * Try to read an image from the system clipboard using platform-specific methods.
 * This is the fallback for when the browser's clipboardData.items doesn't contain
 * image data (e.g. on WSL where the Windows clipboard isn't bridged).
 * Returns the saved file path, or null if no image was found.
 */
async function readClipboardImageFallback(sessionId: string): Promise<{ filePath: string; imageNumber: number } | null> {
  const imagesDir = getAppSubdirectory('images');
  if (!existsSync(imagesDir)) {
    await fs.mkdir(imagesDir, { recursive: true });
  }

  // Initialize counter from existing files on disk if not cached
  if (!sessionImageCounters.has(sessionId)) {
    const existing = readdirSync(imagesDir)
      .filter(f => f.startsWith(`${sessionId}_`));
    sessionImageCounters.set(sessionId, existing.length);
  }

  const count = (sessionImageCounters.get(sessionId) ?? 0) + 1;
  const timestamp = Date.now();
  const randomStr = Math.random().toString(36).substring(2, 9);

  // Extension is determined per-platform; default to png for WSL/macOS/Windows
  let extension = 'png';

  const buildFilePath = () => {
    const filename = `${sessionId}_${count}_${timestamp}_${randomStr}.${extension}`;
    return path.join(imagesDir, filename);
  };

  const wsl = await isWSL();

  if (wsl) {
    // WSL: Try Electron's clipboard.readImage() first (instant, works when
    // WSLg clipboard sync succeeds), then fall back to PowerShell.
    const electronImg = clipboard.readImage();
    if (!electronImg.isEmpty()) {
      await fs.writeFile(buildFilePath(), electronImg.toPNG());
    } else {
      // Electron clipboard empty — fall back to PowerShell to read Windows clipboard
      const ps = await findPowerShell();
      if (!ps) {
        console.warn('[ClipboardFallback] PowerShell not found on WSL');
        return null;
      }

      const filePath = buildFilePath();

      // Convert WSL path to Windows path for PowerShell
      let winPath: string;
      try {
        const { stdout } = await execFileAsync('wslpath', ['-w', filePath]);
        winPath = stdout.trim();
      } catch {
        console.warn('[ClipboardFallback] wslpath failed');
        return null;
      }

      // Escape for PowerShell single-quoted string: double any apostrophes
      const escapedPath = winPath.replace(/'/g, "''");
      const psCommand = `Add-Type -AssemblyName System.Windows.Forms; $img = [System.Windows.Forms.Clipboard]::GetImage(); if ($img -ne $null) { $img.Save('${escapedPath}'); Write-Output 'OK' } else { Write-Output 'NO_IMAGE' }`;

      try {
        const { stdout } = await execFileAsync(ps, ['-NoProfile', '-NonInteractive', '-Command', psCommand], { timeout: 15000 });
        if (stdout.trim() !== 'OK') {
          return null;
        }
      } catch (err) {
        console.warn('[ClipboardFallback] PowerShell clipboard read failed:', err);
        return null;
      }
    }
  } else if (process.platform === 'darwin') {
    // macOS: Use Electron's clipboard.readImage()
    const img = clipboard.readImage();
    if (img.isEmpty()) return null;
    await fs.writeFile(buildFilePath(), img.toPNG());
  } else if (process.platform === 'win32') {
    // Native Windows: Use Electron's clipboard.readImage().
    // Route through saveFileForSession so WSL-enabled sessions get the image
    // written to the WSL distro's ~/.pane/images/ — Claude CLI inside WSL can
    // read that path directly, unlike a /mnt/c/... DrvFs fallback.
    const img = clipboard.readImage();
    if (img.isEmpty()) return null;
    const bytes = img.toPNG();
    const filename = `${sessionId}_${count}_${timestamp}_${randomStr}.${extension}`;
    const resolvedPath = await saveFileForSession(sessionId, 'images', filename, bytes);
    sessionImageCounters.set(sessionId, count);
    return { filePath: resolvedPath, imageNumber: count };
  } else {
    // Linux: Try xclip — detect actual MIME type from clipboard
    try {
      const { stdout } = await execFileAsync('xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o']);
      const targets = stdout.split('\n').map(t => t.trim());
      // Prefer png, then jpeg, then any image type
      const preferredOrder = ['image/png', 'image/jpeg', 'image/bmp', 'image/webp', 'image/gif'];
      const imageTarget = preferredOrder.find(t => targets.includes(t))
        ?? targets.find(t => t.startsWith('image/'));
      if (!imageTarget) {
        return null;
      }
      // Set file extension based on actual clipboard MIME type
      extension = MIME_EXTENSIONS[imageTarget] ?? imageTarget.split('/')[1]?.replace(/[^a-z0-9]/g, '') ?? 'png';
      // Read image data as binary
      const imgData = await new Promise<Buffer>((resolve, reject) => {
        const proc = execFile('xclip', ['-selection', 'clipboard', '-t', imageTarget, '-o']);
        const chunks: Buffer[] = [];
        proc.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
        proc.on('close', (code) => {
          if (code === 0) resolve(Buffer.concat(chunks));
          else reject(new Error(`xclip exited with code ${code}`));
        });
        proc.on('error', reject);
      });
      await fs.writeFile(buildFilePath(), imgData);
    } catch {
      return null;
    }
  }

  const filePath = buildFilePath();

  // Verify file was actually created and has content
  try {
    const stat = await fs.stat(filePath);
    if (stat.size === 0) {
      await fs.unlink(filePath).catch(() => {});
      return null;
    }
  } catch {
    return null;
  }

  // Commit the counter increment only after successful save
  sessionImageCounters.set(sessionId, count);

  return { filePath: resolveImagePathForSession(filePath, sessionId), imageNumber: count };
}

const openHtmlFileRequestSchema = boundary.object({ sessionId: boundary.string, filePath: boundary.string });
const worktreePathResultSchema = boundary.object({
  success: boundary.boolean,
  path: boundary.optional(boundary.string),
  error: boundary.optional(boundary.string),
});

/**
 * Show a worktree HTML file in a browser tab: the tab already showing it, or
 * else a new one. A tab showing anything else is never retargeted. The host
 * resolves the file inside the Session's worktree (the `file:getPath` boundary)
 * and makes the file:// grant itself, so a remote desktop can preview worktree
 * pages while its own panels:create/panels:update still cannot point a tab at a file.
 */
async function openHtmlFileInBrowserPanel(commandRegistry: PaneCommandRegistry, raw: PaneCommandValue): Promise<ToolPanel> {
  const { sessionId, filePath } = decodeBoundary(raw, openHtmlFileRequestSchema);
  if (!/\.html?$/i.test(filePath)) {
    throw new PaneError(
      'ERR_HTML_PREVIEW_FILE_TYPE',
      `Pane can only open .html or .htm files in a browser tab, and "${filePath}" is neither. No tab was opened.`,
      'Choose an .html or .htm file in this worktree.',
    );
  }
  const resolved = decodeBoundary(await commandRegistry.invoke('file:getPath', [{ sessionId, filePath }]), worktreePathResultSchema);
  if (!resolved.success || !resolved.path) {
    throw new PaneError(
      'ERR_HTML_PREVIEW_OUTSIDE_WORKTREE',
      `Pane cannot open "${filePath}" because it is not a file in this Session's worktree (${resolved.error ?? 'unresolved path'}). No tab was opened.`,
      'Choose an HTML file inside the worktree.',
    );
  }
  const fullPath = resolved.path;
  const stat = await fs.stat(fullPath).catch((cause: unknown) => {
    throw new PaneError(
      'ERR_HTML_PREVIEW_MISSING',
      `Pane cannot open "${filePath}" because it could not be read: ${reasonOf(cause)}. No tab was opened.`,
      'Check that the file still exists in the worktree, then open it again.',
    );
  });
  if (!stat.isFile()) {
    throw new PaneError(
      'ERR_HTML_PREVIEW_NOT_FILE',
      `Pane cannot open "${filePath}" because it is not a regular file. No tab was opened.`,
      'Choose an HTML file inside the worktree.',
    );
  }
  const currentUrl = pathToFileURL(fullPath).href;
  const open = panelManager.getPanelsForSession(sessionId).find((panel) =>
    // SAFETY: The browser panel type discriminator establishes BrowserPanelState.
    panel.type === 'browser' && (panel.state.customState as BrowserPanelState | undefined)?.currentUrl === currentUrl);
  if (open) return open;
  // A client's own new tab moves no other client, as with panels:create.
  return panelManager.createPanel({
    sessionId,
    type: 'browser',
    title: path.basename(fullPath),
    initialState: { customState: { currentUrl } },
    announceActivation: false,
  }, { hostFileGrant: true });
}

const DAEMON_PANEL_CHANNELS = [
  'panels:read-browser-file',
  'panels:open-html-file',
  'panels:create',
  'panels:delete',
  'panels:update',
  'panels:move',
  'panels:list',
  'panels:agent-statuses',
  'panels:set-active',
  'panels:getActive',
  'panels:get-layout',
  'panels:set-layout',
  'panels:initialize',
  'panels:checkInitialized',
  'panels:emitEvent',
  'panels:resize-terminal',
  'panels:send-terminal-input',
  'panels:shouldAutoCreate',
  'terminal:input',
  'terminal:reply',
  'terminal:resize',
  'terminal:getState',
  'terminal:saveState',
  'terminal:saveSnapshot',
  'terminal:clearScrollback',
  'terminal:setVisibility',
  'terminal:ack',
  'terminal:resetFlowControl',
  'terminal:getAltScreenState',
  'terminal:getScrollbackClean',
  'terminal:paste-image',
  'terminal:save-scrollback',
  'terminal:paste-file',
  'terminal:upload-start',
  'terminal:upload-chunk',
  'terminal:upload-commit',
  'terminal:upload-cancel',
  'terminal:upload-exists',
] as const;

const clientOptions = boundary.object({ chatTabs: boundary.optional(boundary.boolean), chatAgents: boundary.optional(boundary.boolean) });

/**
 * Whether a client can show a chat tab running `agent`. Phone apps released before chat tabs
 * crash on a tab kind they do not know and send no options (D-100, D-203); newer clients pass
 * `{ chatTabs: true }`. Clients that read the host's agent
 * catalog pass `{ chatAgents: true }` and show any agent; older ones decode only the agents
 * whose config marks `chat.legacyClients`, so other agents' chat tabs are hidden from them.
 */
export function clientShowsChatTab(options: PaneCommandValue | undefined, agent: string): boolean {
  const decoded = decodeOptionalBoundary(options, clientOptions);
  return decoded?.chatTabs === true && (decoded.chatAgents === true || agentConfig(agent)?.chat?.legacyClients === true);
}

/** A Pane's tabs as `panels:list` gives them to this client: chat tabs only when it can show them. */
export function panelsForClient(sessionId: string, options: PaneCommandValue | undefined): ToolPanel[] {
  return panelManager.getPanelsForSession(sessionId).filter(panel => panel.type !== 'chat' || clientShowsChatTab(options, decodeChatPanelState(panel.state.customState)?.agent ?? ''));
}

/** The host's last-used tab layout of a Pane, or null when it has none or it is unreadable. */
export function storedPanelLayout(sessionId: string): SessionPanelLayout | null {
  return parseStoredPanelLayout(sessionId, databaseService.getSessionPanelLayout(sessionId));
}

export function registerPanelHandlers(
  ipcMain: IpcMain,
  services: AppServices,
  commandRegistry: PaneCommandRegistry,
) {
  commandRegistry.register('panels:read-browser-file', async (panelId: string, url: string) => {
    return readBrowserPanelFile(panelManager.getPanel(panelId), url);
  });
  commandRegistry.register('panels:open-html-file', async (request: PaneCommandValue) => {
    try {
      return { success: true, data: await openHtmlFileInBrowserPanel(commandRegistry, request) };
    } catch (error) {
      console.error('[IPC] Failed to open HTML file in a browser panel:', error);
      return {
        success: false,
        error: error instanceof PaneError ? paneErrorText(error) : error instanceof Error ? error.message : String(error),
      };
    }
  });
  ipcMain.handle('browser-panel:prepare-file', (_event, panelId: string) => prepareRemoteBrowserFiles(panelId));
  // Browser data lives on the machine showing the browser, so this is never forwarded to a remote host.
  ipcMain.handle('browser-data:clear', () => rejectWithPaneErrorText(clearPaneBrowserData()));
  // Panel CRUD operations
  commandRegistry.register('panels:create', async (request: CreatePanelRequest) => {
    try {
      // A chat tab's state is written only by the host, after chat-tab:create checks the setting and the Pane.
      if (request.type === 'chat') {
        throw new PaneError('CHAT_TAB_CREATE_CHANNEL', 'No tab was created: chat tabs open only through chat-tab:create, which checks the Chat tabs setting and the Pane.', 'Call chat-tab:create with the Pane\'s id and the agent.');
      }
      // A client's own new tab moves no other client.
      const panel = await panelManager.createPanel({ ...request, announceActivation: false });
      return { success: true, data: panel };
    } catch (error) {
      console.error('[IPC] Failed to create panel:', error);
      return { success: false, error: error instanceof PaneError ? paneErrorText(error) : error instanceof Error ? error.message : String(error) };
    }
  });
  
  commandRegistry.register('panels:delete', async (panelId: string) => {
    try {
      const panel = panelManager.getPanel(panelId);
      // Refuse before teardown. `deletePanel` declines permanent panels but
      // returns quietly, so destroying the terminal first would kill the
      // process, leave the panel in place, and still report success.
      if (panel?.metadata.permanent) {
        return { success: false, error: 'This panel cannot be closed.' };
      }

      // Closing a terminal tab in a Pane with paused tabs can change whether the Pane reads as paused.
      const pausedPane = panel?.type === 'terminal' && panelManager.getPanelsForSession(panel.sessionId).some(other => pausedMarkOf(other));

      // Clean up terminal process if it's a terminal panel
      if (panel?.type === 'terminal') {
        await terminalPanelManager.destroyTerminal(panelId, { saveState: false });
      }
      const remove = () => panelManager.deletePanel(panelId);
      if (panel?.type === 'chat') await getChatTabManager().close(panelId, remove);
      else await remove();
      if (panel && pausedPane) terminalPanelManager.emit('pause-changed', { panelIds: [], paneIds: [panel.sessionId], paused: false });
      return { success: true };
    } catch (error) {
      console.error('[IPC] Failed to delete panel:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  
  commandRegistry.register('panels:update', async (panelId: string, updates: Partial<ToolPanel>) => {
    try {
      // Track panel rename if title is being updated
      if (updates.title) {
        const panel = panelManager.getPanel(panelId);
        if (panel && panel.title !== updates.title && services.analyticsManager) {
          services.analyticsManager.track('panel_renamed', {
            panel_type: panel.type
          });
        }
      }

      const result = await panelManager.updatePanel(panelId, updates);
      return { success: true, data: result };
    } catch (error) {
      console.error('[IPC] Failed to update panel:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  
  // A phone or the web app moves a tab beside another in its Pane. The Pane's shared order
  // (each tab's position) changes for every screen; desktops move it in their own layouts on `panel:moved`.
  commandRegistry.register('panels:move', async (request: PaneCommandValue) => {
    try {
      const move = decodeBoundary(request, tabMoveSchema);
      const sessionId = panelManager.getPanel(move.panelId)?.sessionId;
      const tabs = sessionId ? panelManager.getPanelsForSession(sessionId) : [];
      const positions = movedPositions(tabs.map(tab => ({ id: tab.id, position: tab.metadata.position })), move);
      if (!sessionId || !positions) {
        throw new PaneError('TAB_MOVE_TABS_GONE', 'The tab was not moved: it and the tab beside it are no longer both open in one Pane.', 'Read the Pane\'s tabs again, then move the tab.');
      }
      for (const tab of tabs) {
        const position = positions.get(tab.id);
        if (position !== undefined) await panelManager.updatePanel(tab.id, { metadata: { ...tab.metadata, position } });
      }
      // The layout a desktop opens this Pane with when it has none of its own.
      const layout = storedPanelLayout(sessionId);
      const root = layout && moveTabBeside(layout.root, move);
      if (layout && root && root !== layout.root) saveLayout(sessionId, JSON.stringify({ ...layout, root }));
      const moved: TabMoved = { sessionId, ...move };
      getPaneEventSink().send('panel:moved', moved);
      return { success: true };
    } catch (error) {
      console.error('[IPC] Failed to move panel:', error);
      return { success: false, error: error instanceof PaneError ? paneErrorText(error) : error instanceof Error ? error.message : String(error) };
    }
  });

  // Renderer baseline includes hidden Pane Chat, which the public workspace
  // snapshot deliberately omits. Read the same authoritative monitor state.
  commandRegistry.register('panels:agent-statuses', () => {
    const sessionIds = new Set(services.sessionManager.getAllSessions()
      .filter(session => !session.archived)
      .map(session => session.id));
    sessionIds.add(PANE_CHAT_SESSION_ID);
    // Named Sessions run in hidden owner Panes, which `getAllSessions` leaves out.
    for (const ownerId of services.orchestrationSessionManager?.ownerPaneIds() ?? []) sessionIds.add(ownerId);
    const statuses: PanelAgentStatusEvent[] = [];
    for (const sessionId of sessionIds) {
      for (const panel of panelManager.getPanelsForSession(sessionId)) {
        if (panel.type === 'chat') {
          statuses.push({ panelId: panel.id, sessionId, state: getChatTabManager().agentState(panel.id), reason: null });
          continue;
        }
        if (panel.type !== 'terminal') continue;
        statuses.push({
          panelId: panel.id,
          sessionId,
          state: terminalPanelManager.getAgentStatus(panel.id) ?? 'unknown',
          reason: null,
        });
      }
    }
    return { success: true, data: statuses };
  });

  // Clients list chat tabs only when they say they understand them (`clientShowsChatTab`).
  commandRegistry.register('panels:list', async (sessionId: string, options?: PaneCommandValue) => {
    try {
      return { success: true, data: panelsForClient(sessionId, options) };
    } catch (error) {
      console.error('[IPC] Failed to list panels:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  
  commandRegistry.register('panels:set-active', async (sessionId: string, panelId: string) => {
    try {
      await panelManager.rememberActivePanel(sessionId, panelId);
      return { success: true };
    } catch (error) {
      console.error('[IPC] Failed to set active panel:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  
  commandRegistry.register('panels:getActive', async (sessionId: string) => {
    return databaseService.getActivePanel(sessionId);
  });

  // Layout get/set for split tab groups
  commandRegistry.register('panels:get-layout', async (sessionId: string) => {
    try {
      return { success: true, data: storedPanelLayout(sessionId) };
    } catch (error) {
      console.error('[IPC] Failed to get panel layout:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // A phone showing the Pane follows the desktop's split (`panel:layoutChanged`); it reads the layout itself.
  function saveLayout(sessionId: string, layoutJson: string | null) {
    if (databaseService.getSessionPanelLayout(sessionId) === layoutJson) return;
    databaseService.setSessionPanelLayout(sessionId, layoutJson);
    getPaneEventSink().send('panel:layoutChanged', { sessionId });
  }

  commandRegistry.register('panels:set-layout', async (sessionId: string, layout: SessionPanelLayout | null) => {
    try {
      if (layout === null) {
        saveLayout(sessionId, null);
        return { success: true };
      }

      // Server-side validation: strip panel ids that don't exist in this session
      const livePanels = databaseService.getPanelsForSession(sessionId);
      const liveIds = new Set(livePanels.map(p => p.id));

      function stripUnknownIds(node: SessionPanelLayout['root']): SessionPanelLayout['root'] | null {
        if (node.type === 'group') {
          const filtered = node.panelIds.filter(id => liveIds.has(id));
          if (filtered.length === 0) return null;
          return {
            ...node,
            panelIds: filtered,
            activePanelId: filtered.includes(node.activePanelId ?? '') ? node.activePanelId : filtered[0],
          };
        }
        // Split node: recurse into children
        const children: SessionPanelLayout['root'][] = [];
        const sizes: number[] = [];
        for (let i = 0; i < node.children.length; i++) {
          const cleaned = stripUnknownIds(node.children[i]);
          if (cleaned) {
            children.push(cleaned);
            sizes.push(node.sizes[i] ?? 1);
          }
        }
        if (children.length === 0) return null;
        if (children.length === 1) return children[0];
        return { ...node, children, sizes };
      }

      const cleanedRoot = stripUnknownIds(layout.root);
      if (!cleanedRoot) {
        saveLayout(sessionId, null);
        return { success: true };
      }

      const cleanedLayout: SessionPanelLayout = {
        ...layout,
        root: cleanedRoot,
      };
      saveLayout(sessionId, JSON.stringify(cleanedLayout));
      return { success: true };
    } catch (error) {
      console.error('[IPC] Failed to set panel layout:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // Panel initialization (lazy loading)
  commandRegistry.register('panels:initialize', async (panelId: string, options?: { cwd?: string; sessionId?: string; cols?: number; rows?: number }) => {

    const panel = panelManager.getPanel(panelId);
    if (!panel) {
      throw new Error(`Panel ${panelId} not found`);
    }

    // Mark panel as viewed
    if (!panel.state.hasBeenViewed) {
      panel.state.hasBeenViewed = true;
      await panelManager.updatePanel(panelId, { state: panel.state });
    }

    // Initialize based on panel type
    if (panel.type === 'terminal') {
      const cwd = resolveTerminalInitializationCwd(panel, options?.cwd);

      // Get WSL context from project for terminal shell spawning
      let wslContext = null;
      if (panel.sessionId) {
        const ctx = services.sessionManager.getProjectContext(panel.sessionId);
        if (ctx) {
          // Extract wslContext from CommandRunner for terminal spawning
          wslContext = ctx.commandRunner.wslContext;
        }
      }

      const initialDimensions = (options?.cols && options?.rows) ? { cols: options.cols, rows: options.rows } : undefined;
      await terminalPanelManager.initializeTerminal(panel, cwd, wslContext, undefined, initialDimensions);
    }

    return true;
  });
  
  commandRegistry.register('panels:checkInitialized', async (panelId: string) => {
    const panel = panelManager.getPanel(panelId);
    if (!panel) return false;

    if (panel.type === 'terminal') {
      if (!commandOf(panel)) return terminalPanelManager.isTerminalInitialized(panelId);
      // A finished command has nothing to start: its saved output is all a client shows.
      await terminalPanelManager.settleLostCommand(panelId);
      return terminalPanelManager.isTerminalInitialized(panelId) || Boolean(commandOf(panel)?.finishedAt);
    }

    if (panel.type === 'diff') {
      // Diff panels don't have background processes, so they're always "initialized"
      return true;
    }

    // Explorer panels don't need initialization
    if (panel.type === 'explorer' || panel.type === 'editor') {
      return true;
    }

    if (panel.type === 'browser') {
      return true;
    }

    return false;
  });
  
  // Event handlers
  commandRegistry.register('panels:emitEvent', async (panelId: string, eventType: PanelEventType, data: PaneCommandValue) => {
    return panelManager.emitPanelEvent(panelId, eventType, data);
  });

  
  // Panel-specific terminal handlers (called via panels: namespace from frontend)
  commandRegistry.register('panels:resize-terminal', async (panelId: string, cols: number, rows: number) => {
    try {
      await terminalPanelManager.resizeTerminal(panelId, cols, rows);
      return { success: true };
    } catch (error) {
      console.error('[IPC] Failed to resize terminal:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  
  commandRegistry.register('panels:send-terminal-input', async (panelId: string, data: string) => {
    try {
      await terminalPanelManager.writeViewerInput(panelId, data);
      return { success: true };
    } catch (error) {
      console.error('[IPC] Failed to send terminal input:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  
  // Note: Panel output handlers (get-output, get-conversation-messages, get-json-messages, get-prompts, continue)
  // are implemented in session.ts as they need access to sessionManager methods
  
  // Terminal-specific handlers (internal use)
  commandRegistry.register('terminal:input', async (panelId: string, data: string) => {
    // Desktop, phone and remote web all type through here, so it is always a person.
    getMobilePushSender(services.configManager).observeInput(panelId, data);
    return terminalPanelManager.writeViewerInput(panelId, data);
  });
  
  // A reply to a query the agent asked its terminal, from a viewer that may not
  // be the one allowed to answer. terminalPanelManager holds the designation.
  commandRegistry.register('terminal:reply', async (panelId: string, data: string, viewerId?: string) => {
    return terminalPanelManager.writeTerminalReply(panelId, data, viewerId);
  });

  commandRegistry.register('terminal:resize', async (
    panelId: string,
    cols: number,
    rows: number,
    options?: { force?: boolean },
  ) => {
    return terminalPanelManager.resizeTerminal(panelId, cols, rows, options);
  });
  
  commandRegistry.register('terminal:getState', async (panelId: string) => {
    return terminalPanelManager.getTerminalState(panelId);
  });

  commandRegistry.register('terminal:saveState', async (panelId: string) => {
    return terminalPanelManager.saveTerminalState(panelId);
  });

  commandRegistry.register('terminal:saveSnapshot', async (panelId: string, serializedData: string) => {
    try {
      terminalPanelManager.saveSerializedSnapshot(panelId, serializedData);
      return { success: true };
    } catch (error) {
      console.error('[terminal:saveSnapshot] Failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  commandRegistry.register('terminal:clearScrollback', async (panelId: string) => {
    try {
      await terminalPanelManager.clearTerminalScrollback(panelId);
      return { success: true };
    } catch (error) {
      console.error('[terminal:clearScrollback] Failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  // Renderer tells main when a terminal panel becomes (in)visible so PTY
  // output cadence can drop to OUTPUT_BATCH_INTERVAL_HIDDEN while hidden.
  // No-op when the panel's PTY isn't in the map (pre-init / post-destroy).
  commandRegistry.register('terminal:setVisibility', async (panelId: string, isVisible: boolean, viewerId?: string) => {
    // Scoping lives in terminalPanelManager, so registration and ack cannot
    // disagree about how a bare id is spelled.
    terminalPanelManager.setVisibility(panelId, !!isVisible, viewerId);
  });

  commandRegistry.register('terminal:ack', async (panelId: string, bytesConsumed: number, viewerId?: string) => {
    terminalPanelManager.acknowledgeBytes(panelId, bytesConsumed, viewerId);
  });

  // Reset flow control state (for recovering from stuck terminals)
  commandRegistry.register('terminal:resetFlowControl', async (panelId: string) => {
    terminalPanelManager.resetFlowControl(panelId);
  });

  // Get alternate screen state for TUI detection on panel mount
  commandRegistry.register('terminal:getAltScreenState', async (panelId: string) => {
    return terminalPanelManager.getAltScreenState(panelId);
  });

  commandRegistry.register('terminal:getScrollbackClean', async (panelId: string, lines: number) => {
    try {
      const content = await readCleanTerminalScrollback(panelId, lines);
      if (content === null) {
        return { success: false, error: `No scrollback available for panel ${panelId}` };
      }

      const panel = panelManager.getPanel(panelId);
      const panelTitle = panel?.title ?? panelId;
      return { success: true, data: { content, lineCount: content.split('\n').length, panelTitle } };
    } catch (error) {
      console.error('[IPC] Failed to get clean scrollback:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // Save a pasted image to the appropriate .pane/images/ and return the file path with image number.
  // For WSL-enabled sessions, the file is written to the WSL distro's ~/.pane/images/ so
  // Claude CLI (running inside WSL) can read it at a native Linux path instead of /mnt/c/...
  commandRegistry.register('terminal:paste-image', async (
    _panelId: string,
    sessionId: string,
    dataUrl: string,
    mimeType: string
  ) => {
    const base64Data = dataUrl.split(',')[1];
    if (!base64Data) {
      throw new Error('Invalid image data URL');
    }
    return landPastedImage(sessionId, Buffer.from(base64Data, 'base64'), mimeType);
  });

  // Fallback clipboard image check for platforms where browser clipboardData
  // doesn't contain image data (WSL, some Linux configs).
  // Reads system clipboard using platform-specific tools.
  // This remains adapter-side because the source clipboard belongs to the local client.
  ipcMain.handle('terminal:clipboard-paste-image', async (_, sessionId: string) => {
    try {
      return await readClipboardImageFallback(sessionId);
    } catch (err) {
      console.error('[ClipboardFallback] Failed:', err);
      return null;
    }
  });

  // Save terminal scrollback to ~/.pane/files/ as a .txt and return the resolved path
  commandRegistry.register('terminal:save-scrollback', async (
    panelId: string,
    sessionId: string,
    lines: number,
  ) => {
    try {
      const content = await readCleanTerminalScrollback(panelId, lines);
      if (content === null || content === '') {
        return { success: false, error: `No scrollback available for panel ${panelId}` };
      }

      const panel = panelManager.getPanel(panelId);
      const panelTitle = panel?.title ?? panelId;

      const timestamp = Date.now();
      const randomStr = Math.random().toString(36).substring(2, 9);
      const filename = `${sessionId}_scrollback_${timestamp}_${randomStr}.txt`;

      // Save to .pane/files/ — routes to WSL-native path for WSL sessions so
      // Claude CLI inside WSL can read the file at a native Linux path.
      const resolvedPath = await saveFileForSession(sessionId, 'files', filename, Buffer.from(content, 'utf-8'));
      return { success: true, data: { filePath: resolvedPath, lineCount: content.split('\n').length, panelTitle } };
    } catch (error) {
      console.error('[IPC] Failed to save scrollback:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // Save a dropped file (any type) to .pane/files/ and return the resolved path
  // `{ keepName: true }` (a chat attachment, D-162) keeps the file's own name.
  commandRegistry.register('terminal:paste-file', async (
    sessionId: string,
    dataUrl: string,
    originalFileName: string,
    options?: PaneCommandValue,
  ) => {
    const base64Data = dataUrl.split(',')[1];
    if (!base64Data) {
      throw new Error('Invalid data URL');
    }
    const keepName = decodeOptionalBoundary(options, pasteFileOptionsSchema)?.keepName === true;
    return landPastedFile(sessionId, Buffer.from(base64Data, 'base64'), originalFileName, keepName);
  });

  // Every file sent to this computer (phone, desktop, PWA; terminal or chat)
  // arrives in chunks and lands exactly like a paste: images through
  // landPastedImage, anything else (or a chat attachment that keeps its name)
  // through landPastedFile. See ChunkedUploadStore for resume, retry and the
  // free-space rule.
  // Created at start-up, so abandoned partial files are swept even if no upload ever starts.
  uploadStore(services.configManager);
  commandRegistry.register('terminal:upload-start', (input: PaneCommandValue) =>
    uploadStore(services.configManager).start(decodeBoundary(input, uploadStartSchema)));
  commandRegistry.register('terminal:upload-chunk', (uploadId: PaneCommandValue, offset: PaneCommandValue, base64: PaneCommandValue) => {
    const chunk = decodeBoundary({ uploadId, offset, base64 }, uploadChunkSchema);
    return uploadStore(services.configManager).append(chunk.uploadId, chunk.offset, chunk.base64);
  });
  commandRegistry.register('terminal:upload-commit', (uploadId: PaneCommandValue) =>
    uploadStore(services.configManager).commit(decodeBoundary(uploadId, boundary.nonEmptyString), async (record, filePath) => {
      // Image types an agent can attach land as images; anything else (HEIC, video) keeps its own extension.
      const landed = record.mimeType in MIME_EXTENSIONS && !record.keepName
        ? await landPastedImage(record.sessionId, { path: filePath }, record.mimeType)
        : await landPastedFile(record.sessionId, { path: filePath }, record.fileName, record.keepName === true);
      return landed.filePath;
    }));
  commandRegistry.register('terminal:upload-cancel', (uploadId: PaneCommandValue) =>
    uploadStore(services.configManager).cancel(decodeBoundary(uploadId, boundary.nonEmptyString)));

  // Whether a file sent here is still here, for a chat's restored draft. Null for a path outside
  // the folder uploads land in (a WSL Pane's, say): nothing is told about any other file.
  commandRegistry.register('terminal:upload-exists', (filePath: PaneCommandValue) => {
    const landed = path.resolve(decodeBoundary(filePath, boundary.nonEmptyString));
    return landed.startsWith(getAppSubdirectory('files') + path.sep) ? existsSync(landed) : null;
  });

  // Check if a panel type should be auto-created (not previously closed by user)
  commandRegistry.register('panels:shouldAutoCreate', async (sessionId: string, panelType: string) => {
    return panelManager.shouldAutoCreatePanel(sessionId, panelType);
  });

  // Register a webview's panel/session context so the did-attach-webview popup handler
  // (in index.ts) can route popups to the correct browser panel.
  ipcMain.handle('browser-panel:register-webview', async (_, wcId: number, panelId: string, sessionId: string) => {
    registerWebview(wcId, panelId, sessionId);
    return { success: true };
  });

  // Whether the window mounts this computer's held browser tabs; main loads their pages itself when it doesn't.
  ipcMain.handle(BROWSER_MOUNTS_CHANNEL, async (event, mounts: boolean) => {
    reportWindowMounts(event.sender, mounts === true);
    return { success: true };
  });

  // Whether a webview's page menu offers View live (BrowserPanel on a desktop showing another computer).
  ipcMain.handle('browser-panel:offer-live', async (_, wcId: number, on: boolean) => {
    const context = getPaneWebviewContextMap().get(wcId);
    if (context) context.viewLive = on;
    return { success: true };
  });

  commandRegistry.bindChannels(ipcMain, DAEMON_PANEL_CHANNELS);
}
