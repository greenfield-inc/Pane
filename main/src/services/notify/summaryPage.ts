import path from 'path';
import { isTabLink, NOTIFY_PAGE_LIMIT_BYTES, type NotifyItem, type NotifyLink, type NotifySubQuestion, type NotifySummaryPage } from '../../../../shared/types/notify';
import { withSummaryPolicy } from '../../../../shared/utils/summaryPolicy';
import { APPROVAL_PAGE_STYLE } from './approvalPageStyle';
import { htmlPagePath } from './cardCheck';
import { inlinePageAssets } from '../pageAssets/inline';
import { readServed } from '../pageAssets/safeRead';
import { pageInTheme } from '../pageAssets/theme';
import { boundary, decodeOptionalBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';

/**
 * An approval's Explainer as one HTML page (P4): the asker's own page when it sent one, otherwise
 * the page Pane writes from the card's fields and, for a worker, its status file. Nothing is
 * stored; the page is read or written each time it's shown. Either way it is served with
 * NOTIFY_SUMMARY_CSP (no scripts, no network). The desktop swaps that for its walled-off page, where
 * inline scripts run with no network (ApprovalPageFrame, D-680); the web app and phone keep scripts off.
 */

/** An Explainer page larger than this isn't shown inline; open the file instead. */

export type SummaryTheme = 'light' | 'dark';

const statusSchema = boundary.object({
  step: boundary.optional(boundary.string),
  state: boundary.optional(boundary.string),
  checks: boundary.optional(boundary.object({
    passed: boundary.optional(boundary.array(boundary.json)),
    failed: boundary.optional(boundary.array(boundary.json)),
    undetermined: boundary.optional(boundary.array(boundary.json)),
  })),
});

function escape(text: string): string {
  return text.replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

/** The worker's step and checks, from its status file, when it can be read. */
async function whereItStands(statusFile: string | undefined): Promise<string | undefined> {
  if (!statusFile) return undefined;
  let json: JsonValue;
  try {
    const read = await readServed(statusFile, 256 * 1024);
    if ('refused' in read) return undefined;
    // SAFETY: JSON.parse yields a JSON value, which the decoder checks.
    json = JSON.parse(read.bytes.toString('utf8')) as JsonValue;
  } catch {
    return undefined;
  }
  const status = decodeOptionalBoundary(json, statusSchema);
  if (!status) return undefined;
  const parts: string[] = [];
  if (status.step?.trim()) parts.push(status.step.trim().replace(/[.;]?$/u, '.'));
  const count = (list: JsonValue[] | undefined) => list?.length ?? 0;
  const { passed, failed, undetermined } = status.checks ?? {};
  const checks = [
    count(passed) ? `${count(passed)} passed` : '',
    count(failed) ? `${count(failed)} failed` : '',
    count(undetermined) ? `${count(undetermined)} undetermined` : '',
  ].filter(Boolean);
  if (checks.length) parts.push(`Checks: ${checks.join(', ')}.`);
  return parts.length ? parts.join(' ') : undefined;
}

function referenceLine(link: NotifyLink): string {
  if ('path' in link) return `<li><strong>${escape(link.label)}</strong>: <code>${escape(link.path)}</code></li>`;
  if (isTabLink(link)) return `<li><strong>${escape(link.label)}</strong>: a tab in Pane</li>`;
  if ('url' in link) return `<li><strong>${escape(link.label)}</strong>: <code>${escape(link.url)}</code></li>`;
  return `<li><strong>${escape(link.label)}</strong>: approval ${escape(link.approval)}</li>`;
}

function stateLabel(item: NotifyItem): string {
  if (item.state === 'answered') return 'answered';
  if (item.state === 'expired') return 'closed';
  if (item.reply?.state === 'reading') return 'with the agent';
  if (item.reply?.state === 'question') return 'getting more context';
  return 'waiting on you';
}

/** What only Pane's page has, in the shared sheet's colors: the state, the card's details and its references. */
const PANE_PAGE_STYLE = `
.state{display:inline-block;font-size:13px;font-weight:600;color:var(--muted);background:var(--box);border:1px solid var(--line);border-radius:999px;padding:1px 9px;vertical-align:middle}
.meta,footer{font-size:14px;color:var(--muted)}.meta{margin:0 0 12px}footer{margin:22px 4px 0}
h2{font-size:17px;line-height:1.3;margin:0 0 6px}.d p{margin:0 0 10px}.d p:last-child{margin-bottom:0}
.refs{margin:0;padding-left:18px;font-size:15px}.refs li{margin:4px 0}
code{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}
`;

const NO_CONSEQUENCE = 'No consequence was sent.';

/** One box per question: its number and title, the recommended pick and why, then the other options. */
function questionBox(question: NotifySubQuestion, heading: string): string {
  const pick = question.choices.find(choice => choice.recommended);
  const others = question.choices.filter(choice => choice !== pick);
  return `<section class="d">${heading}${question.why ? `<p class="why">${escape(question.why)}</p>` : ''}${
    pick ? `<div class="pick"><b>Pick: ${escape(pick.label)}</b><div class="why">${pick.detail ? escape(pick.detail) : NO_CONSEQUENCE}</div></div>` : '<p class="noshot">No recommendation was sent.</p>'
  }${others.length ? `<ul class="alt">${others.map(choice => `<li><b>${escape(choice.label)}</b>: ${choice.detail ? escape(choice.detail) : NO_CONSEQUENCE}</li>`).join('')}</ul>` : ''}</section>`;
}

/** The page Pane writes when the asker sent none: the card, each option and its consequence, where it stands, references. */
async function summaryTemplate(item: NotifyItem, theme: SummaryTheme, noPage = 'no Explainer was sent'): Promise<string> {
  const asked = new Date(item.createdAt);
  const time = `${String(asked.getHours()).padStart(2, '0')}:${String(asked.getMinutes()).padStart(2, '0')}`;
  const qn = /^(Q-\d+)\b/u.exec(item.title)?.[1];
  const meta = [item.source.name, item.source.session?.name ?? (item.connected?.kind === 'session' ? item.connected.name : undefined), qn, `asked ${time}`].filter(Boolean).map(part => escape(String(part))).join(' · ');
  const questions: NotifySubQuestion[] = item.questions ?? (item.choices?.length ? [{ title: item.title, choices: item.choices }] : []);
  // A single question's title is the page's own, so its box starts at the pick.
  const boxes = questions.map((question, index) => questionBox(question, questions.length > 1 ? `<p class="q"><span class="n">${index + 1}</span><span>${escape(question.title)}</span></p>` : '')).join('');
  // The text the title and subtitle sum up (T-147), in full, paragraph by paragraph.
  const sections = (item.summarySections ?? []).filter(section => section.text.trim()).map(section => `<section class="d"><h2>${escape(section.heading)}</h2>${section.text.trim().split(/\n\s*\n/u).map(paragraph => `<p>${escape(paragraph.trim())}</p>`).join('')}</section>`).join('');
  const stands = await whereItStands(item.statusFile);
  const references = item.links?.length ? `<div class="group">References</div><section class="d"><ul class="refs">${item.links.map(referenceLine).join('')}</ul></section>` : '';
  const source = stands ? 'the approval’s fields and the worker’s status file' : 'the approval’s fields';
  return withSummaryPolicy(pageInTheme(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(item.title)}</title><style>
${APPROVAL_PAGE_STYLE}${PANE_PAGE_STYLE}</style></head><body><main>
<h1>${escape(item.title)} <span class="state">${stateLabel(item)}</span></h1>
<p class="meta">${meta}</p>
${item.context ? `<p class="lede">${escape(item.context)}</p>` : ''}
${boxes}
${sections}
${stands ? `<div class="end"><b>Where it stands.</b> ${escape(stands)}</div>` : ''}
${references}
<footer>Written by Pane from ${source} (${noPage}).</footer>
</main></body></html>`, theme));
}

/** The asker's own page, or why not: gone (or not a file), or over the page limit. */
type AskerPage = Exclude<NotifySummaryPage, { kind: 'template' }> | { kind: 'too-large'; path: string; message: string };

/** The asker's own page, read with the policy added, or why it can't be. `scopes`: the approval source's folders (D-1). */
async function askerPage(file: string, theme: SummaryTheme, scopes: readonly string[]): Promise<AskerPage> {
  // Read through the page-asset reader: a regular file, bound to the file that was checked, never past the limit.
  const read = await readServed(file, NOTIFY_PAGE_LIMIT_BYTES);
  if ('refused' in read) {
    // A review page inlines its screenshots: several MiB is a real Explainer (T-76).
    if (read.refused === 'too-large') return { kind: 'too-large', path: file, message: `${path.basename(file)} is larger than ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB, too large to show here. Open it from References instead.` };
    if (read.refused === 'not-file') return { kind: 'missing', path: file, message: `${file} is not a file, so Pane can't show it as the Explainer.` };
    return { kind: 'missing', path: file, message: `The Explainer page ${path.basename(file)} wasn't found at ${file}, so Pane can't show it. Its worktree may have been removed, or the path is wrong.` };
  }
  // Its policy loads data: images only, so the files beside it go inline (T-181).
  return { kind: 'page', path: file, html: withSummaryPolicy(pageInTheme((await inlinePageAssets(read.bytes.toString('utf8'), file, { scopes })).html, theme)) };
}

/**
 * The approval's Explainer: the asker's page when it sent one, else Pane's template. `scopes` are the
 * folders of the Pane and Session that asked: a page inside one may load its files from all of it.
 */
export async function summaryPage(item: NotifyItem, theme: SummaryTheme = 'light', scopes: readonly string[] = []): Promise<NotifySummaryPage> {
  if (item.summaryPage) {
    const file = htmlPagePath(item.summaryPage) ?? item.summaryPage;
    const page = await askerPage(file, theme, scopes);
    // A page that's gone or too large falls back to the template, which says which in its footer's place.
    if (page.kind === 'page') return page;
    const why = page.kind === 'too-large'
      ? `the Explainer page it sent, ${escape(path.basename(file))}, is larger than ${NOTIFY_PAGE_LIMIT_BYTES / (1024 * 1024)} MiB, too large to show here`
      : `the Explainer page it sent wasn’t found at ${escape(file)}`;
    return { kind: 'template', html: await summaryTemplate(item, theme, why) };
  }
  return { kind: 'template', html: await summaryTemplate(item, theme) };
}
