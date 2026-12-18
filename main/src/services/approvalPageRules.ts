import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { WebContents, WebPreferences } from 'electron';
import { APPROVAL_PAGE_CSP, APPROVAL_PAGE_PARTITION, APPROVAL_PAGE_SCHEME } from '../../../shared/types/approvalPage';

/**
 * Approval pages with scripts on, walled off (D-680). Each page Pane shows is held here in memory
 * and served at `pane-page://<random id>/` in a browser session of its own: a new origin per page,
 * no cache, no storage shared with Pane or the browser tabs, and nothing but the page itself and
 * `data:` URLs ever loads. The <webview> showing it gets Pane's preload (approvalPagePreload.ts) in
 * an isolated world, and may not navigate anywhere or open windows.
 * This file is the rules, with nothing of Electron's at run time; approvalPageSession.ts applies them.
 */

/**
 * The page session's proxy: a closed port on loopback, so anything that would leave through the
 * network stack (WebRTC's TURN over TCP, say) fails there. `<-loopback>` takes away Chromium's
 * built-in exception for localhost for what honours it; WebRTC's TURN over TCP to 127.0.0.1 still
 * connects directly (Electron 43, seen in the cross-machine spec), so this machine's own ports are
 * the one place a page's WebRTC reaches. The page's
 * own requests never reach the proxy: the scheme handler answers them in process, and data: URLs
 * are never fetched.
 */
export const APPROVAL_PAGE_PROXY = { proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' };

/** The parts of the pages' session wallOffPageSession sets up. */
export interface WalledSession {
  setProxy(config: typeof APPROVAL_PAGE_PROXY): Promise<void>;
  setPermissionRequestHandler(handler: (contents: WebContents, permission: string, callback: (granted: boolean) => void) => void): void;
  setPermissionCheckHandler(handler: () => boolean): void;
}

/**
 * Walls the pages' session off: no permission of any kind (camera, microphone, notifications,
 * clipboard reads) and a proxy that goes nowhere. Answers once the proxy is in place.
 */
export function wallOffPageSession(pages: WalledSession): Promise<void> {
  pages.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  pages.setPermissionCheckHandler(() => false);
  return pages.setProxy(APPROVAL_PAGE_PROXY);
}

/** Pages a window keeps registered at once: the oldest is let go past this (a page shown is already loaded). */
const MAX_PAGES = 48;
/** No policy or request filter stops a page's `<link rel="dns-prefetch">` from looking up its host; this does. */
const NO_DNS_PREFETCH = '--blink-settings=dnsPrefetchingEnabled=false';

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': APPROVAL_PAGE_CSP,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/** Registered pages by URL (`pane-page://<id>/`), oldest first. */
const pages = new Map<string, string>();

/** The page's URL, as main serves it: the origin only, so any path or fragment the page links to is the same page. */
function pageKey(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== `${APPROVAL_PAGE_SCHEME}:`) return undefined;
    return `${parsed.protocol}//${parsed.host}/`;
  } catch {
    return undefined;
  }
}

/** Holds `html` and answers the address it is served at. */
export function registerApprovalPage(html: string): string {
  const url = `${APPROVAL_PAGE_SCHEME}://${randomUUID()}/`;
  pages.set(url, html);
  while (pages.size > MAX_PAGES) {
    const oldest = pages.keys().next().value;
    if (oldest === undefined) break;
    pages.delete(oldest);
  }
  return url;
}

export function releaseApprovalPage(url: string): void {
  pages.delete(url);
}

/** What a request in the page session gets: the page itself (any path of its own origin) or nothing. */
export function approvalPageResponse(url: string): Response {
  const key = pageKey(url);
  const html = key === undefined ? undefined : pages.get(key);
  if (html === undefined || new URL(url).pathname !== '/') return new Response(null, { status: 404, headers: { 'content-security-policy': "default-src 'none'" } });
  return new Response(html, { headers: HEADERS });
}

/** Whether a request from an approval page may go out: only the page itself, and `data:` URLs (which never reach the network). */
export function approvalPageRequestAllowed(url: string): boolean {
  if (url.startsWith('data:')) return true;
  const key = pageKey(url);
  return key !== undefined && pages.has(key);
}

/** Whether a <webview> about to attach is an approval page's: its partition is the pages' and its page one of theirs. */
export function isApprovalPageWebview(params: { partition?: string; src?: string }): boolean {
  return params.partition === APPROVAL_PAGE_PARTITION;
}

/**
 * The preferences an approval page's <webview> gets, after the usual hardening: Pane's preload (the
 * renderer can't choose one), scripts on, a sandboxed process, and no DNS prefetch.
 */
export function approvalPagePreferences(webPreferences: WebPreferences, preloadDirectory: string): void {
  webPreferences.preload = path.join(preloadDirectory, 'approvalPagePreload.js');
  webPreferences.javascript = true;
  webPreferences.sandbox = true;
  webPreferences.contextIsolation = true;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.webSecurity = true;
  webPreferences.allowRunningInsecureContent = false;
  webPreferences.navigateOnDragDrop = false;
  // alert(), confirm() and print() from a page would be native dialogs over Pane's window.
  webPreferences.disableDialogs = true;
  webPreferences.additionalArguments = [...(webPreferences.additionalArguments ?? []), NO_DNS_PREFETCH];
}

/**
 * An approval page's web contents stays on its page: it opens no window and goes nowhere. Pane's
 * preload sends a link the person clicks to Pane, which opens it per Settings > Links.
 */
export interface ConfinedContents {
  setWindowOpenHandler(handler: () => { action: 'deny' }): void;
  on(event: 'will-navigate' | 'will-frame-navigate' | 'will-redirect', listener: (event: { preventDefault(): void }) => void): void;
  setWebRTCIPHandlingPolicy(policy: 'disable_non_proxied_udp'): void;
}

export function confineApprovalPage(contents: ConfinedContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // WebRTC opens its own sockets (STUN over UDP, TURN over TCP), which neither the page's policy nor
  // the request filter sees. UDP only through the proxy, and the proxy goes nowhere (APPROVAL_PAGE_PROXY).
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-frame-navigate', (event) => {
    // A fragment link on the page itself is a same-document navigation and never comes here.
    event.preventDefault();
  });
  contents.on('will-redirect', event => event.preventDefault());
}
