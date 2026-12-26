import type { Session, WebContents, WebPreferences } from 'electron';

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

/**
 * What no page in a browser tab gets: the person's camera, microphone, screen, place, clipboard and
 * devices, and alerts in Pane's name. A page isn't asked about, so Electron's default would grant
 * them unseen. Everything else (full screen, copying on a click, a sign-in's storage) keeps working.
 */
const REFUSED_PAGE_PERMISSIONS: ReadonlySet<string> = new Set([
  'media', 'display-capture', 'geolocation', 'notifications',
  'clipboard-read', 'deprecated-sync-clipboard-read',
  'midi', 'midiSysex', 'hid', 'serial', 'usb', 'idle-detection',
]);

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
    callback(permission !== 'openExternal' && !REFUSED_PAGE_PERMISSIONS.has(permission));
    if (permission === 'openExternal' && 'externalURL' in details && details.externalURL) offerApp?.(details.externalURL, contents);
  });
  // Pages read some permissions without asking (Notification.permission): the same answer there.
  pages.setPermissionCheckHandler((_contents, permission) => !REFUSED_PAGE_PERMISSIONS.has(permission));
}
