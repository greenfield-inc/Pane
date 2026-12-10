import { htmlParts, MAX_HTML_TAGS } from './html';

const SCHEME_QUERY = /\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/giu;

/**
 * The page with its `prefers-color-scheme` rules settled for the theme Pane shows it in. The phone's
 * web view and some browsers answer that query from the system, which can differ from the theme
 * picked in Pane. Only stylesheets and `media` attributes change, never the page's text.
 */
export function pageInTheme(html: string, theme: 'light' | 'dark'): string {
  if (!/prefers-color-scheme/iu.test(html)) return html;
  const settle = (css: string) => css.replace(SCHEME_QUERY, (_query, scheme: string) => (scheme.toLowerCase() === theme ? '(min-width:0)' : '(max-width:0)'));
  let page = '';
  let cursor = 0;
  const settleUpTo = (start: number, end: number) => {
    page += html.slice(cursor, start) + settle(html.slice(start, end));
    cursor = end;
  };
  for (const part of htmlParts(html, MAX_HTML_TAGS).parts) {
    const media = part.attributes.find(attribute => attribute.name === 'media');
    if (media) settleUpTo(media.start, media.end);
    if (part.kind === 'style') settleUpTo(part.bodyStart, part.bodyEnd);
  }
  return page + html.slice(cursor);
}
