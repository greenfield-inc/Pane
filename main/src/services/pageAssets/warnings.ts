import path from 'path';
import { NOTIFY_PAGE_LIMIT_BYTES, type NotifyLink } from '../../../../shared/types/notify';
import { inlinePageAssets, type InlineResult, type OmissionReason, type PlaceholderReason } from './inline';
import { readPage } from './safeRead';

/** The reason each omitted reference is named for, as one clause. */
const OMISSION = {
  outside: "outside the page's folder and the approval's worktree or Session folder",
  missing: "not there",
  'not-file': 'not a regular file',
  'too-large': 'over the size Pane sends for one file',
  'unknown-type': 'not an image, stylesheet, font or media file Pane sends',
  cap: 'past what Pane reads for one page',
  cycle: 'a stylesheet that imports itself',
  depth: 'imported more than 3 stylesheets deep',
  'stylesheet-over-budget': `a stylesheet that alone would pass the ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB page, so it was left out`,
  'page-budget': `left out to keep the page under ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB`,
  changed: 'changed while Pane read it',
  unparsed: 'written with a character reference or URL Pane could not read',
  'drive-path': 'a Windows drive path, which a browser here reads as a URL scheme',
  'network-path': 'a network path',
} satisfies Record<OmissionReason, string>;

const PLACEHOLDER = {
  'page-budget': `the page passed ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB with them inline, even downscaled`,
  'file-limit': 'each is over 8 MiB and could not be made smaller',
  'pixel-limit': 'each has too many pixels to make smaller',
  changed: 'each changed while Pane read it',
  time: "Pane couldn't make each smaller in the time a viewer waits; the next view tries again",
} satisfies Record<PlaceholderReason, string>;

const list = (refs: string[]) => refs.slice(0, 5).join(', ') + (refs.length > 5 ? ` and ${refs.length - 5} more` : '');

/** The warnings a page's references earn: everything that won't show on another machine, and why. */
export function assetWarnings(name: string, result: InlineResult, kind: 'link' | 'summary'): string[] {
  const warnings: string[] = [];
  const byReason = new Map<OmissionReason, string[]>();
  for (const entry of result.omitted) byReason.set(entry.reason, [...byReason.get(entry.reason) ?? [], entry.ref]);
  for (const [reason, refs] of byReason) {
    const next = reason === 'outside' || reason === 'network-path' || reason === 'drive-path'
      ? `Move ${refs.length === 1 ? 'it' : 'them'} beside the page and reference ${refs.length === 1 ? 'it' : 'them'} by a relative path.`
      : reason === 'stylesheet-over-budget' || reason === 'page-budget' || reason === 'too-large' || reason === 'cap' ? 'Make the page smaller or split it.'
        : reason === 'changed' ? 'Post again once the file has stopped changing.' : 'Fix the reference.';
    warnings.push(`${name} references ${list(refs)}: ${OMISSION[reason]}, so ${refs.length === 1 ? 'it' : 'they'} won't show on another machine. ${next}`);
  }
  if (result.omittedMore) warnings.push(`${name} has ${result.omittedMore} more references that won't show on another machine.`);
  if (kind === 'summary' && result.remote.length) {
    const named = result.remoteMore ? `${list(result.remote)} and ${result.remoteMore} more` : list(result.remote);
    warnings.push(`${name} is an Explainer page, which loads nothing from the network, so ${named} won't show. Save ${result.remote.length === 1 ? 'it' : 'them'} beside the page and reference ${result.remote.length === 1 ? 'it' : 'them'} by a relative path.`);
  }
  if (result.busy) {
    warnings.push(`Pane was busy reading other pages, so ${name} wasn't checked and its files would not have been sent. Check again in a moment.`);
  }
  if (result.fellBack) {
    warnings.push(`${name} passes ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB even with its images as placeholders, so another machine gets it without any of its files. Make the page smaller or split it.`);
  }
  const placeholders = new Map<PlaceholderReason, string[]>();
  for (const entry of result.placeholders) placeholders.set(entry.reason, [...placeholders.get(entry.reason) ?? [], entry.ref]);
  for (const [reason, refs] of placeholders) {
    warnings.push(`${name}: ${list(refs)} show${refs.length === 1 ? 's' : ''} as a placeholder on another machine: ${PLACEHOLDER[reason]}. Use fewer or smaller images.`);
  }
  return warnings;
}

/** What a post-time check says about a page's references that won't show on another machine. */
export async function pageAssetWarnings(pagePath: string, kind: 'link' | 'summary', scopes: readonly string[] = []): Promise<string[]> {
  if (!/\.html?$/i.test(pagePath)) return [];
  const page = await readPage(pagePath, NOTIFY_PAGE_LIMIT_BYTES);
  // A page that isn't there, or is too large to send, is the card's own check's business.
  if ('refused' in page) return [];
  // The same pass that serves the page (it warms the cache for the first view).
  const result = await inlinePageAssets(page.text, pagePath, { scopes });
  return assetWarnings(path.basename(pagePath), result, kind);
}

/**
 * The post-time check for a card: each .html link it adds and its Explainer page. `known` is the
 * card an --update changes: links it already had aren't checked again.
 */
export async function cardPageWarnings(card: { links?: readonly NotifyLink[] }, options: { known?: { links?: readonly NotifyLink[] }; summaryPage?: string; scopes?: readonly string[] } = {}): Promise<string[]> {
  const before = new Set((options.known?.links ?? []).flatMap(link => ('path' in link ? [link.path] : [])));
  const pages = [...new Set((card.links ?? []).flatMap(link => ('path' in link && /\.html?$/iu.test(link.path) && !before.has(link.path) ? [link.path] : [])))];
  const warnings: string[] = [];
  for (const page of pages) if (page !== options.summaryPage) warnings.push(...await pageAssetWarnings(page, 'link', options.scopes));
  if (options.summaryPage) warnings.push(...await pageAssetWarnings(options.summaryPage, 'summary', options.scopes));
  return warnings;
}
