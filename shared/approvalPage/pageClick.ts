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

/**
 * What a link asks of Pane: an address with a scheme of its own, or another local page (a relative
 * or `file:` link). Nothing for the page's own: a `#` link or a `javascript:` one.
 */
export function pageLink(raw: string): { kind: 'open-link'; url: string } | { kind: 'open-page'; href: string } | undefined {
  const href = raw.trim();
  if (!href || href.startsWith('#')) return undefined;
  try {
    const url = new URL(href, 'file:///');
    if (url.protocol === 'javascript:') return undefined;
    if (url.protocol !== 'file:') return { kind: 'open-link', url: url.href };
  } catch {
    // Not an address: the machine that holds the page says so, as for any link it refuses.
  }
  return { kind: 'open-page', href };
}

/** The address of the link an event is on, if any: HTML's, an image map's or an SVG's. */
export function linkUnder(event: MouseEvent): string | undefined {
  const link = elementOf(event.target)?.closest('a, area');
  return link?.getAttribute('href') ?? link?.getAttribute('xlink:href') ?? undefined;
}

/**
 * What a click in an approval page asks of Pane, if anything; `event` is handled as it bubbles to
 * the page's window, after the page's own handlers. A link is always kept from navigating.
 * Only the person's own clicks count (D-680 check): a click the page's script makes (`a.click()`,
 * `dispatchEvent`) is untrusted and asks nothing, so a page can't open links or Mail by itself.
 * `pressed` is the link the mouse button went down on: a click that ends on another one opens
 * neither. A click made by the keyboard (`detail` 0) is on the link that has the focus.
 */
export function approvalPageClick(event: MouseEvent, pressed?: string): ApprovalPageMessage | undefined {
  const element = elementOf(event.target);
  if (!element) return undefined;
  const href = linkUnder(event);
  if (href !== undefined && event.button === 0) {
    const link = pageLink(href);
    if (link) {
      // The page never navigates away (main refuses it too). A link the page's own script took
      // (a tab that is a link, say) stays the page's, and so does any click its script made.
      const pageTookIt = event.defaultPrevented || !event.isTrusted;
      event.preventDefault();
      if (pageTookIt || (event.detail > 0 && pressed !== href)) return undefined;
      return link.kind === 'open-link' ? { ...link, swap: event.metaKey || event.ctrlKey } : link;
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
