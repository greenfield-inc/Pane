import { attributeText, htmlParts, MAX_HTML_TAGS } from '../../../../shared/utils/html';

const SCHEME_QUERY = /\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/giu;
/** CSS comments and quoted strings, which hold a page's words (`content: "..."`), never its rules. */
const CSS_WORDS = /(\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')/u;

/**
 * The page with its `prefers-color-scheme` rules settled for the theme Pane shows it in. The phone's
 * web view and some browsers answer that query from the system, which can differ from the theme
 * picked in Pane. Only stylesheets and `media` attributes change, never the page's text. A dark rule
 * that applies becomes `(min-height:0)`, which tells the desktop the page has one (localPageScheme.ts).
 */
export function pageInTheme(html: string, theme: 'light' | 'dark'): string {
  if (!/prefers-color-scheme/iu.test(html)) return html;
  const settle = (css: string) => css.replace(SCHEME_QUERY, (_query, scheme: string) => {
    if (scheme.toLowerCase() !== theme) return '(max-width:0)';
    return theme === 'dark' ? '(min-height:0)' : '(min-width:0)';
  });
  let page = '';
  let cursor = 0;
  const settleUpTo = (start: number, end: number, settled: string) => {
    page += html.slice(cursor, start) + settled;
    cursor = end;
  };
  for (const part of htmlParts(html, MAX_HTML_TAGS).parts) {
    const media = part.attributes.find(attribute => attribute.name === 'media');
    // The value as the browser reads it: a page may write the query with character references.
    const query = settle(media?.value ?? '');
    if (media && query !== media.value) settleUpTo(media.start, media.end, ` media="${attributeText(query)}"`);
    if (part.kind === 'style') {
      // split() with a capture group puts the words at the odd places.
      const rules = html.slice(part.bodyStart, part.bodyEnd).split(CSS_WORDS).map((piece, index) => (index % 2 ? piece : settle(piece)));
      settleUpTo(part.bodyStart, part.bodyEnd, rules.join(''));
    }
  }
  return page + html.slice(cursor);
}
