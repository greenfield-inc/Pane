import { getViteDevPort, launchesWithoutFocus } from '../../utils/env';
import { app, BrowserWindow, screen, type BrowserWindowConstructorOptions } from 'electron';
import path from 'path';
import type { NotifyWindowSize } from '../../../../shared/types/notify';
import { openExternalUrl } from '../../utils/openExternalUrl';
import { installAppNavigationGuard, type AppOriginPolicy } from '../webviewPreferences';

const INITIAL_ROUND_SIZE = { width: 720, height: 420 } satisfies NotifyWindowSize;

/**
 * Native Wayland can't place a window, keep it on top, or show it without focus, so cards only
 * show inside Pane there. Electron uses Wayland natively since v38 when the session offers it.
 * A test launch never floats over the person's apps, full-screen ones included.
 */
export function canFloatOverOtherApps(): boolean {
  if (launchesWithoutFocus()) return false;
  if (process.platform !== 'linux') return true;
  return !(process.env.XDG_SESSION_TYPE === 'wayland' && process.env.WAYLAND_DISPLAY && !process.argv.includes('--ozone-platform=x11'));
}

/**
 * The round: a centered panel over any app that takes the keyboard and works through the
 * waiting approvals. It renders frontend/notify.html.
 */
export class NotifyWindows {
  private round: BrowserWindow | null = null;
  private roundSize: NotifyWindowSize = INITIAL_ROUND_SIZE;

  constructor(private readonly options: {
    rendererArguments: () => string[];
    onRoundClosed: () => void;
  }) {}

  openRound(itemId?: string): void {
    const existing = this.round;
    // The round starts on the question it was opened for, so a reopen for another one reloads it.
    if (existing && itemId) this.load(existing, itemId);
    const window = existing ?? this.createRound(itemId);
    this.placeRound(window);
    window.show();
    window.focus();
  }

  closeRound(): void {
    if (!this.round || this.round.isDestroyed() || !this.round.isVisible()) return;
    this.round.hide();
    // A macOS panel window doesn't emit 'hide', so the queue would wait for the next change.
    this.options.onRoundClosed();
  }

  isRoundOpen(): boolean {
    return Boolean(this.round && !this.round.isDestroyed() && this.round.isVisible());
  }

  /** The round fits its window to its card. */
  resize(sender: Electron.WebContents, size: NotifyWindowSize): void {
    if (!this.round || sender !== this.round.webContents) return;
    this.roundSize = { width: Math.ceil(size.width), height: Math.ceil(size.height) };
    this.placeRound(this.round);
  }

  isNotifyWindow(sender: Electron.WebContents): boolean {
    return this.webContents().includes(sender);
  }

  webContents(): Electron.WebContents[] {
    return this.round && !this.round.isDestroyed() ? [this.round.webContents] : [];
  }

  destroy(): void {
    const window = this.round;
    // Destroying a window emits 'closed' synchronously, and its listeners call back into this class.
    this.round = null;
    if (window && !window.isDestroyed()) window.destroy();
  }

  private createRound(itemId?: string): BrowserWindow {
    const window = new BrowserWindow({ ...this.baseOptions(INITIAL_ROUND_SIZE), focusable: true });
    this.hardenWindowNavigation(window);
    window.setAlwaysOnTop(true, 'pop-up-menu');
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    // Like Spotlight: clicking elsewhere ends the round; the questions keep waiting.
    window.on('blur', () => this.closeRound());
    window.on('hide', () => this.options.onRoundClosed());
    window.on('closed', () => { this.round = null; this.options.onRoundClosed(); });
    this.load(window, itemId);
    this.round = window;
    return window;
  }

  private hardenWindowNavigation(window: BrowserWindow): void {
    const isDevelopment = !(app.isPackaged || process.env.NODE_ENV === 'production');
    const policy: AppOriginPolicy = {
      isDevelopment,
      devPort: getViteDevPort(),
      allowedRoots: [path.join(app.getAppPath(), 'frontend/dist')],
    };
    installAppNavigationGuard(window.webContents, policy);
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('http://') || url.startsWith('https://')) {
        void openExternalUrl(url).catch((error) => {
          console.error('[Notify] Failed to open external URL from window.open:', error);
        });
      }
      return { action: 'deny' };
    });
  }

  private baseOptions(size: NotifyWindowSize): BrowserWindowConstructorOptions {
    const options: BrowserWindowConstructorOptions = {
      ...size,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        preload: path.join(__dirname, '../../preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        additionalArguments: this.options.rendererArguments(),
      },
    };
    // macOS: a non-activating panel shows over other apps and can take keys without activating Pane.
    if (process.platform === 'darwin') options.type = 'panel';
    if (process.platform === 'linux') options.type = 'notification';
    return options;
  }

  private load(window: BrowserWindow, itemId?: string): void {
    const query = new URLSearchParams(itemId ? { id: itemId } : {});
    const loaded = app.isPackaged || process.env.NODE_ENV === 'production'
      ? window.loadFile(path.join(app.getAppPath(), 'frontend/dist/notify.html'), { search: query.toString() })
      : window.loadURL(`http://localhost:${getViteDevPort()}/notify.html?${query}`);
    loaded.catch(error => console.error('[Notify] Could not load the round window:', error));
  }

  private placeRound(window: BrowserWindow): void {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const { width, height } = this.roundSize;
    // A little above center, where Spotlight and Raycast sit.
    window.setBounds({
      x: area.x + Math.round((area.width - width) / 2),
      y: area.y + Math.round((area.height - height) / 3),
      width,
      height,
    });
  }
}
