/**
 * A local page with dark rules that never declares `color-scheme` keeps the browser's light scroll
 * bars, checkboxes and fields in the dark, so Pane declares it. The page's own declaration, in CSS
 * or a `<meta>`, always stands, and a page with no dark rule is left alone.
 *
 * Pane also sends these functions to pages as text: each must use nothing from outside its own body.
 */

/**
 * Whether the page has a dark rule and declares no `color-scheme`. `(min-height:0)` is a dark rule
 * the machine holding an approval has settled (pageAssets/theme.ts).
 */
export function lacksColorScheme(page: Document): boolean {
  if (page.querySelector('meta[name="color-scheme" i]')) return false;
  let hasDarkRule = false;
  const readMedia = ({ mediaText }: MediaList) => { hasDarkRule ||= /prefers-color-scheme\s*:\s*dark|\(min-height:\s*0(px)?\)/i.test(mediaText); };
  const declares = ({ cssRules }: { cssRules: CSSRuleList }): boolean => Array.from(cssRules).some((rule) => {
    if (rule instanceof CSSMediaRule || rule instanceof CSSImportRule) readMedia(rule.media);
    if (rule instanceof CSSStyleRule && rule.style.getPropertyValue('color-scheme')) return true;
    if (rule instanceof CSSImportRule) return rule.styleSheet !== null && declaresSafely(rule.styleSheet);
    return (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) && declares(rule);
  });
  const declaresSafely = (sheet: CSSStyleSheet): boolean => {
    readMedia(sheet.media);
    // Another origin's stylesheet can't be read.
    try { return declares(sheet); } catch { return false; }
  };
  return !Array.from(page.styleSheets).some(declaresSafely) && hasDarkRule;
}

/** Gives the page `scheme` where it lacks its own; `null` takes it back. */
export function setPageScheme(page: Document, scheme: 'light dark' | 'light' | 'dark' | null): void {
  // SAFETY: a document's view is its own window; the kept sheet is set only here.
  const view = page.defaultView as (Window & typeof globalThis & { __paneSchemeSheet?: CSSStyleSheet }) | null;
  if (!view) return;
  const sheet = view.__paneSchemeSheet ??= new view.CSSStyleSheet();
  // `:where()` weighs nothing, so any declaration on the page's root beats it.
  sheet.replaceSync(scheme ? `:where(:root){color-scheme:${scheme}}` : '');
  if (scheme && !page.adoptedStyleSheets.includes(sheet)) page.adoptedStyleSheets = [...page.adoptedStyleSheets, sheet];
}
