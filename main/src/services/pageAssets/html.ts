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

export type HtmlPart =
  | { kind: 'tag'; name: string; start: number; end: number; attributes: HtmlAttribute[] }
  | { kind: 'style'; start: number; end: number; bodyStart: number; bodyEnd: number; attributes: HtmlAttribute[] };

/** Elements whose content is text: nothing in it is markup. */
const RAW_TEXT = new Set(['script', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);

// A comment, a doctype or processing instruction, CDATA, or a start tag with its attributes.
const MARKUP = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\?[^>]*>|<([a-zA-Z][^\s/>]*)((?:[\s/]*(?:[^\s"'>/=][^\s"'>/=]*)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)[\s/]*>/g;
const ATTRIBUTE = /([\s/]*)([^\s"'>/=][^\s"'>/=]*)(?:(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

/** The page's start tags and style elements, in order. */
export function htmlParts(html: string): HtmlPart[] {
  const parts: HtmlPart[] = [];
  MARKUP.lastIndex = 0;
  for (let match = MARKUP.exec(html); match; match = MARKUP.exec(html)) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    const tagEnd = match.index + match[0].length;
    const attributes = parseAttributes(match[2] ?? '', match.index + 1 + match[1].length);
    if (name === 'style' || RAW_TEXT.has(name)) {
      const close = new RegExp(`</${name}[\\s/>]`, 'ig');
      close.lastIndex = tagEnd;
      const found = close.exec(html);
      const bodyEnd = found ? found.index : html.length;
      const closeEnd = found ? html.indexOf('>', found.index) + 1 || html.length : html.length;
      if (name === 'style') parts.push({ kind: 'style', start: match.index, end: closeEnd, bodyStart: tagEnd, bodyEnd, attributes });
      MARKUP.lastIndex = closeEnd;
      continue;
    }
    parts.push({ kind: 'tag', name, start: match.index, end: tagEnd, attributes });
  }
  return parts;
}

function parseAttributes(text: string, offset: number): HtmlAttribute[] {
  const attributes: HtmlAttribute[] = [];
  const seen = new Set<string>();
  ATTRIBUTE.lastIndex = 0;
  for (let match = ATTRIBUTE.exec(text); match; match = ATTRIBUTE.exec(text)) {
    if (match[0] === '') { ATTRIBUTE.lastIndex++; continue; }
    const name = match[2].toLowerCase();
    // A repeated attribute is dropped by the parser: only the first counts.
    if (seen.has(name)) continue;
    seen.add(name);
    const raw = match[4] ?? match[5] ?? match[6];
    attributes.push({ name, value: raw === undefined ? '' : decodeReferences(raw), start: offset + match.index, end: offset + match.index + match[0].length });
  }
  return attributes;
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
export function srcsetCandidates(value: string): SrcsetCandidate[] {
  const candidates: SrcsetCandidate[] = [];
  const isSpace = (char: string | undefined) => char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';
  let index = 0;
  while (index < value.length) {
    while (index < value.length && (isSpace(value[index]) || value[index] === ',')) index++;
    if (index >= value.length) break;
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
