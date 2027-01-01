import { app, type BrowserWindow } from 'electron';
import { launchesWithoutFocus } from './env';

/**
 * How Pane's windows come forward. A test launch (PANE_TEST_NO_ACTIVATE=1) never activates Pane:
 * on macOS window.show() and app.focus() activate the app, which pulls the person out of the app
 * in front, and out of its Space when that app is full screen. showInactive() doesn't.
 */

type PaneWindow = Pick<BrowserWindow, 'isMinimized' | 'restore' | 'show' | 'showInactive' | 'focus' | 'maximize' | 'setFullScreen'>;

/** Before the app is ready: a test launch on macOS has no Dock icon and never becomes the active app. */
export function keepTestLaunchInactive(): void {
  if (process.platform === 'darwin' && launchesWithoutFocus()) app.setActivationPolicy('accessory');
}

/** The main window's first show, maximized or full screen as Pane last closed. */
export function showAtLaunch(window: PaneWindow, saved: { isMaximized?: boolean; isFullScreen?: boolean } | null): void {
  if (launchesWithoutFocus()) {
    // Behind the app in front, and never full screen, which would switch Spaces.
    window.showInactive();
    return;
  }
  // maximize() also shows the window.
  if (saved?.isMaximized) window.maximize();
  else window.show();
  if (saved?.isFullScreen) window.setFullScreen(true);
}

/** Brings a Pane window forward. `steal` also activates Pane on macOS, for a click in a floating window. */
export function raiseWindow(window: PaneWindow, options: { steal?: boolean } = {}): void {
  if (launchesWithoutFocus()) {
    window.showInactive();
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (options.steal && process.platform === 'darwin') app.focus({ steal: true });
}
