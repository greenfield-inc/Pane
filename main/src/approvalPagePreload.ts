/**
 * Pane's own code in an approval page (D-680), loaded by approvalPageRules.ts into the page's
 * <webview>. It runs in an isolated world: the page's scripts share its DOM but not its globals,
 * so they can't reach `ipcRenderer` or forge what it reports. It reports two things to the
 * <webview> in Pane's window (`ipc-message` on APPROVAL_PAGE_HOST_CHANNEL):
 * - a click on an image the page left alone opens Pane's image viewer at it;
 * - a click on a link to another page, local or on the web, opens it in place, with Back.
 * A `#` link stays in the page, which is served from a real address, so it scrolls as in a browser.
 *
 * Bundled on its own (esbuild, `--external:electron`): a sandboxed preload may require only electron.
 * Keep its imports to electron and Electron-free shared code esbuild inlines.
 */
import { ipcRenderer } from 'electron';
import { APPROVAL_PAGE_HOST_CHANNEL } from '../../shared/types/approvalPage';
import { approvalPageClick, isBigEnough, PAGE_CONTROLS } from '../../shared/approvalPage/pageClick';

function onClick(event: MouseEvent): void {
  const message = approvalPageClick(event);
  if (message) ipcRenderer.sendToHost(APPROVAL_PAGE_HOST_CHANNEL, message);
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
window.addEventListener('load', markImages);
new MutationObserver(() => markImages()).observe(document, { childList: true, subtree: true });
