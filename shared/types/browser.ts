/** Where links from your work open: a Pane browser tab beside where they started, or the system browser. */
export type LinksOpenIn = 'pane' | 'system';

/** Settings > Browser and Settings > Links (docs/BROWSER_AGENTS.md). */
export interface BrowserSettings {
  /** Agents in a Pane get the browser_* tools on that Pane's browser tabs (on by default). */
  agentTools: boolean;
  /** Settings > Links > Open links in (Pane's browser by default). */
  openLinksIn: LinksOpenIn;
}

export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = { agentTools: true, openLinksIn: 'pane' };

/** A secret an agent filled: `<project>/<NAME>`, the site and the agent. */
export interface BrowserLoginUse { login: string; site: string; agent: string }

/** "Claude filled bank/PIN on https://bank.example": the line every screen showing the tab gets. */
export function browserLoginLine({ agent, login, site }: BrowserLoginUse): string {
  return `${agent} filled ${login} on ${site}`;
}

/**
 * A sign-in a tab stopped, and the page (`url`) to open in the person's own browser instead. With
 * `passkey`, the site asked for a passkey, which Pane's browser can't reach; without it, the site
 * refuses to run inside apps. With `blocked`, the site's bot check refused the page itself.
 */
export interface StoppedSignIn { site: string; url: string; passkey?: boolean; blocked?: boolean }

/** "Google won't sign in here.", or "shop.example won't open here.": the line beside Open this page in your browser. */
export function refusedLine({ site, blocked }: StoppedSignIn): string {
  return `${site} won't ${blocked ? 'open' : 'sign in'} here.`;
}

/** What main tells a browser tab to show under its address bar (`BROWSER_TAB_NOTICE_CHANNEL`). */
export type BrowserTabNotice =
  /** "This page wants to open <app>. Open · Cancel": the page asked for an app link (zoommtg:). */
  | { kind: 'app'; id: string; app: string | null; scheme: string }
  /** "<site> won't sign in here. Open this page in your browser", or that the site asked for a passkey. */
  | ({ kind: 'sign-in' } & StoppedSignIn)
  /** "Downloaded <name> · Show in folder", or "<agent> downloaded <name>" for a file in the Pane's scratch folder. */
  | { kind: 'downloaded'; name: string; file: string; agent?: string }
  /** "<agent> filled <login> on <site>": a secret went into this tab's page. */
  | ({ kind: 'login' } & BrowserLoginUse);

export const BROWSER_TAB_NOTICE_CHANNEL = 'browser-panel:notice';
/** A page's preload tells main a passkey prompt failed (browserPagePreload.ts). */
export const BROWSER_PASSKEY_FAILED_CHANNEL = 'browser-page:passkey-failed';
/** A page's preload asks main whether the page is a new tab drawn as a picture (browserPagePreload.ts). */
export const BROWSER_PAGE_DRAWN_CHANNEL = 'browser-page:drawn';
/** A page's preload tells main a click opened a window by name, which may be a tab that is open already (`name`). */
export const BROWSER_PAGE_REOPENED_CHANNEL = 'browser-page:reopened';
/** A page's preload tells main the person pressed the print key and the page left it alone. */
export const BROWSER_PAGE_PRINT_CHANNEL = 'browser-page:print';
/** Main tells a tab the person pressed the print key in it: `{ panelId }`. */
export const BROWSER_PRINT_KEY_CHANNEL = 'browser-panel:print-key';
/** The person chose View live in a browser tab's page menu (`{ panelId }`). */
export const BROWSER_VIEW_LIVE_CHANNEL = 'browser-panel:view-live';
/** Main tells the window a tab's page changed its zoom: `{ panelId, zoom }`, 1 being 100%. */
export const BROWSER_PAGE_ZOOM_CHANNEL = 'browser-panel:page-zoom';
/** A zoom key pressed while a tab's toolbar or streamed page has focus: `{ panelId, step }`. */
export const BROWSER_PAGE_ZOOM_KEY_CHANNEL = 'browser-panel:page-zoom-key';
