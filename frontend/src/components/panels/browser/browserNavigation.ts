import type { LocalTarget } from '../../../../../shared/utils/browserUrl';
import { normalizeUrl } from './browserUrl';

/** Asks one browser tab to show a URL and take focus. Other tabs ignore it. */
export const BROWSER_NAVIGATE_EVENT = 'browser-panel:navigate';

export interface BrowserNavigateRequest {
  url: string;
  sessionId: string;
  panelId: string;
}

export function requestBrowserNavigation(request: BrowserNavigateRequest): void {
  window.dispatchEvent(new CustomEvent<BrowserNavigateRequest>(BROWSER_NAVIGATE_EVENT, { detail: request }));
}

/**
 * What a tab does with a navigate request: only the named tab acts, and it reloads
 * only when it is already showing that page. A tab whose page came from a link is
 * not showing its original URL, so it loads the requested one instead.
 */
export function navigateRequestAction(
  request: BrowserNavigateRequest,
  tab: { panelId: string; sessionId: string; shownUrl: string | undefined },
): 'ignore' | 'reload' | 'navigate' {
  if (request.panelId !== tab.panelId || request.sessionId !== tab.sessionId) return 'ignore';
  return tab.shownUrl !== undefined && normalizeUrl(request.url) === tab.shownUrl ? 'reload' : 'navigate';
}

/**
 * How long a saved page's panel update may follow the answer to its save. On a desktop showing
 * another computer the answer and the update travel apart, so the update can come second.
 */
const SAVE_ECHO_GRACE_MS = 5000;

/**
 * This tab's saves of its page whose panel update may still come back, by the order they were
 * sent. `expiresAt` is set once the host has answered the save.
 */
export type PendingSaves = Map<number, { url: string; expiresAt?: number }>;

/**
 * Whether a changed saved URL is a new request for this tab. The tab saves the
 * pages it reaches; those saves come back as panel updates and must not send the
 * person back to a page they have since left. Consumes the save it matches and
 * every earlier one: the host applies saves in order, so their updates are not coming.
 */
export function isSavedUrlRequest(
  savedUrl: string | undefined,
  tab: { shownUrl: string | undefined; pendingSaves: PendingSaves; now: number },
): savedUrl is string {
  if (!savedUrl) return false;
  for (const [sent, save] of tab.pendingSaves) {
    // Its update never showed (the write was refused, or a later update replaced it before a render).
    if (save.expiresAt !== undefined && save.expiresAt < tab.now) tab.pendingSaves.delete(sent);
  }
  for (const [sent, save] of tab.pendingSaves) {
    if (save.url !== savedUrl) continue;
    for (const earlier of tab.pendingSaves.keys()) {
      if (earlier <= sent) tab.pendingSaves.delete(earlier);
    }
    return false;
  }
  return savedUrl !== tab.shownUrl;
}

/**
 * The host answered a save. A failed save changed nothing, so no update is coming and a later
 * request for that page is real. A save that worked keeps waiting for its update, for a bounded time.
 */
export function saveAnswered(pendingSaves: PendingSaves, sent: number, saved: boolean, now: number): void {
  const save = pendingSaves.get(sent);
  if (!save) return;
  if (saved) save.expiresAt = now + SAVE_ECHO_GRACE_MS;
  else pendingSaves.delete(sent);
}

/**
 * The webview's src for `url`. It is fixed once the tab starts loading `url`, so a
 * later ports or remote-mode update that remaps the address doesn't navigate.
 */
export function webviewSrcFor(url: string, target: LocalTarget, previous: { url: string; src: string } | null): { url: string; src: string } | null {
  if (target.kind !== 'load') return null;
  return previous?.url === url ? previous : { url, src: target.url };
}

/** The page a tab is asked to show, in the host's form, and the src its webview loads it from. */
export interface BrowserPage {
  url: string;
  webviewSrc: { url: string; src: string } | null;
}

/** The tab is asked for a page, or where this computer reaches the tab's page changed. */
export type BrowserPageAction =
  | { type: 'navigate'; url: string; target: LocalTarget }
  | { type: 'target'; target: LocalTarget };

export function browserPageFor(url: string, target: LocalTarget): BrowserPage {
  return { url, webviewSrc: webviewSrcFor(url, target, null) };
}

export function browserPageReducer(page: BrowserPage, action: BrowserPageAction): BrowserPage {
  const url = action.type === 'navigate' ? action.url : page.url;
  const webviewSrc = webviewSrcFor(url, action.target, page.webviewSrc);
  return url === page.url && webviewSrc === page.webviewSrc ? page : { url, webviewSrc };
}

/** What a tab's page area shows. */
export type BrowserPagePhase = 'empty' | 'waiting_for_tunnel' | 'unreachable' | 'preparing_file' | 'ready';

/**
 * `file.needed` is a file page, whose webview waits until main says which store it loads in
 * (`file.prepared`): a remote host's files must never load from this computer.
 */
export function browserPagePhase(page: BrowserPage, target: LocalTarget, file: { needed: boolean; prepared: boolean }): BrowserPagePhase {
  if (!page.url) return 'empty';
  if (target.kind === 'unreachable') return 'unreachable';
  // The src follows a target that became loadable one render later.
  if (target.kind === 'waiting' || !page.webviewSrc) return 'waiting_for_tunnel';
  return file.needed && !file.prepared ? 'preparing_file' : 'ready';
}

/**
 * The worktree-relative path of the file a tab shows, or null when the page is not a
 * file inside the worktree (a web page, or a file elsewhere on disk).
 */
export function worktreeFileOf(pageUrl: string | undefined, worktreePath: string | undefined): string | null {
  if (!pageUrl || !worktreePath) return null;
  let filePath: string;
  try {
    const parsed = new URL(pageUrl);
    if (parsed.protocol !== 'file:') return null;
    // A UNC path (\\wsl.localhost\Ubuntu\repo) becomes file://wsl.localhost/Ubuntu/repo:
    // its host is part of the path.
    const host = parsed.hostname ? `//${parsed.hostname}` : '';
    filePath = host + decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  // file:///C:/repo/a.html has the pathname /C:/repo/a.html.
  if (/^\/[A-Za-z]:\//.test(filePath)) filePath = filePath.slice(1);
  const root = worktreePath.replace(/\\/g, '/').replace(/\/+$/, '');
  // Windows paths, drive or UNC, ignore case; the URL also lowercases a UNC host.
  const caseInsensitive = /^([A-Za-z]:|\/\/[^/])/.test(root);
  const inside = caseInsensitive ? filePath.toLowerCase().startsWith(`${root.toLowerCase()}/`) : filePath.startsWith(`${root}/`);
  return inside ? filePath.slice(root.length + 1) : null;
}
