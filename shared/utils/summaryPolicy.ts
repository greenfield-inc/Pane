import { NOTIFY_SUMMARY_CSP } from '../types/notify';

const PREFIX = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${NOTIFY_SUMMARY_CSP}">`;

/**
 * The Explainer frame's sandbox: same-origin so Pane's find can read and highlight the page, and
 * nothing else, so no script in it ever runs. tests/summary-policy.spec.ts loads hostile pages
 * into a frame with exactly this string.
 */
export const SUMMARY_FRAME_SANDBOX = 'allow-same-origin';

/**
 * An approval's Explainer page with NOTIFY_SUMMARY_CSP as the very first thing in it, so the policy
 * holds before anything in the page loads. Pane's own doctype and the policy always come first,
 * whatever the page starts with: the parser then opens the real head for the policy itself, so no
 * leading character, comment, or `<head>` hidden in a script or an attribute can move it. The
 * page's own leading doctype is dropped (a later one is ignored by the parser). Applying it twice
 * changes nothing.
 */
export function withSummaryPolicy(html: string): string {
  if (html.startsWith(PREFIX)) return html;
  return `${PREFIX}${html.replace(/^\uFEFF?(?:[\t\n\f\r ]*<!doctype[^>]*>)?/iu, '')}`;
}

/**
 * The page without the policy {@link withSummaryPolicy} put first, for a screen that shows it with
 * scripts on, walled off (D-680): there the policy comes as a response header instead
 * (APPROVAL_PAGE_CSP). Machines put it on every page they send, so only Pane's own prefix is taken
 * off; a policy the page wrote itself stays.
 */
export function withoutSummaryPolicy(html: string): string {
  return html.startsWith(PREFIX) ? `<!doctype html>${html.slice(PREFIX.length)}` : html;
}
