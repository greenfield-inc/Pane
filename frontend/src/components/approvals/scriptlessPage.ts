import { pageLink } from '../../../../shared/approvalPage/pageClick';
import { isImageDataUrl, type ApprovalPageMessage } from '../../../../shared/types/approvalPage';

/**
 * An approval page with scripts off (the web app, which can't wall a page off; D-680). The frame is
 * same-origin, so Pane listens to its clicks from outside, as its find and Expand keys already do;
 * these listeners are Pane's code, and the page's own scripts still never run.
 * - A `#` link stays in the page. Followed by the browser, it would load `about:blank#…` in the
 *   frame and blank the page; set from here, the fragment is a same-document jump, so the page
 *   scrolls and a CSS `:target` lightbox opens.
 * - A web or mail link opens in a new browser tab; any other link says it won't open here.
 * - A plain image opens Pane's image viewer.
 */

/** Images drawn smaller than this on screen (icons) don't open the viewer. */
const SMALLEST_IMAGE_PX = 48;
const PAGE_CONTROLS = 'a[href], button, [role="button"], label, summary, input, select, textarea';
const STYLE_MARK = 'data-pane-image-cursor';

function frameDocument(frame: HTMLIFrameElement): Document | null {
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
}

/** The frame's elements are another document's: checked by tag name, never by `instanceof`. */
function closestElement(target: EventTarget | null, selector: string): Element | null {
  // SAFETY: a click's target in the frame is a node of its document (an element, or text inside one).
  const node = target as Node | null;
  // SAFETY: a node whose type is ELEMENT_NODE is an Element.
  const element = node && node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement ?? null;
  return element?.closest(selector) ?? null;
}

function bigEnough(image: Element): boolean {
  const box = image.getBoundingClientRect();
  return box.width >= SMALLEST_IMAGE_PX && box.height >= SMALLEST_IMAGE_PX;
}

/** What a click in the page asks Pane for, or undefined when it is the page's own or does nothing. */
/** The page a click happened in: only its address bar's fragment is used. */
export interface ScriptlessPageWindow { location: { hash: string } }

export function scriptlessClick(event: MouseEvent, page: ScriptlessPageWindow): ApprovalPageMessage | undefined {
  if (event.button !== 0) return undefined;
  // An image map's area and an SVG's link navigate too.
  const anchor = closestElement(event.target, 'a, area');
  const target = anchor?.getAttribute('href') ?? anchor?.getAttribute('xlink:href');
  if (target !== null && target !== undefined) {
    const href = target.trim();
    // Nothing in the page navigates the frame: a fragment is set from here, anything else isn't followed.
    event.preventDefault();
    if (href.startsWith('#')) {
      page.location.hash = href.slice(1);
      return undefined;
    }
    const link = pageLink(href);
    return link?.kind === 'open-link' ? { ...link, swap: event.metaKey || event.ctrlKey } : link;
  }
  if (event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return undefined;
  const image = closestElement(event.target, 'img');
  if (!image || image !== event.target || !bigEnough(image) || image.parentElement?.closest(PAGE_CONTROLS)) return undefined;
  // SAFETY: an element matched by `img`.
  const img = image as HTMLImageElement;
  const src = img.currentSrc || img.src;
  if (!isImageDataUrl(src)) return undefined;
  const index = Array.from(img.ownerDocument.querySelectorAll('img')).indexOf(img);
  const original = img.getAttribute('data-pane-original') ?? undefined;
  return original ? { kind: 'open-image', src, index, original } : { kind: 'open-image', src, index };
}

/** A zoom cursor on exactly the images a click opens in the viewer. */
function markImages(doc: Document): void {
  for (const image of Array.from(doc.images)) {
    if (image.hasAttribute(STYLE_MARK) || image.parentElement?.closest(PAGE_CONTROLS) || !bigEnough(image)) continue;
    image.setAttribute(STYLE_MARK, '');
    image.style.cursor = 'zoom-in';
  }
}

/** Listens to the frame's page (each one it loads) until the returned undo. */
export function watchScriptlessPage(frame: HTMLIFrameElement, report: (message: ApprovalPageMessage) => void): () => void {
  let attached: { doc: Document; onClick: (event: MouseEvent) => void } | null = null;
  const detach = () => {
    attached?.doc.removeEventListener('click', attached.onClick);
    attached = null;
  };
  const attach = () => {
    const doc = frameDocument(frame);
    const page = frame.contentWindow;
    if (!doc || !page || attached?.doc === doc) return;
    detach();
    const onClick = (event: MouseEvent) => {
      const message = scriptlessClick(event, page);
      if (message) report(message);
    };
    doc.addEventListener('click', onClick);
    attached = { doc, onClick };
    if (doc.readyState === 'complete') markImages(doc);
    else page.addEventListener('load', () => markImages(doc), { once: true });
  };
  attach();
  frame.addEventListener('load', attach);
  return () => {
    frame.removeEventListener('load', attach);
    detach();
  };
}
