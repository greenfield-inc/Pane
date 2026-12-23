import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from 'electron';
import { keepTestLaunchInactive, raiseWindow, showAtLaunch } from './windowActivation';
import { canFloatOverOtherApps } from '../services/notify/notifyWindows';

function fakeWindow() {
  return {
    isMinimized: vi.fn(() => true),
    restore: vi.fn(),
    show: vi.fn(),
    showInactive: vi.fn(),
    focus: vi.fn(),
    maximize: vi.fn(),
    setFullScreen: vi.fn(),
  };
}

const platform = process.platform;
const setActivationPolicy = vi.fn();

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  Object.assign(app, { setActivationPolicy });
  vi.mocked(app.focus).mockClear();
  setActivationPolicy.mockClear();
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform });
  vi.unstubAllEnvs();
});

describe('a test launch (PANE_TEST_NO_ACTIVATE=1)', () => {
  beforeEach(() => vi.stubEnv('PANE_TEST_NO_ACTIVATE', '1'));

  it('starts as an accessory app on macOS, which never becomes the active app', () => {
    keepTestLaunchInactive();
    expect(setActivationPolicy).toHaveBeenCalledWith('accessory');
  });

  it('shows its window inactive, never maximized into or out of full screen', () => {
    const window = fakeWindow();
    showAtLaunch(window, { isMaximized: true, isFullScreen: true });
    expect(window.showInactive).toHaveBeenCalledTimes(1);
    expect(window.show).not.toHaveBeenCalled();
    expect(window.maximize).not.toHaveBeenCalled();
    expect(window.setFullScreen).not.toHaveBeenCalled();
  });

  it('raises a window without activating Pane, even when asked to steal', () => {
    const window = fakeWindow();
    raiseWindow(window, { steal: true });
    expect(window.showInactive).toHaveBeenCalledTimes(1);
    expect(window.show).not.toHaveBeenCalled();
    expect(window.focus).not.toHaveBeenCalled();
    expect(window.restore).not.toHaveBeenCalled();
    expect(app.focus).not.toHaveBeenCalled();
  });

  it('keeps approval cards inside Pane rather than floating over other apps', () => {
    expect(canFloatOverOtherApps()).toBe(false);
  });
});

describe('an ordinary launch', () => {
  it('keeps the regular activation policy', () => {
    keepTestLaunchInactive();
    expect(setActivationPolicy).not.toHaveBeenCalled();
  });

  it('shows its window as Pane last closed', () => {
    const window = fakeWindow();
    showAtLaunch(window, { isMaximized: true, isFullScreen: true });
    expect(window.maximize).toHaveBeenCalledTimes(1);
    expect(window.setFullScreen).toHaveBeenCalledWith(true);
    expect(window.showInactive).not.toHaveBeenCalled();
  });

  it('brings a window forward and activates Pane for a click in a floating window', () => {
    const window = fakeWindow();
    raiseWindow(window, { steal: true });
    expect(window.restore).toHaveBeenCalledTimes(1);
    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalledTimes(1);
    expect(app.focus).toHaveBeenCalledWith({ steal: true });
  });
});
