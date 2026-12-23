import path from 'path';
import { pathToFileURL } from 'url';
import { describe, expect, it, vi } from 'vitest';
import type { PermissionSessionLike } from './webviewPreferences';
import {
  hardenWebviewPreferences,
  installAppNavigationGuard,
  installAppSessionPermissions,
  installWebviewSessionPermissions,
  isAllowedAppUrl,
} from './webviewPreferences';

function fakeSession() {
  type RequestHandler = Parameters<PermissionSessionLike['setPermissionRequestHandler']>[0];
  type CheckHandler = Parameters<PermissionSessionLike['setPermissionCheckHandler']>[0];
  type DeviceHandler = Parameters<PermissionSessionLike['setDevicePermissionHandler']>[0];
  let requestHandler: RequestHandler = null;
  let checkHandler: CheckHandler = null;
  let deviceHandler: DeviceHandler = null;
  const ses: PermissionSessionLike = {
    setPermissionRequestHandler: (handler) => { requestHandler = handler; },
    setPermissionCheckHandler: (handler) => { checkHandler = handler; },
    setDevicePermissionHandler: (handler) => { deviceHandler = handler; },
  };
  return {
    ses,
    request: (
      permission: string,
      details: { externalURL?: string; requestingUrl?: string } = {},
      contents: { isDestroyed: () => boolean; getURL: () => string } | null = null,
    ) => {
      let granted: boolean | undefined;
      // SAFETY: test double invokes the registered handler with minimal Electron shapes.
      requestHandler?.(contents as never, permission as never, (v: boolean) => { granted = v; }, details as never);
      return granted;
    },
    check: (
      permission: string,
      origin = 'https://evil.example',
      contents: { isDestroyed: () => boolean; getURL: () => string } | null = null,
    ) => {
      // SAFETY: test double invokes the registered check handler with minimal Electron shapes.
      return checkHandler?.(contents as never, permission as never, origin, {} as never);
    },
    device: () => {
      // SAFETY: test double invokes the registered device permission handler.
      return deviceHandler?.({} as never);
    },
  };
}

describe('hardenWebviewPreferences', () => {
  it('attaches every guest opaque and sandboxed, overriding what the renderer asked for', () => {
    const webPreferences = { preload: '/tmp/preload.js', nodeIntegration: true, contextIsolation: false, sandbox: false, transparent: true };
    hardenWebviewPreferences(webPreferences);
    expect(webPreferences).toEqual({ nodeIntegration: false, nodeIntegrationInSubFrames: true, contextIsolation: true, sandbox: true, transparent: false });
  });
});

describe('installWebviewSessionPermissions', () => {
  it('allows only safe low-risk permissions and denies all dangerous permissions by default', () => {
    const { ses, request, check, device } = fakeSession();
    const onOpenExternal = vi.fn();
    installWebviewSessionPermissions(ses, { onOpenExternal });

    for (const allowed of ['fullscreen', 'clipboard-sanitized-write', 'pointerLock']) {
      expect(request(allowed)).toBe(true);
      expect(check(allowed)).toBe(true);
    }

    for (const denied of [
      'clipboard-read',
      'media',
      'geolocation',
      'notifications',
      'hid',
      'usb',
      'serial',
      'midiSysex',
      'local-fonts',
      'display-capture',
      'unknown-permission',
    ]) {
      expect(request(denied)).toBe(false);
      expect(check(denied)).toBe(false);
    }

    expect(device()).toBe(false);

    // openExternal is denied and preserves the offerAppLink flow.
    const fakeContents = { isDestroyed: () => false, getURL: () => 'https://example.com' };
    expect(request('openExternal', { externalURL: 'zoommtg://zoom.us/join' }, fakeContents)).toBe(false);
    expect(onOpenExternal).toHaveBeenCalledWith(fakeContents, 'zoommtg://zoom.us/join');
  });
});

describe('installAppSessionPermissions', () => {
  it('allows the microphone and notifications only for Pane\'s own app origin and denies dangerous permissions everywhere', () => {
    const distRoot = path.resolve('/app/frontend/dist');
    const prodPolicy = { isDevelopment: false, devPort: 4521, allowedRoots: [distRoot] };
    const { ses, request, check, device } = fakeSession();
    installAppSessionPermissions(ses, prodPolicy);

    const appPage = { isDestroyed: () => false, getURL: () => pathToFileURL(path.join(distRoot, 'index.html')).href };
    const untrustedPage = { isDestroyed: () => false, getURL: () => 'https://evil.example/' };

    expect(request('media', { requestingUrl: appPage.getURL() }, appPage)).toBe(true);
    expect(check('media', 'file://', appPage)).toBe(true);
    expect(request('media', { requestingUrl: 'https://evil.example/' }, untrustedPage)).toBe(false);
    expect(check('media', 'https://evil.example', untrustedPage)).toBe(false);
    expect(request('notifications', { requestingUrl: appPage.getURL() }, appPage)).toBe(true);
    expect(check('notifications', 'file://', appPage)).toBe(true);
    expect(request('notifications', { requestingUrl: 'https://evil.example/' }, untrustedPage)).toBe(false);
    expect(check('notifications', 'https://evil.example', untrustedPage)).toBe(false);
    expect(request('clipboard-read', {}, appPage)).toBe(false);
    expect(request('geolocation', {}, appPage)).toBe(false);
    expect(device()).toBe(false);
  });
});

describe('isAllowedAppUrl & installAppNavigationGuard', () => {
  it('restricts dev navigation to the configured localhost dev port', () => {
    const devPolicy = { isDevelopment: true, devPort: 4521, allowedRoots: ['/app/frontend/dist'] };
    expect(isAllowedAppUrl('http://localhost:4521/', devPolicy)).toBe(true);
    expect(isAllowedAppUrl('http://localhost:4521/notify.html?view=strip', devPolicy)).toBe(true);
    expect(isAllowedAppUrl('http://localhost:9999/', devPolicy)).toBe(false);
    expect(isAllowedAppUrl('https://evil.example/', devPolicy)).toBe(false);
    expect(isAllowedAppUrl('file:///etc/passwd', devPolicy)).toBe(false);
  });

  it('restricts packaged navigation to files strictly inside allowed dist roots', () => {
    const distRoot = path.resolve('/app/frontend/dist');
    const prodPolicy = { isDevelopment: false, devPort: 4521, allowedRoots: [distRoot] };

    expect(isAllowedAppUrl(pathToFileURL(path.join(distRoot, 'index.html')).href, prodPolicy)).toBe(true);
    expect(isAllowedAppUrl(`${pathToFileURL(path.join(distRoot, 'notify.html')).href}?view=round`, prodPolicy)).toBe(true);
    expect(isAllowedAppUrl(pathToFileURL(path.resolve('/etc/passwd')).href, prodPolicy)).toBe(false);
    expect(isAllowedAppUrl(pathToFileURL(path.resolve(distRoot, '..', 'secret.txt')).href, prodPolicy)).toBe(false);
    expect(isAllowedAppUrl('https://evil.example/', prodPolicy)).toBe(false);
    expect(isAllowedAppUrl('javascript:alert(1)', prodPolicy)).toBe(false);
  });

  it('prevents top-level will-navigate and will-redirect outside Pane origin', () => {
    const devPolicy = { isDevelopment: true, devPort: 4521, allowedRoots: [] };
    let onNavigate: ((event: { preventDefault: () => void }, url: string) => void) | undefined;
    let onRedirect: ((event: { preventDefault: () => void }, url: string, isInPlace: boolean, isMainFrame: boolean) => void) | undefined;
    installAppNavigationGuard({
      on: (event: string, listener: never) => {
        if (event === 'will-navigate') onNavigate = listener;
        if (event === 'will-redirect') onRedirect = listener;
      },
    }, devPolicy);

    const blockedNav = { preventDefault: vi.fn() };
    onNavigate?.(blockedNav, 'https://evil.example/');
    expect(blockedNav.preventDefault).toHaveBeenCalledTimes(1);

    const allowedNav = { preventDefault: vi.fn() };
    onNavigate?.(allowedNav, 'http://localhost:4521/index.html');
    expect(allowedNav.preventDefault).not.toHaveBeenCalled();

    const blockedRedirect = { preventDefault: vi.fn() };
    onRedirect?.(blockedRedirect, 'https://evil.example/', false, true);
    expect(blockedRedirect.preventDefault).toHaveBeenCalledTimes(1);

    const subframeRedirect = { preventDefault: vi.fn() };
    onRedirect?.(subframeRedirect, 'https://evil.example/', false, false);
    expect(subframeRedirect.preventDefault).not.toHaveBeenCalled();
  });
});
