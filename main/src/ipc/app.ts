import { IpcMain } from 'electron';
import type { AppServices } from './types';
import { revealInFileManager } from '../utils/revealInFileManager';
import { pathToFileURL } from 'url';
import { openExternalUrl, openLocalPage } from '../utils/openExternalUrl';
import { copyHostPage } from '../daemon/client/hostPageCopy';
import { readHostBrowserFile } from '../daemon/client/remoteBrowserFiles';
import { showContextMenu } from '../services/nativeMenus';
import { contextMenuEntriesSchema } from '../../../shared/types/contextMenu';
import { PaneError, paneErrorText } from '../../../shared/paneError';
import { remotePaneClientController } from '../daemon/client/remotePaneClient';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import {
  overlayColorsSchema,
  WINDOW_CONTROLS_OVERLAY_COLORS_KEY,
  WINDOW_CONTROLS_OVERLAY_HEIGHT,
  type WindowControlsOverlayColors,
} from '../utils/windowControlsOverlay';
import { LAUNCH_COLORS } from '../../../shared/constants/launchIntro';
import {
  parseStoredBackgroundColors,
  windowBackgroundColorSchema,
  WINDOW_BACKGROUND_COLORS_KEY,
} from '../utils/windowBackgroundColor';

const journeyTimingSchema = boundary.object({
  journey: boundary.enumeration('create_pane', 'switch_pane', 'send_prompt'),
  durationMs: boundary.number,
});

export function registerAppHandlers(ipcMain: IpcMain, services: AppServices): void {
  const { app } = services;

  // Basic app info handlers
  ipcMain.handle('get-app-version', () => {
    return app.getVersion();
  });

  ipcMain.handle('get-platform', () => {
    return process.platform;
  });

  ipcMain.handle('is-packaged', () => {
    return app.isPackaged;
  });

  // The Window Controls Overlay buttons are drawn by the OS, so they cannot pick
  // up our CSS. The renderer resolves the active theme's tokens to hex and posts
  // them here on every theme switch; we also persist the pair so the next window
  // is created already wearing them instead of the system default.
  ipcMain.handle('window:set-title-bar-overlay', (_event, colors: PaneCommandValue) => {
    let normalized: WindowControlsOverlayColors;
    try {
      normalized = decodeBoundary(colors, overlayColorsSchema);
    } catch {
      return { success: false, error: 'Invalid overlay colors' };
    }

    try {
      // The launch animation's dark plate is never the theme's: a window closed mid-animation
      // must not open the next one wearing it.
      if (normalized.color !== LAUNCH_COLORS.background) {
        services.databaseService.setUserPreference(
          WINDOW_CONTROLS_OVERLAY_COLORS_KEY,
          JSON.stringify(normalized)
        );
      }
    } catch (error) {
      // Losing the cache only costs a themed plate on the next cold start.
      console.error('Failed to persist window controls overlay colors:', error);
    }

    const window = services.getMainWindow();
    if (!window || window.isDestroyed()) {
      return { success: false, error: 'No window' };
    }

    try {
      // Throws on platforms without an overlay (macOS, or a Linux desktop that
      // failed the gate), so the renderer can call this unconditionally.
      window.setTitleBarOverlay({ ...normalized, height: WINDOW_CONTROLS_OVERLAY_HEIGHT });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set title bar overlay',
      };
    }
  });

  ipcMain.handle('window:set-background-color', (_event, payload: PaneCommandValue) => {
    let normalized;
    try {
      normalized = decodeBoundary(payload, windowBackgroundColorSchema);
    } catch {
      return { success: false, error: 'Invalid background color' };
    }
    let stored;
    try {
      stored = parseStoredBackgroundColors(
        services.databaseService.getUserPreference(WINDOW_BACKGROUND_COLORS_KEY) ?? null,
      );
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read window background colors',
      };
    }
    try {
      services.databaseService.setUserPreference(
        WINDOW_BACKGROUND_COLORS_KEY,
        JSON.stringify({ ...stored, [normalized.theme]: normalized.color }),
      );
    } catch (error) {
      console.error('Failed to persist window background color:', error);
    }
    const window = services.getMainWindow();
    if (!window || window.isDestroyed()) return { success: false, error: 'No window' };
    try {
      window.setBackgroundColor(normalized.color);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set window background color',
      };
    }
  });

  // System utilities
  ipcMain.handle('openExternal', async (_event, hostUrl: string) => {
    const url = remotePaneClientController.toLocalUrl(hostUrl);
    if (url === null) {
      return { success: false, error: 'That port on the host is not reachable from this computer right now.' };
    }
    try {
      await openExternalUrl(url);
      return { success: true };
    } catch (error) {
      console.error('Failed to open external URL:', error);
      if (error instanceof PaneError) return { success: false, error: paneErrorText(error) };
      return { success: false, error: error instanceof Error ? error.message : 'Failed to open URL' };
    }
  });

  // A browser tab's file page. On a remote desktop the file is on the host, so this computer
  // opens a private copy of it, read through the tab like the tab's own file loads.
  ipcMain.handle('openLocalPage', async (_event, fileUrl: string, panelId?: string) => {
    try {
      let page = fileUrl;
      if (remotePaneClientController.getConnectionState().mode === 'remote') {
        if (!panelId) throw new PaneError('ERR_LOCAL_PAGE_ON_HOST', 'Pane did not open this file in your browser: it is on the host, and no tab named it. Nothing was opened.', 'Open the page from its browser tab.');
        page = pathToFileURL(await copyHostPage(fileUrl, url => readHostBrowserFile(panelId, url))).href;
      }
      await openLocalPage(page);
      return { success: true };
    } catch (error) {
      console.error('Failed to open local page:', error);
      if (error instanceof PaneError) return { success: false, error: paneErrorText(error) };
      return { success: false, error: error instanceof Error ? error.message : 'Failed to open the file' };
    }
  });

  // The terminal's right-click menu: the renderer lists the items, main shows them natively.
  ipcMain.handle('app:show-context-menu', (event, entries: PaneCommandValue) =>
    showContextMenu(event.sender, decodeBoundary(entries, contextMenuEntriesSchema)));

  ipcMain.handle('app:showItemInFolder', async (_event, filePath: string, sessionId?: string) => {
    try {
      let targetPath = filePath;

      // When the caller knows the session, convert stored paths (e.g. in-distro
      // POSIX paths for WSL projects) to ones this process's fs can reach.
      if (sessionId) {
        try {
          const ctx = services.sessionManager.getProjectContext(sessionId);
          if (ctx) {
            targetPath = ctx.pathResolver.toFileSystem(filePath);
          }
        } catch {
          // Fall back to the raw path
        }
      }

      // Validate path exists before showing
      const fs = await import('fs/promises');
      const exists = await fs.access(targetPath).then(() => true).catch(() => false);

      if (!exists) {
        return { success: false, error: 'File does not exist' };
      }

      await revealInFileManager(targetPath);
      return { success: true };
    } catch (error) {
      console.error('Failed to show item in folder:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to show item' };
    }
  });

  // Welcome tracking handler (for compatibility)
  ipcMain.handle('track-welcome-dismissed', () => {
    // This handler exists for compatibility with other parts of the codebase
    // Our Discord popup logic handles this differently
    console.log('[App] Welcome dismissed (tracked for compatibility)');
    return { success: true };
  });

  // App opens tracking
  ipcMain.handle('app:record-open', (_event, welcomeHidden: boolean, discordShown: boolean = false) => {
    try {
      services.databaseService.recordAppOpen(welcomeHidden, discordShown);
      return { success: true };
    } catch (error) {
      console.error('Failed to record app open:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to record app open' };
    }
  });

  ipcMain.handle('app:get-last-open', () => {
    try {
      const lastOpen = services.databaseService.getLastAppOpen();
      return { success: true, data: lastOpen };
    } catch (error) {
      console.error('Failed to get last app open:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to get last app open' };
    }
  });

  ipcMain.handle('app:update-discord-shown', () => {
    try {
      services.databaseService.updateLastAppOpenDiscordShown();
      return { success: true };
    } catch (error) {
      console.error('Failed to update discord shown:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to update discord shown' };
    }
  });

  // User preferences handlers
  ipcMain.handle('preferences:get', (_event, key: string) => {
    try {
      const value = services.databaseService.getUserPreference(key);
      return { success: true, data: value };
    } catch (error) {
      console.error('Failed to get preference:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to get preference' };
    }
  });

  ipcMain.handle('preferences:set', (_event, key: string, value: string) => {
    try {
      services.databaseService.setUserPreference(key, value);
      return { success: true };
    } catch (error) {
      console.error('Failed to set preference:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to set preference' };
    }
  });

  ipcMain.handle('preferences:get-all', () => {
    try {
      const preferences = services.databaseService.getUserPreferences();
      return { success: true, data: preferences };
    } catch (error) {
      console.error('Failed to get all preferences:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to get all preferences' };
    }
  });

  // The terminal's paste key: pastes the system clipboard into whatever has
  // focus in the asking window, as the Edit and right-click menus' Paste do.
  // The page gets a real paste event, which carries text, bitmaps and copied
  // files alike, whatever letter the keyboard layout types for the key.
  ipcMain.handle('clipboard:paste-focused', (event) => {
    event.sender.paste();
  });

  // Launch runs from process start, which only main knows; a renderer reload is not a launch.
  let launchRecorded = false;
  ipcMain.handle('journeys:app-ready', () => {
    if (launchRecorded) return;
    launchRecorded = true;
    services.databaseService.recordJourneyTiming('app_launch', process.uptime() * 1000);
  });

  ipcMain.handle('journeys:record', (_event, request: PaneCommandValue) => {
    const timing = decodeOptionalBoundary(request, journeyTimingSchema);
    if (timing && Number.isFinite(timing.durationMs) && timing.durationMs >= 0) {
      services.databaseService.recordJourneyTiming(timing.journey, timing.durationMs);
    }
  });

  ipcMain.handle('journeys:summary', () => ({ success: true, data: services.databaseService.getJourneyTimingSummary() }));
}
