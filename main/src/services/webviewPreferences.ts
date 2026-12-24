import path from 'path';
import { fileURLToPath } from 'url';
import type { Session, WebContents, WebPreferences } from 'electron';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';

/**
 * Settings every <webview> guest gets, whatever the renderer asked for: no preload,
 * no Node, a sandbox, and an opaque page. A preload the guest's session registers
 * runs in its frames too, where many sites keep their sign-in. Electron makes guests transparent by
 * default, so a page without its own background showed Pane's panel through it.
 */
export function hardenWebviewPreferences(webPreferences: WebPreferences): void {
  delete webPreferences.preload;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = true;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.transparent = false;
}

/** Low-risk permissions any page may use. */
const SAFE_PERMISSIONS = new Set<string>([
  'fullscreen',
  'clipboard-sanitized-write',
  'pointerLock',
]);

/** Extra permissions pages in browser tabs keep: video calls, screen sharing, maps and web alerts need them. */
const WEB_PAGE_PERMISSIONS = new Set<string>([
  ...SAFE_PERMISSIONS,
  'media',
  'display-capture',
  'geolocation',
  'notifications',
]);

/** Extra permissions Pane's own window needs: dictation uses the microphone, and its alerts are web notifications. */
const SAFE_APP_RENDERER_PERMISSIONS = new Set<string>([
  ...SAFE_PERMISSIONS,
  'media',
  'notifications',
]);

export interface AppOriginPolicy {
  isDevelopment: boolean;
  devPort: number | string;
  allowedRoots: readonly string[];
}

function isAllowedWebviewPermission(permission: string): boolean {
  return WEB_PAGE_PERMISSIONS.has(permission);
}

export function isAllowedAppUrl(rawUrl: string, policy: AppOriginPolicy): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (policy.isDevelopment) {
    return (
      parsed.protocol === 'http:'
      && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
      && parsed.port === String(policy.devPort)
    );
  }

  if (parsed.protocol !== 'file:') {
    return false;
  }

  let filePath: string;
  try {
    filePath = path.resolve(fileURLToPath(parsed));
  } catch {
    return false;
  }

  return policy.allowedRoots.some((root) => {
    const resolvedRoot = path.resolve(root);
    const rel = path.relative(resolvedRoot, filePath);
    return (
      rel === ''
      || (
        rel !== '..'
        && !rel.startsWith(`..${path.sep}`)
        && !rel.startsWith('../')
        && !rel.startsWith('..\\')
        && !path.isAbsolute(rel)
      )
    );
  });
}

function isAllowedAppOrigin(requestingOrigin: string | undefined, contentsUrl: string | undefined, policy: AppOriginPolicy): boolean {
  if (contentsUrl && isAllowedAppUrl(contentsUrl, policy)) {
    return true;
  }
  if (!requestingOrigin) {
    return false;
  }
  if (policy.isDevelopment) {
    return isAllowedAppUrl(requestingOrigin, policy);
  }
  return requestingOrigin === 'file://' && Boolean(contentsUrl && isAllowedAppUrl(contentsUrl, policy));
}

export type PermissionSessionLike = Pick<
  Session,
  'setPermissionRequestHandler' | 'setPermissionCheckHandler' | 'setDevicePermissionHandler'
>;

/**
 * Installs deny-by-default permission handlers on a webview/browser partition session.
 * Preserves the `openExternal` app-link prompt flow and denies everything outside
 * `WEB_PAGE_PERMISSIONS` (clipboard-read, usb/hid/serial, MIDI, local fonts, etc.).
 */
const permissionDetailsSchema = boundary.object({
  externalURL: boundary.optional(boundary.string),
  requestingUrl: boundary.optional(boundary.string),
});

export function installWebviewSessionPermissions(
  ses: PermissionSessionLike,
  options: { onOpenExternal?: (contents: WebContents | null, externalUrl: string) => void } = {},
): void {
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission === 'openExternal') {
      callback(false);
      const externalUrl = decodeOptionalBoundary(details, permissionDetailsSchema)?.externalURL;
      if (options.onOpenExternal && externalUrl) {
        options.onOpenExternal(contents, externalUrl);
      }
      return;
    }
    callback(isAllowedWebviewPermission(permission));
  });

  ses.setPermissionCheckHandler((_contents, permission) => isAllowedWebviewPermission(permission));
  ses.setDevicePermissionHandler(() => false);
}

/**
 * Installs deny-by-default permission handlers on Pane's default session, allowing the
 * microphone and notifications only for Pane's own app origin.
 */
export function installAppSessionPermissions(
  ses: PermissionSessionLike,
  policy: AppOriginPolicy,
): void {
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (SAFE_PERMISSIONS.has(permission)) {
      callback(true);
      return;
    }
    if (SAFE_APP_RENDERER_PERMISSIONS.has(permission)) {
      const requestingOrigin = decodeOptionalBoundary(details, permissionDetailsSchema)?.requestingUrl;
      const contentsUrl = contents && !contents.isDestroyed() ? contents.getURL() : undefined;
      callback(isAllowedAppOrigin(requestingOrigin, contentsUrl, policy));
      return;
    }
    callback(false);
  });

  ses.setPermissionCheckHandler((contents, permission, requestingOrigin) => {
    if (SAFE_PERMISSIONS.has(permission)) return true;
    if (SAFE_APP_RENDERER_PERMISSIONS.has(permission)) {
      const contentsUrl = contents && !contents.isDestroyed() ? contents.getURL() : undefined;
      return isAllowedAppOrigin(requestingOrigin, contentsUrl, policy);
    }
    return false;
  });

  ses.setDevicePermissionHandler(() => false);
}

export interface NavigationGuardedWebContents {
  on(event: 'will-navigate', listener: (event: { preventDefault: () => void }, url: string) => void): void;
  on(
    event: 'will-redirect',
    listener: (event: { preventDefault: () => void }, url: string, isInPlace: boolean, isMainFrame: boolean) => void,
  ): void;
}

/** Denies top-level navigation and redirects outside Pane's own app origin. */
export function installAppNavigationGuard(contents: NavigationGuardedWebContents, policy: AppOriginPolicy): void {
  contents.on('will-navigate', (event, url) => {
    if (!isAllowedAppUrl(url, policy)) {
      event.preventDefault();
    }
  });
  contents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame && !isAllowedAppUrl(url, policy)) {
      event.preventDefault();
    }
  });
}
