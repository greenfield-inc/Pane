/**
 * An approval's page (its Explainer or a linked `.html`) as the desktop shows it: scripts on, walled
 * off (D-680). The page is served from memory at `pane-page://<random id>/` in a browser session of
 * its own, inside a <webview>: its own origin and process, no network, no storage shared with Pane.
 * Pane's own code in the page is a preload in an isolated world, which the page's scripts can't reach.
 */

/** The browser session approval pages load in: in memory, nothing else ever loads there. */
export const APPROVAL_PAGE_PARTITION = 'pane-approval-pages';

/** The scheme pages are served from. Each page gets a host of its own, so its own origin. */
export const APPROVAL_PAGE_SCHEME = 'pane-page';

/**
 * The policy every approval page is served under, as a response header the page can't remove:
 * its own inline scripts and styles run; images, fonts and media come only from `data:` (the machine
 * that holds the page puts its files inline); nothing is fetched, framed, or posted anywhere.
 */
export const APPROVAL_PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'";

/** Main process channels: register a page's HTML (answers its URL), and release it. */
export const APPROVAL_PAGE_REGISTER_CHANNEL = 'approval-page:register';
export const APPROVAL_PAGE_RELEASE_CHANNEL = 'approval-page:release';

/** The channel Pane's preload in the page reports on (`ipcRenderer.sendToHost`), read from the <webview>'s `ipc-message`. */
export const APPROVAL_PAGE_HOST_CHANNEL = 'pane-approval-page';

/**
 * What Pane's preload in the page reports. It runs in an isolated world: the page's scripts can't
 * reach `ipcRenderer`, so these are Pane's own, not the page's. Pane still checks each one.
 * - `open-image`: a click on an image the page left alone; `src` is the image as the page shows it,
 *   `index` its place among the page's images, `original` its `data-pane-original` (a shrunk copy).
 * - `open-link`: a click on a link that leaves the page (http, https, mailto).
 */
export type ApprovalPageMessage =
  | { kind: 'open-image'; src: string; index: number; original?: string }
  | { kind: 'open-link'; url: string; swap: boolean };

/** The attribute the holding machine puts on an `<img>` it shrank to send: the reference the page used. */
export const ORIGINAL_IMAGE_ATTRIBUTE = 'data-pane-original';

/** Reads the original of an image an approval's page shows shrunk (`[approvalId, page, ref]`). */
export const PAGE_IMAGE_CHANNEL = 'notify:page-image';

/** Which of the approval's pages an image is in: its Explainer, or one of its linked `.html` files. */
export type PageImageSource = { kind: 'summary' } | { kind: 'link'; path: string };

/** The answer to PAGE_IMAGE_CHANNEL. */
export type PageImageRead =
  | { kind: 'image'; dataUrl: string }
  | { kind: 'missing'; message: string };

/** Whether `url` is an image Pane may show: a `data:image/…` URL, never an address that loads anything. */
export function isImageDataUrl(url: string): boolean {
  return /^data:image\/[a-z0-9.+-]+[;,]/iu.test(url);
}
