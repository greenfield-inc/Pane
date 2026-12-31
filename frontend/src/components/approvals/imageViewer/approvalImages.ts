import { isImageDataUrl, ORIGINAL_IMAGE_ATTRIBUTE, type PageImageSource } from '../../../../../shared/types/approvalPage';

/**
 * The images Pane's viewer walks for one approval (D-680): every image in its Explainer, then in each
 * reference in tab order (a page's images in page order, or the image file itself). Only `data:image`
 * sources: the only kind an approval page may load, so the viewer never loads an address.
 */

/** One image in the viewer. */
export interface ViewerImage {
  /** A `data:image/…` URL; empty for a picture that is read only when it is shown (`original.file`). */
  src: string;
  /** Its caption: the image's alt text or figure caption, else its place in the page. */
  caption: string;
  /** The tab it is in ("Explainer", a reference's label). */
  tab: string;
  /** The tab's key, to tell images of one tab from another's. */
  tabKey: string;
  /** Shrunk to send (`data-pane-original`): which page it is in and the file the page used. Or a file sent with a comment. */
  original?: { source: PageImageSource; ref: string } | { file: string };
}

/** Images the page marks as decoration, or draws as small as an icon, aren't shown. */
const SMALLEST_IMAGE_PX = 48;

function declaredSmall(image: Element): boolean {
  const width = Number(image.getAttribute('width'));
  const height = Number(image.getAttribute('height'));
  return (width > 0 && width < SMALLEST_IMAGE_PX) || (height > 0 && height < SMALLEST_IMAGE_PX);
}

function decorative(image: Element): boolean {
  return image.getAttribute('role') === 'presentation' || image.getAttribute('aria-hidden') === 'true';
}

function captionOf(image: Element, tab: string, place: number): string {
  const alt = image.getAttribute('alt')?.trim();
  if (alt) return alt;
  const figure = image.closest('figure');
  const caption = figure?.querySelector('figcaption')?.textContent?.replace(/\s+/gu, ' ').trim();
  if (caption) return caption;
  return `${tab}, image ${place}`;
}

/**
 * A page's images, from its HTML. Parsed with DOMParser, which runs nothing and loads nothing.
 * `source` names the page for an image's original (the Explainer or a linked file).
 */
export function pageImages(html: string, tab: string, tabKey: string, source: PageImageSource): ViewerImage[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const images: ViewerImage[] = [];
  const seen = new Set<string>();
  for (const image of Array.from(doc.querySelectorAll('img'))) {
    const src = image.getAttribute('src')?.trim() ?? '';
    if (!isImageDataUrl(src) || decorative(image) || declaredSmall(image) || seen.has(src)) continue;
    seen.add(src);
    const ref = image.getAttribute(ORIGINAL_IMAGE_ATTRIBUTE)?.trim();
    const shown: ViewerImage = { src, caption: captionOf(image, tab, images.length + 1), tab, tabKey };
    if (ref) shown.original = { source, ref };
    images.push(shown);
  }
  return images;
}

/** An image file shown as a reference. */
export function fileImage(dataUrl: string, label: string, tabKey: string): ViewerImage[] {
  return isImageDataUrl(dataUrl) ? [{ src: dataUrl, caption: label, tab: label, tabKey }] : [];
}

/** One tab's images, in the approval's tab order. `images` is undefined while the tab is still being read. */
export interface TabImages {
  tabKey: string;
  images: ViewerImage[] | undefined;
}

/** Every tab's images, in tab order, as far as they are read. */
export function allImages(tabs: readonly TabImages[]): ViewerImage[] {
  return tabs.flatMap((tab) => tab.images ?? []);
}

/**
 * Where the image clicked in a tab is in the whole list: the first in that tab with its source. An
 * image the page made with its own script isn't in the parsed page: it is added after that tab's
 * images, so it still opens.
 */
export function placeOf(list: readonly ViewerImage[], tabKey: string, src: string): number {
  return list.findIndex((image) => image.tabKey === tabKey && image.src === src);
}

/** The next place from `index`, wrapping at either end. */
export function step(index: number, total: number, by: number): number {
  if (total <= 0) return 0;
  return ((index + by) % total + total) % total;
}

/**
 * Whether an image opens at Full size: a long screenshot, which Fit would draw at less than half
 * the viewer's width.
 */
export function opensFull(natural: { width: number; height: number }, viewer: { width: number; height: number }): boolean {
  if (natural.width <= 0 || natural.height <= 0 || viewer.width <= 0 || viewer.height <= 0) return false;
  const fitted = Math.min(natural.width, viewer.width, (natural.width * viewer.height) / natural.height);
  return fitted < viewer.width / 2 && natural.width >= viewer.width / 2;
}
