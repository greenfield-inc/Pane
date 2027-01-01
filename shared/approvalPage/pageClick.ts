import { ORIGINAL_IMAGE_ATTRIBUTE, type ApprovalPageMessage } from '../types/approvalPage';

/**
 * Pane's reading of a click in an approval page shown walled off (D-680): run by the page's preload
 * (main/src/approvalPagePreload.ts) in its isolated world. Free of Electron so it can be tested.
 */

/** Images drawn smaller than this on screen (icons, avatars, bullets) don't open the viewer. */
const SMALLEST_IMAGE_PX = 48;
/** What the page itself handles a click in: a click there is the page's, not Pane's. */
export const PAGE_CONTROLS = 'a[href], button, [role="button"], [onclick], label, summary, input, select, textarea';

/** The element a click landed on, or the element holding the text it landed on. */
function elementOf(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

export function isBigEnough(image: HTMLImageElement): boolean {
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

/**
 * What a click in an approval page asks of Pane, if anything; `event` is handled as it bubbles to
 * the page's window, after the page's own handlers. A leaving link is always kept from navigating.
 * Only the person's own clicks count (D-680 check): a click the page's script makes (`a.click()`,
 * `dispatchEvent`) is untrusted and asks nothing, so a page can't open links or Mail by itself.
 */
export function approvalPageClick(event: MouseEvent): ApprovalPageMessage | undefined {
  const element = elementOf(event.target);
  if (!element) return undefined;
  const anchor = element.closest('a[href]');
  if (anchor instanceof HTMLAnchorElement && event.button === 0) {
    const url = leavingLink(anchor);
    if (url) {
      // The page never navigates away (main refuses it too). A link the page's own script took
      // (a tab that is a link, say) stays the page's, and so does any click its script made.
      const pageTookIt = event.defaultPrevented || !event.isTrusted;
      event.preventDefault();
      return pageTookIt ? undefined : { kind: 'open-link', url, swap: event.metaKey || event.ctrlKey };
    }
  }
  if (!event.isTrusted) return undefined;
  // The page's own handler took it (its lightbox, a tab, a toggle): the page shows it.
  if (event.defaultPrevented || !plainClick(event)) return undefined;
  if (!(element instanceof HTMLImageElement) || !isBigEnough(element)) return undefined;
  // An image inside a link or a button is the page's: its own lightbox, or a CSS :target one.
  if (element.parentElement?.closest(PAGE_CONTROLS)) return undefined;
  const src = element.currentSrc || element.src;
  if (!src) return undefined;
  const index = Array.from(element.ownerDocument.querySelectorAll('img')).indexOf(element);
  const original = element.getAttribute(ORIGINAL_IMAGE_ATTRIBUTE) ?? undefined;
  return original ? { kind: 'open-image', src, index, original } : { kind: 'open-image', src, index };
}
