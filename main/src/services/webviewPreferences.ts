import type { Session, WebContents, WebPreferences } from 'electron';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';

/** The page whose link opened a tab (BrowserPanelState.openedFrom). */
export const openedFromSchema = boundary.object({
  url: boundary.string,
  policy: boundary.enumeration('default', 'unsafe-url', 'no-referrer-when-downgrade', 'no-referrer', 'origin', 'strict-origin-when-cross-origin', 'same-origin', 'strict-origin'),
  to: boundary.string,
});

/**
 * A browser tab's <webview> names the page that opened it, with that page's referrer policy, as JSON:
 * the tag's own attribute carries only an address. Electron loads the guest with what is left here.
 */
export function readWebviewReferrer(params: Record<string, string>): void {
  if (!params.httpreferrer) return;
  Object.assign(params, { httpreferrer: decodeOptionalBoundary(JSON.parse(params.httpreferrer), openedFromSchema) });
}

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

/** Electron grants these without asking unless the session refuses them. */
const REFUSED_PAGE_PERMISSIONS: ReadonlySet<string> = new Set([
  'media', 'display-capture', 'geolocation', 'deprecated-sync-clipboard-read',
  'midi', 'midiSysex', 'hid', 'serial', 'usb', 'idle-detection',
]);

function allowsPagePermission(contents: WebContents | null, permission: string): boolean {
  // Tabs are webviews. Hidden agent windows share their session.
  if (permission === 'notifications' || permission === 'clipboard-read') return contents?.getType() === 'webview';
  return !REFUSED_PAGE_PERMISSIONS.has(permission);
}

type PageSession = Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>;

const limitedSessions = new WeakSet<PageSession>();

/**
 * Sets the permissions of a session browser tabs load pages in. A page asking the OS to open an app
 * link (zoommtg:, slack:) never opens it: `offerApp` asks the person in the page's tab. Without
 * `offerApp` (a hidden page, which nobody watches) a session that already has its rules keeps them.
 */
export function limitPagePermissions(pages: PageSession, offerApp?: (url: string, contents: WebContents | null) => void): void {
  if (!offerApp && limitedSessions.has(pages)) return;
  limitedSessions.add(pages);
  pages.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(permission !== 'openExternal' && allowsPagePermission(contents, permission));
    if (permission === 'openExternal' && 'externalURL' in details && details.externalURL) offerApp?.(details.externalURL, contents);
  });
  // Pages read some permissions without asking (Notification.permission): the same answer there.
  pages.setPermissionCheckHandler(allowsPagePermission);
}
