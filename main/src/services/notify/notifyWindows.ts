import { getViteDevPort, launchesWithoutFocus } from '../../utils/env';
import { app, BrowserWindow, screen, type BrowserWindowConstructorOptions, type Rectangle } from 'electron';
import path from 'path';
import type { NotifyShelfOpen, NotifyWindowSize } from '../../../../shared/types/notify';

type NotifyView = 'shelf' | 'round';

/**
 * The shelf's one window: as wide as the shelf can grow and as tall as the tallest card plus the
 * shelf, and no bigger, since a large transparent window costs GPU memory.
 */
const SHELF_MAX_SIZE = { width: 1240, height: 680 } satisfies NotifyWindowSize;
/** Room kept free on each side of the shelf's window, inside the screen's work area. */
const SHELF_SIDE_GAP = 24;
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

/** Where the shelf's window sits: the bottom center of the main screen's work area, above the Dock or taskbar. */
export function shelfBounds(workArea: Rectangle): Rectangle {
  const width = Math.min(SHELF_MAX_SIZE.width, Math.max(0, workArea.width - 2 * SHELF_SIDE_GAP));
  const height = Math.min(SHELF_MAX_SIZE.height, workArea.height);
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + workArea.height - height,
    width,
    height,
  };
}

/**
 * The two floating windows: the shelf, one fixed transparent window at the bottom of the main
 * screen that shows every waiting approval over any app without taking focus, and the round, a
 * centered panel that takes the keyboard (with "Show outside Pane" off). Both render
 * frontend/notify.html.
 *
 * The shelf never resizes while it shows: all motion happens inside it. Its empty parts pass
 * clicks through to the app beneath: on macOS and Windows the page turns mouse input on while the
 * pointer is over one of its parts; on X11, which forwards no mouse moves, the page sets the
 * window's shape to those parts.
 */
export class NotifyWindows {
  private shelf: BrowserWindow | null = null;
  private round: BrowserWindow | null = null;
  private roundSize: NotifyWindowSize = INITIAL_ROUND_SIZE;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;
  /** A card the shortcut or the tray asked for, until the shelf's page takes it. */
  private pendingOpen: NotifyShelfOpen | null = null;
  private stopWatchingScreens: (() => void) | null = null;

  constructor(private readonly options: {
    rendererArguments: () => string[];
    onRoundClosed: () => void;
  }) {}

  showShelf(): void {
    clearTimeout(this.hideTimer);
    this.hideTimer = undefined;
    const window = this.shelf ?? this.createShelf();
    if (window.isVisible()) return;
    // Placed while hidden: a move to a screen with another scale never shows half done.
    this.placeShelf(window);
    window.showInactive();
  }

  /** `afterMs`: the page is ending on All clear, so the window waits for it before hiding. */
  hideShelf(afterMs = 0): void {
    const window = this.shelf;
    if (!window || window.isDestroyed() || !window.isVisible()) return;
    if (afterMs > 0) {
      this.hideTimer ??= setTimeout(() => {
        this.hideTimer = undefined;
        this.hideShelf();
      }, afterMs);
      return;
    }
    clearTimeout(this.hideTimer);
    this.hideTimer = undefined;
    window.hide();
    // A shelf that took the keyboard gives it back when it hides.
    if (process.platform !== 'linux') window.setFocusable(false);
  }

  isShelfShown(): boolean {
    return Boolean(this.shelf && !this.shelf.isDestroyed() && this.shelf.isVisible());
  }

  /**
   * The shortcut, or the tray's Answer all: the shelf shows with the keyboard, and its page opens
   * the card asked for, else the next one.
   */
  openShelfCard(open: NotifyShelfOpen): void {
    this.showShelf();
    const window = this.shelf;
    if (!window) return;
    this.focusShelf();
    // The page takes it when told, or when it starts listening if it is still loading.
    this.pendingOpen = open;
    window.webContents.send('notify:shelf-open');
  }

  /** The shelf's page was told, or just started listening: the card asked for, once. */
  takePendingOpen(sender: Electron.WebContents): NotifyShelfOpen | null {
    if (!this.shelf || sender !== this.shelf.webContents) return null;
    const open = this.pendingOpen;
    this.pendingOpen = null;
    return open;
  }

  /** The person gave the shelf the keyboard: a click on a card, a text field, or the shortcut. */
  focusShelf(): void {
    const window = this.shelf;
    if (!window || window.isDestroyed()) return;
    // A macOS panel takes keys without activating Pane, so the app you were in stays in front.
    if (process.platform !== 'linux') window.setFocusable(true);
    window.focus();
  }

  /**
   * Esc, or the last card answered: the app you were in gets the keyboard back. Hiding a window
   * hands the keyboard to the window behind it on every platform; the shelf shows again at once.
   */
  releaseShelf(sender: Electron.WebContents): void {
    const window = this.shelf;
    if (!window || window.isDestroyed() || sender !== window.webContents || !window.isFocused()) return;
    if (process.platform !== 'linux') window.setFocusable(false);
    window.hide();
    window.showInactive();
  }

  /** macOS and Windows: the pointer is over one of the shelf's parts, so its window takes the mouse. */
  setShelfMouse(sender: Electron.WebContents, interactive: boolean): void {
    const window = this.shelf;
    if (!window || window.isDestroyed() || sender !== window.webContents || process.platform === 'linux') return;
    window.setIgnoreMouseEvents(!interactive, { forward: true });
  }

  /** Linux X11: the window takes the mouse only inside these rectangles (window coordinates). */
  setShelfHitAreas(sender: Electron.WebContents, rects: Rectangle[]): void {
    const window = this.shelf;
    if (!window || window.isDestroyed() || sender !== window.webContents || process.platform !== 'linux') return;
    // An empty list would make the whole window take the mouse again.
    // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Electron's BrowserWindow API.
    window.setShape(rects.length > 0 ? rects.map(roundRect) : [{ x: 0, y: 0, width: 1, height: 1 }]);
  }

  openRound(itemId?: string): void {
    const existing = this.round;
    // The round starts on the question it was opened for, so a reopen for another one reloads it.
    if (existing && itemId) this.load(existing, 'round', itemId);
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

  /** The round fits its window to its card; the shelf's window never resizes. */
  resize(sender: Electron.WebContents, size: NotifyWindowSize): void {
    if (!this.round || sender !== this.round.webContents) return;
    this.roundSize = { width: Math.ceil(size.width), height: Math.ceil(size.height) };
    this.placeRound(this.round);
  }

  isNotifyWindow(sender: Electron.WebContents): boolean {
    return this.webContents().includes(sender);
  }

  isShelf(sender: Electron.WebContents): boolean {
    return Boolean(this.shelf && !this.shelf.isDestroyed() && sender === this.shelf.webContents);
  }

  webContents(): Electron.WebContents[] {
    return [this.shelf, this.round].flatMap(window => (window && !window.isDestroyed() ? [window.webContents] : []));
  }

  destroy(): void {
    const windows = [this.shelf, this.round];
    clearTimeout(this.hideTimer);
    this.hideTimer = undefined;
    this.stopWatchingScreens?.();
    this.stopWatchingScreens = null;
    // Destroying a window emits 'closed' synchronously, and its listeners call back into this class.
    this.shelf = null;
    this.round = null;
    for (const window of windows) if (window && !window.isDestroyed()) window.destroy();
  }

  private createShelf(): BrowserWindow {
    const window = new BrowserWindow({
      ...this.baseOptions(shelfBounds(screen.getPrimaryDisplay().workArea)),
      // Linux can't switch focusability at runtime, so it shows inactive and stays focusable.
      focusable: process.platform === 'linux',
    });
    // Over every Space, full-screen ones included.
    window.setAlwaysOnTop(true, 'pop-up-menu');
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    // Clicks pass through until the pointer is over one of the shelf's parts.
    // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Electron's BrowserWindow API.
    if (process.platform === 'linux') window.setShape([{ x: 0, y: 0, width: 1, height: 1 }]);
    else window.setIgnoreMouseEvents(true, { forward: true });
    window.on('blur', () => {
      if (process.platform !== 'linux' && !window.isDestroyed()) window.setFocusable(false);
    });
    window.on('closed', () => {
      this.shelf = null;
      this.stopWatchingScreens?.();
      this.stopWatchingScreens = null;
    });
    this.watchScreens(window);
    this.load(window, 'shelf');
    this.shelf = window;
    return window;
  }

  /** The shelf stays on the main screen: it re-places itself when that screen, its size or its Dock or taskbar changes. */
  private watchScreens(window: BrowserWindow): void {
    const replace = () => {
      if (!window.isDestroyed()) this.placeShelf(window);
    };
    screen.on('display-added', replace);
    screen.on('display-removed', replace);
    screen.on('display-metrics-changed', replace);
    this.stopWatchingScreens = () => {
      screen.removeListener('display-added', replace);
      screen.removeListener('display-removed', replace);
      screen.removeListener('display-metrics-changed', replace);
    };
  }

  private placeShelf(window: BrowserWindow): void {
    const bounds = shelfBounds(screen.getPrimaryDisplay().workArea);
    if (sameRect(window.getBounds(), bounds)) return;
    window.setBounds(bounds);
    // Windows can size a window wrongly when it moves to a screen with another scale: check, and place it again.
    if (!sameRect(window.getBounds(), bounds)) window.setBounds(bounds);
  }

  private createRound(itemId?: string): BrowserWindow {
    const window = new BrowserWindow({ ...this.baseOptions(INITIAL_ROUND_SIZE), focusable: true });
    window.setAlwaysOnTop(true, 'pop-up-menu');
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    // Like Spotlight: clicking elsewhere ends the round; the questions keep waiting.
    window.on('blur', () => this.closeRound());
    window.on('hide', () => this.options.onRoundClosed());
    window.on('closed', () => { this.round = null; this.options.onRoundClosed(); });
    this.load(window, 'round', itemId);
    this.round = window;
    return window;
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

  private load(window: BrowserWindow, view: NotifyView, itemId?: string): void {
    const query = new URLSearchParams({ view });
    if (itemId) query.set('id', itemId);
    const loaded = app.isPackaged || process.env.NODE_ENV === 'production'
      ? window.loadFile(path.join(app.getAppPath(), 'frontend/dist/notify.html'), { search: query.toString() })
      : window.loadURL(`http://localhost:${getViteDevPort()}/notify.html?${query}`);
    loaded.catch(error => console.error(`[Notify] Could not load the ${view} window:`, error));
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

function sameRect(a: Rectangle, b: Rectangle): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function roundRect(rect: Rectangle): Rectangle {
  const x = Math.floor(rect.x);
  const y = Math.floor(rect.y);
  return { x, y, width: Math.ceil(rect.x + rect.width) - x, height: Math.ceil(rect.y + rect.height) - y };
}
