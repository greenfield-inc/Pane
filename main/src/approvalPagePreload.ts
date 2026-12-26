/**
 * Pane's own code in an approval page (D-680), loaded by approvalPageRules.ts into the page's
 * <webview>. It runs in an isolated world: the page's scripts share its DOM but not its globals,
 * so they can't reach `ipcRenderer` or forge what it reports. It reports three things to the
 * <webview> in Pane's window (`ipc-message` on APPROVAL_PAGE_HOST_CHANNEL):
 * - a click on an image the page left alone opens Pane's image viewer at it;
 * - a click on a link to another page, local or on the web, opens it in place, with Back;
 * - the link under the pointer (APPROVAL_PAGE_HOVER_CHANNEL), for a screen that shows its address.
 * A `#` link stays in the page, which is served from a real address, so it scrolls as in a browser.
 *
 * Bundled on its own (esbuild, `--external:electron`): a sandboxed preload may require only electron.
 * Keep its imports to electron and Electron-free shared code esbuild inlines.
 */
import { ipcRenderer } from 'electron';
import { APPROVAL_PAGE_HOST_CHANNEL, APPROVAL_PAGE_HOVER_CHANNEL, type PageLinkHover } from '../../shared/types/approvalPage';
import { approvalPageClick, isBigEnough, linkUnder, pageLink, PAGE_CONTROLS } from '../../shared/approvalPage/pageClick';

let pressed: string | undefined;

function onClick(event: MouseEvent): void {
  const message = approvalPageClick(event, pressed);
  if (message) ipcRenderer.sendToHost(APPROVAL_PAGE_HOST_CHANNEL, message);
}

let onLink = false;
function reportHover(hover: PageLinkHover): void {
  if (!hover && !onLink) return;
  onLink = hover !== null;
  ipcRenderer.sendToHost(APPROVAL_PAGE_HOVER_CHANNEL, hover);
}

function onOver(event: MouseEvent): void {
  const link = pageLink(linkUnder(event) ?? '');
  reportHover(link?.kind === 'open-link' ? { url: link.url, x: event.clientX, y: event.clientY } : null);
}

/** A zoom cursor on exactly the images a click opens in Pane's viewer. */
function markImages(): void {
  for (const image of Array.from(document.images)) {
    const opens = isBigEnough(image) && !image.parentElement?.closest(PAGE_CONTROLS);
    if (opens && !image.style.cursor) image.style.cursor = 'zoom-in';
  }
}

// Last in the bubbling order the page sets up (on window, after the document), so the page's own
// handlers run first and Pane sees whether one cancelled the click.
window.addEventListener('click', onClick);
// First in the capturing order, so nothing in the page can keep these from Pane.
window.addEventListener('mousedown', event => { if (event.isTrusted) pressed = linkUnder(event); }, true);
window.addEventListener('mouseover', onOver, true);
window.addEventListener('mouseout', event => { if (!event.relatedTarget) reportHover(null); }, true);
window.addEventListener('scroll', () => reportHover(null), { capture: true, passive: true });
window.addEventListener('load', markImages);
new MutationObserver(() => markImages()).observe(document, { childList: true, subtree: true });
