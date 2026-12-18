/**
 * Pane's own code in an approval page (D-680), loaded by approvalPageRules.ts into the page's
 * <webview>. It runs in an isolated world: the page's scripts share its DOM but not its globals,
 * so they can't reach `ipcRenderer` or forge what it reports. It reports two things to the
 * <webview> in Pane's window (`ipc-message` on APPROVAL_PAGE_HOST_CHANNEL):
 * - a click on an image the page left alone opens Pane's image viewer at it;
 * - a click on a link that leaves the page opens it the way Settings > Links say.
 * A `#` link stays in the page, which is served from a real address, so it scrolls as in a browser.
 *
 * Bundled on its own (esbuild, `--external:electron`): a sandboxed preload may require only electron.
 * Keep it free of other imports besides types and the shared constants esbuild inlines.
 */
import { ipcRenderer } from 'electron';
import { APPROVAL_PAGE_HOST_CHANNEL, ORIGINAL_IMAGE_ATTRIBUTE, type ApprovalPageMessage } from '../../shared/types/approvalPage';

/** Images drawn smaller than this on screen (icons, avatars, bullets) don't open the viewer. */
const SMALLEST_IMAGE_PX = 48;
/** What the page itself handles a click in: a click there is the page's, not Pane's. */
const PAGE_CONTROLS = 'a[href], button, [role="button"], [onclick], label, summary, input, select, textarea';

function report(message: ApprovalPageMessage): void {
  ipcRenderer.sendToHost(APPROVAL_PAGE_HOST_CHANNEL, message);
}

/** The element a click landed on, or the element holding the text it landed on. */
function elementOf(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

function isBigEnough(image: HTMLImageElement): boolean {
  const box = image.getBoundingClientRect();
  return box.width >= SMALLEST_IMAGE_PX && box.height >= SMALLEST_IMAGE_PX;
}

/** A click with a modifier, or not the main button, is never Pane's. */
function plainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.altKey && !event.shiftKey && !event.metaKey && !event.ctrlKey;
}

/** A link that leaves the page: an absolute web or mail address, never another file beside it or a script. */
function leavingLink(anchor: HTMLAnchorElement): string | undefined {
  const raw = anchor.getAttribute('href')?.trim() ?? '';
  if (!raw || raw.startsWith('#')) return undefined;
  try {
    const url = new URL(raw, document.baseURI);
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function onClick(event: MouseEvent): void {
  const element = elementOf(event.target);
  if (!element) return;
  const anchor = element.closest('a[href]');
  if (anchor instanceof HTMLAnchorElement && event.button === 0) {
    const url = leavingLink(anchor);
    if (url) {
      // The page never navigates away (main refuses it too). A link the page's own script took
      // (a tab that is a link, say) stays the page's; any other goes to Pane.
      const pageTookIt = event.defaultPrevented;
      event.preventDefault();
      if (!pageTookIt) report({ kind: 'open-link', url, swap: event.metaKey || event.ctrlKey });
      return;
    }
  }
  // The page's own handler took it (its lightbox, a tab, a toggle): the page shows it.
  if (event.defaultPrevented || !plainClick(event)) return;
  if (!(element instanceof HTMLImageElement) || !isBigEnough(element)) return;
  // An image inside a link or a button is the page's: its own lightbox, or a CSS :target one.
  if (element.parentElement?.closest(PAGE_CONTROLS)) return;
  const src = element.currentSrc || element.src;
  if (!src) return;
  const index = Array.prototype.indexOf.call(document.images, element);
  const original = element.getAttribute(ORIGINAL_IMAGE_ATTRIBUTE) ?? undefined;
  report(original ? { kind: 'open-image', src, index, original } : { kind: 'open-image', src, index });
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
