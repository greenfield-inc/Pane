/**
 * Just enough of the HTML tokenizer to find the references a page loads: start tags and their
 * attributes (the first of a repeated name wins, as in a browser), style elements' text, and the
 * places nothing loads from (comments, scripts and the raw text of textarea, title and the like).
 */

export interface HtmlAttribute {
  /** Lower-case name. */
  name: string;
  /** The value with its character references decoded, or undefined when it holds one this decoder doesn't know. */
  value: string | undefined;
  /** Offsets of the whole attribute (from the space before its name) in the page. */
  start: number;
  end: number;
}

type HtmlPart =
  | { kind: 'tag'; name: string; start: number; end: number; attributes: HtmlAttribute[] }
  | { kind: 'style'; start: number; end: number; bodyStart: number; bodyEnd: number; attributes: HtmlAttribute[] };

/** Elements whose content is text: nothing in it is markup. */
const RAW_TEXT = new Set(['script', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);

const isSpace = (char: string | undefined) => char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';
const isLetter = (char: string | undefined) => char !== undefined && ((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z'));

interface StartTag { name: string; end: number; attributes: HtmlAttribute[] }

/**
 * The start tag at `at` (its "<" followed by a letter), read in one pass as the HTML tokenizer reads
 * it, or undefined when the page ends inside it (the parser drops such a tag). No regular
 * expression: a hostile page can't make it backtrack.
 */
function startTag(html: string, at: number): StartTag | undefined {
  let index = at + 1;
  while (index < html.length && !isSpace(html[index]) && html[index] !== '/' && html[index] !== '>') index++;
  const name = html.slice(at + 1, index).toLowerCase();
  const attributes: HtmlAttribute[] = [];
  const seen = new Set<string>();
  while (index < html.length) {
    const start = index;
    while (index < html.length && (isSpace(html[index]) || html[index] === '/')) index++;
    if (index >= html.length) return undefined;
    if (html[index] === '>') return { name, end: index + 1, attributes };
    // A name runs to whitespace, "/", ">" or "=" (an "=" can only start one).
    const nameStart = index;
    index++;
    while (index < html.length && !isSpace(html[index]) && html[index] !== '/' && html[index] !== '>' && html[index] !== '=') index++;
    const attributeName = html.slice(nameStart, index).toLowerCase();
    let after = index;
    while (after < html.length && isSpace(html[after])) after++;
    let raw: string | undefined;
    if (html[after] === '=') {
      index = after + 1;
      while (index < html.length && isSpace(html[index])) index++;
      const quote = html[index];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, index + 1);
        if (close < 0) return undefined;
        raw = html.slice(index + 1, close);
        index = close + 1;
      } else {
        const valueStart = index;
        while (index < html.length && !isSpace(html[index]) && html[index] !== '>') index++;
        raw = html.slice(valueStart, index);
      }
    }
    // A repeated attribute is dropped by the parser: only the first counts.
    if (seen.has(attributeName)) continue;
    seen.add(attributeName);
    attributes.push({ name: attributeName, value: raw === undefined ? '' : decodeReferences(raw), start, end: index });
  }
  return undefined;
}

/** Start tags read in a page at most; the rest is left as written. */
export const MAX_HTML_TAGS = 100_000;

/** Attributes a page's files are named in: a tag with none of them is not kept. */
const REFERENCE_ATTRIBUTES = new Set(['src', 'srcset', 'poster', 'href', 'xlink:href', 'style']);

/** The tags kept for a page, and whether the scan stopped at its limit (the rest is left as written). */
export interface HtmlScan {
  parts: HtmlPart[];
  truncated: boolean;
}

/**
 * The page's start tags that can name a file, and its style elements, in order. At most
 * `tagLimit` start tags are read: past that the scan stops, so the work and what is held stay
 * bounded however many tags a page has.
 */
export function htmlParts(html: string, tagLimit = Number.POSITIVE_INFINITY): HtmlScan {
  const parts: HtmlPart[] = [];
  let tags = 0;
  let templateDepth = 0;
  let index = html.indexOf('<');
  while (index >= 0 && index < html.length) {
    let next = index + 1;
    if (html.startsWith('<!--', index)) {
      const close = html.indexOf('-->', index + 4);
      next = close < 0 ? html.length : close + 3;
    } else if (html[index + 1] === '!' || html[index + 1] === '?') {
      // A doctype, CDATA or processing instruction: a bogus comment to the next ">".
      const close = html.indexOf('>', index + 2);
      next = close < 0 ? html.length : close + 1;
    } else if (templateDepth && html[index + 1] === '/') {
      const closing = startTag(html, index + 1);
      if (!closing) break;
      if (closing.name === 'template') templateDepth--;
      next = closing.end;
    } else if (isLetter(html[index + 1])) {
      if (++tags > tagLimit) return { parts, truncated: true };
      const tag = startTag(html, index);
      if (!tag) break;
      next = tag.end;
      if (tag.name === 'template') templateDepth++;
      // Still consume raw text inside templates so a script string cannot end the template.
      if (tag.name === 'style' || RAW_TEXT.has(tag.name)) {
        const close = new RegExp(`</${tag.name}[\\s/>]`, 'ig');
        close.lastIndex = tag.end;
        const found = close.exec(html);
        const bodyEnd = found ? found.index : html.length;
        next = found ? html.indexOf('>', found.index) + 1 || html.length : html.length;
        if (!templateDepth && tag.name === 'style') parts.push({ kind: 'style', start: index, end: next, bodyStart: tag.end, bodyEnd, attributes: tag.attributes });
      }
      if (!templateDepth && tag.name !== 'style' && tag.attributes.some(attribute =>
        REFERENCE_ATTRIBUTES.has(attribute.name) || (tag.name === 'object' && attribute.name === 'data'))) {
        parts.push({ kind: 'tag', name: tag.name, start: index, end: tag.end, attributes: tag.attributes });
      }
    }
    index = html.indexOf('<', next);
  }
  return { parts, truncated: false };
}

/** The named character references this decoder knows (the ones a path or URL plausibly holds). */
const NAMED = new Map(Object.entries({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', Tab: '\t', NewLine: '\n',
  excl: '!', num: '#', dollar: '$', percnt: '%', lpar: '(', rpar: ')', ast: '*', plus: '+',
  comma: ',', period: '.', sol: '/', colon: ':', semi: ';', equals: '=', quest: '?', commat: '@',
  lsqb: '[', rsqb: ']', bsol: '\\', lowbar: '_', grave: '`', lcub: '{', rcub: '}', verbar: '|',
  tilde: '~', hyphen: '‐', copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–',
}));
/** References the parser also reads without their semicolon (in an attribute, only before a character that can't continue a name). */
const LEGACY = new Set(['amp', 'lt', 'gt', 'quot', 'nbsp', 'copy', 'reg']);
const C1 = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];

/** An attribute value's character references decoded as the HTML parser does; undefined if it holds a name not known here. */
export function decodeReferences(raw: string): string | undefined {
  let unknown = false;
  const decoded = raw.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([A-Za-z][A-Za-z0-9]*)(;?))/g, (whole: string, hex?: string, dec?: string, name?: string, semi?: string, offset?: number) => {
    if (hex !== undefined || dec !== undefined) {
      let code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? '', 10);
      if (code >= 0x80 && code <= 0x9f) code = C1[code - 0x80];
      if (!Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
      return String.fromCodePoint(code);
    }
    if (!name) return whole;
    if (semi) {
      const known = NAMED.get(name);
      if (known !== undefined) return known;
      unknown = true;
      return whole;
    }
    // Without a semicolon only a legacy name decodes, and in an attribute not before [=A-Za-z0-9].
    const next = raw[(offset ?? 0) + whole.length];
    if (LEGACY.has(name) && !(next && /[=A-Za-z0-9]/.test(next))) return NAMED.get(name) ?? whole;
    return whole;
  });
  return unknown ? undefined : decoded;
}

/** Text as a double-quoted attribute value holds it. */
export function attributeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

export interface SrcsetCandidate {
  url: string;
  /** The descriptors as written, or '' for none. */
  descriptors: string;
}

/** A srcset's candidates, by the HTML standard's parsing rules: a URL runs to whitespace, a trailing comma ends it, descriptors run to a comma outside brackets. */
export function srcsetCandidates(value: string, limit = Number.POSITIVE_INFINITY): SrcsetCandidate[] & { restAt?: number } {
  const candidates: SrcsetCandidate[] & { restAt?: number } = [];
  let index = 0;
  while (index < value.length) {
    while (index < value.length && (isSpace(value[index]) || value[index] === ',')) index++;
    if (index >= value.length) break;
    // At the limit the rest is never parsed (#1905 review F-2): `restAt` is where it starts.
    if (candidates.length >= limit) {
      candidates.restAt = index;
      break;
    }
    const start = index;
    while (index < value.length && !isSpace(value[index])) index++;
    let url = value.slice(start, index);
    let descriptors = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      const from = index;
      let depth = 0;
      while (index < value.length) {
        const char = value[index];
        if (char === '(') depth++;
        else if (char === ')') depth = Math.max(0, depth - 1);
        else if (char === ',' && depth === 0) break;
        index++;
      }
      descriptors = value.slice(from, index).trim();
      index++;
    }
    if (url) candidates.push({ url, descriptors });
  }
  return candidates;
}

const INTEGER = /^\d+$/;
const FLOAT = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * A candidate's descriptors are valid by the HTML standard's rules (a width `Nw`, a density `Nx`,
 * or a width with a future-compatible `Nh`; one of each at most, width and density never both).
 * A browser drops an invalid candidate without loading it, so it is never read here either.
 */
export function validSrcsetDescriptors(descriptors: string): boolean {
  let width = false;
  let density = false;
  let height = false;
  for (const descriptor of descriptors.split(/[\t\n\f\r ]+/).filter(Boolean)) {
    const value = descriptor.slice(0, -1);
    const kind = descriptor.at(-1);
    if (kind === 'w' && !width && !density && INTEGER.test(value) && Number(value) > 0) width = true;
    else if (kind === 'x' && !width && !density && !height && FLOAT.test(value) && Number(value) >= 0) density = true;
    else if (kind === 'h' && !height && !density && INTEGER.test(value) && Number(value) > 0) height = true;
    else return false;
  }
  return !height || width;
}
