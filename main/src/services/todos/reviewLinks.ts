import { NOTIFY_LINKS_MAX, NOTIFY_LINK_LABEL_MAX, type NotifyLink } from '../../../../shared/types/notify';
import type { TodoAttachment, TodoAttachmentGroup } from '../../../../shared/types/todos';

/**
 * A review card's References (T-154): the to-do's attachments, each file or page once, the most
 * useful first. The card shows at most NOTIFY_LINKS_MAX; the rest open from its "+N more" chip,
 * which goes to the to-do's page.
 */
export interface ReviewLinks {
  links: NotifyLink[];
  /** Distinct attachments left off the card. */
  more: number;
}

/** What a reviewer opens first: the plan, the PR, then the explainer; then decisions and designs; then the rest. */
function rank(attachment: TodoAttachment): number {
  if (attachment.kind === 'plan') return 0;
  if (attachment.kind === 'pr') return 1;
  if (isExplainer(attachment)) return 2;
  if (attachment.kind === 'decision' || attachment.kind === 'design' || attachment.kind === 'mockup') return 3;
  return 4;
}

function isExplainer(attachment: TodoAttachment): boolean {
  return /explain/iu.test(`${attachment.label} ${attachment.target}`);
}

/**
 * One key per file or page: a URL without its fragment or trailing slash, a path as given. Only a
 * URL's scheme and host ignore case; its path and query keep it, so two pages differing there stay two (F-4).
 */
export function targetKey(target: string): string {
  const trimmed = target.trim();
  if (!/^https?:/iu.test(trimmed)) return trimmed;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return trimmed.replace(/#.*$/u, '').replace(/\/+$/u, '');
  }
  // URL lowercases the scheme and host itself.
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/u, '')}${url.search}`;
}

/** Each target once, its newest attachment kept. */
function distinct(groups: readonly TodoAttachmentGroup[]): TodoAttachment[] {
  const newest = new Map<string, TodoAttachment>();
  for (const attachment of groups.flatMap(group => group.attachments)) {
    if (attachment.removedAt !== undefined) continue;
    const key = targetKey(attachment.target);
    const known = newest.get(key);
    if (!known || attachment.addedAt > known.addedAt) newest.set(key, attachment);
  }
  return [...newest.values()];
}

function toLink(attachment: TodoAttachment): NotifyLink {
  const label = attachment.label.slice(0, NOTIFY_LINK_LABEL_MAX);
  return /^https?:/iu.test(attachment.target) ? { label, url: attachment.target } : { label, path: attachment.target, ...(attachment.elsewhere && { machine: attachment.machine }) };
}

/**
 * The newest plan, the newest PR and the newest explainer lead, so a run of PRs never pushes the
 * plan off the card; then decisions and designs, newest first; then the rest by recency, older
 * plans and PRs among them (F-5).
 */
export function reviewLinks(groups: readonly TodoAttachmentGroup[], max = NOTIFY_LINKS_MAX): ReviewLinks {
  const all = distinct(groups).sort((a, b) => rank(a) - rank(b) || b.addedAt - a.addedAt || a.id - b.id);
  const leads = [0, 1, 2].flatMap(wanted => {
    const lead = all.find(attachment => rank(attachment) === wanted);
    return lead ? [lead] : [];
  });
  const rest = all.filter(attachment => !leads.includes(attachment));
  const byRecency = (a: TodoAttachment, b: TodoAttachment) => b.addedAt - a.addedAt || a.id - b.id;
  const ordered = [
    ...leads,
    ...rest.filter(attachment => rank(attachment) === 3).sort(byRecency),
    ...rest.filter(attachment => rank(attachment) !== 3).sort(byRecency),
  ];
  const shown = ordered.slice(0, max);
  return { links: shown.map(toLink), more: all.length - shown.length };
}
