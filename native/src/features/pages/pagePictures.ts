import { isImageDataUrl, ORIGINAL_IMAGE_ATTRIBUTE } from '@shared/types/approvalPage';
import { attributeText, htmlParts, MAX_HTML_TAGS, type HtmlAttribute } from '@shared/utils/html';

/** A picture in an approval's page, as the full-screen viewer shows it. */
export interface PagePicture {
  /** A `data:image/…` URL; empty for one there is no small copy of. */
  src: string;
  label: string;
  /** The file the page used, when its computer shrank this copy to send it. */
  original?: string;
  /** Sent with a comment, from this path: `src` is its chip's small copy. */
  file?: string;
}

const SCHEME = 'pane-picture:';
/** A picture the page declares smaller than this is an icon, as on the desktop. */
const SMALLEST_PX = 48;

/** Which picture a page's load asks for, when a tap on one made it. */
export function tappedPicture(url: string): number | undefined {
  return url.startsWith(SCHEME) ? Number(url.slice(SCHEME.length)) : undefined;
}

/**
 * A page whose pictures can be tapped with its scripts off, and those pictures in page order. Each
 * gets an image map that covers it with one link of Pane's own: a tap asks the WebView for that link,
 * which the app answers with its viewer, so the page itself never moves. A map adds no box, so the
 * layout stays as written. It also wins over a link around the picture, such as the page's own
 * `:target` lightbox, whose jumps lose the place. A picture that links to the web keeps its link.
 */
export function withPictureTaps(html: string): { html: string; pictures: PagePicture[] } {
  const pictures: PagePicture[] = [];
  const places = new Map<string, number>();
  let out = '';
  let copied = 0;
  let link: { href: string; end: number } | undefined;
  for (const part of htmlParts(html, MAX_HTML_TAGS).parts) {
    if (part.kind !== 'tag') continue;
    const value = (name: string) => part.attributes.find(attribute => attribute.name === name)?.value?.trim();
    const href = value('href');
    if (part.name === 'a' && href !== undefined) link = { href, end: part.end };
    if (part.name !== 'img') continue;
    if (link && /<\/a[\s>]/iu.test(html.slice(link.end, part.start))) link = undefined;
    const src = value('src');
    if (!src || !isShown(src) || (link && /^(?:https?|mailto):/iu.test(link.href)) || isDecoration(part.attributes)) continue;
    let place = places.get(src);
    if (place === undefined) {
      place = pictures.length;
      places.set(src, place);
      const original = value(ORIGINAL_IMAGE_ATTRIBUTE);
      pictures.push({ src, label: value('alt') || `Picture ${place + 1}`, ...(original ? { original } : {}) });
    }
    const name = part.start + '<img'.length;
    out += `${html.slice(copied, name)} usemap="#${mapName(place)}"`;
    copied = name;
  }
  if (pictures.length === 0) return { html, pictures };
  const maps = pictures.map(({ label }, place) => `<map name="${mapName(place)}"><area shape="default" href="${SCHEME}${place}" alt="${attributeText(label)}"></map>`);
  return { html: `${out}${html.slice(copied)}<style>map[name^="pane-picture-"]{display:none!important}</style>${maps.join('')}`, pictures };
}

const mapName = (place: number) => `pane-picture-${place}`;

/** React Native's Image draws no SVG, so one stays the page's. */
function isShown(src: string): boolean {
  return isImageDataUrl(src) && !/^data:image\/svg/iu.test(src);
}

/** Marked as decoration, declared as small as an icon, or already an image map of the page's own. */
function isDecoration(attributes: readonly HtmlAttribute[]): boolean {
  return attributes.some(({ name, value }) => name === 'usemap'
    || (name === 'role' && value === 'presentation')
    || (name === 'aria-hidden' && value === 'true')
    || ((name === 'width' || name === 'height') && Number(value) > 0 && Number(value) < SMALLEST_PX));
}
