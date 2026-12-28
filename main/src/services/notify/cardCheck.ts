import { PaneError } from '../../../../shared/paneError';
import { isTabLink, NOTIFY_LINKS_MAX, type NotifyChoice, type NotifyCompact, type NotifyLink, type NotifySubQuestion, type NotifyTabLink } from '../../../../shared/types/notify';

/**
 * The approval card contract (D-342.2, D-347): a title of about 80 to 100 characters on one line,
 * a subtitle (the context) of one or two sentences up to 240 characters, 2 to 4 options each with
 * a consequence and one recommended, and linked references. Pane refuses only the three clear
 * mistakes (a title over 160 characters or with a line break, two recommended options in one
 * question, and a question asking the person to sign in that opens nowhere to do it) and warns on
 * the rest, bare ids included: an approval is read by someone who never saw the Session. It warns too when no HTML page explains the decision (no Explainer page and no linked
 * .html, such as the plan it approves) or the links are mostly files written for agents (.md, .json,
 * .log, .txt) rather than what the person reviews. Every way of asking reaches this: runpane notify, runpane
 * report and the MCP notify tool.
 */

/** A title past this is refused. */
export const CARD_TITLE_REFUSE = 160;
/** A title past this gets a warning. */
const CARD_TITLE_WARN = 100;
/** A subtitle past this gets a warning. */
const CARD_SUBTITLE_WARN = 240;
/** More options than this get a warning. */
const CARD_OPTIONS_WARN = 4;

export interface CardFields {
  title: string;
  context?: string;
  choices?: NotifyChoice[];
  questions?: NotifySubQuestion[];
  links?: NotifyLink[];
  /** The agent's small text; checked by compactCheck.ts. */
  compact?: NotifyCompact;
  /** The asker's own `.html` Explainer page: the card's explainer, written for the person. */
  summaryPage?: string;
  /** The tab the person must act in (`--act-in`) that an --update or --relays call keeps, whatever links it passes. */
  actIn?: NotifyTabLink;
}

interface CardRefusal {
  code: 'ERR_NOTIFY_TITLE' | 'ERR_NOTIFY_RECOMMENDED' | 'ERR_NOTIFY_SIGNIN_LINK';
  message: string;
  next: string;
}

export interface CardCheck {
  refusal?: CardRefusal;
  warnings: string[];
}

const ABSOLUTE_PATH = /(?:^|[\s(“"'`])(\/(?:[\w.@+~-]+\/)+[\w.@+~-]+(?:#[\w.-]+)?)/gu;

/**
 * Ids a reader outside the Session can't decode: "#1698", "F-8", "Q-12", "items 141, 142". A
 * prefix that names a standard ("UTF-8", "SHA-256") is not an id.
 */
const ID_REFERENCE = /(?<![\w#/.-])(?:#\d+|[A-Z]{1,5}-\d+(?:\.\d+)*|(?:items?|issues?|tickets?|rows?|tasks?|bugs?|PRs?|nos?\.?)\s+\d+(?:(?:\s*,\s*|\s+(?:and|&)\s+)\d+)*)(?![\w-])/giu;
const NOT_ID_PREFIX = new Set(['UTF', 'SHA', 'ISO', 'AES', 'RSA', 'MD', 'ES', 'ECMA', 'GPT', 'IPV', 'TLS', 'HTTP', 'COVID']);
/** What says what an id is, right after it: "(the login fix)", ": login", " — login", ", the login fix". */
const DESCRIPTION_AFTER = /^\s*(?:\([^)]*[a-z]{3}[^)]*\)|[:\u2014\u2013]\s*\p{L}|\s-\s*\p{L}|,\s+(?:the|a|an|which|its|our|their|your)\b)/iu;
/** The title's leading Q-n, which a Session question carries by rule. */
const QN_PREFIX = /^\s*Q-\d+\s*:\s*/u;

/**
 * How much text either side of an id is read for its name or description. The check runs on the
 * main process for every card, on fields of any length: a fixed window keeps it linear in the text.
 */
const ID_CONTEXT_CHARS = 160;

/** A name before a bracketed id, "the login fix (", is two words or more; "Merge (" is only an action. */
function namesBefore(before: string): boolean {
  const head = before.trimEnd();
  if (!head.endsWith('(')) return false;
  const inside = head.slice(0, -1);
  const name = inside.slice(Math.max(inside.lastIndexOf('('), inside.lastIndexOf(')')) + 1);
  return (name.match(/\p{L}{2,}/gu)?.length ?? 0) >= 2;
}

/** The ids in the text with nothing beside them saying what they are. */
export function bareIds(text: string): string[] {
  const bare: string[] = [];
  for (const match of text.matchAll(ID_REFERENCE)) {
    const id = match[0];
    const prefix = /^([A-Za-z]+)-\d/u.exec(id)?.[1];
    if (prefix && (prefix !== prefix.toUpperCase() || NOT_ID_PREFIX.has(prefix))) continue;
    const several = /\d\D+\d/u.test(id) && !prefix && !id.startsWith('#');
    const start = match.index ?? 0;
    const end = start + id.length;
    const after = text.slice(end, end + ID_CONTEXT_CHARS);
    const before = text.slice(Math.max(0, start - ID_CONTEXT_CHARS), start);
    // One id in brackets after its name, "the login fix (#1698)", is named; a list in brackets is not.
    const namedBefore = namesBefore(before) && /^\s*\)/u.test(after);
    if (!several && (namedBefore || DESCRIPTION_AFTER.test(after))) continue;
    bare.push(id);
  }
  return [...new Set(bare)];
}

/** Files written for agents, not the person: briefs, status files, logs, handoff notes. */
const AGENT_FACING = /\.(?:md|markdown|json|jsonl|ndjson|log|txt)$/iu;

/** Only a # after the HTML extension in the final path component starts a fragment. */
export function htmlPagePath(target: string | undefined): string | undefined {
  return target?.trim().match(/^(.*?\.html?)(?:#[^/\\]*)?$/iu)?.[1];
}

/** Whether a link opens an HTML page, a local file or an http(s) page. */
function isHtmlPage(link: NotifyLink): boolean {
  if ('path' in link) return !!htmlPagePath(link.path);
  if (isTabLink(link) || !('url' in link)) return false;
  try {
    return !!htmlPagePath(new URL(link.url).pathname);
  } catch {
    return false;
  }
}

/** The card's file links written for agents, when they are all or most of its links. */
export function agentFacingLinks(links: NotifyLink[] | undefined): string[] {
  const all = links ?? [];
  const agentFacing = all.flatMap(link => ('path' in link && AGENT_FACING.test(link.path.replace(/#.*$/u, '')) ? [link.label] : []));
  return agentFacing.length * 2 > all.length ? agentFacing : [];
}

/**
 * Words asking the reader to sign in: "Sign in to Stripe?", "Please log in again", "You need to log
 * into gcloud". Only an ask opening a sentence or put to the reader counts, so a card about sign-in
 * ("Ship the sign-in fix?", "What should people see after you sign in?", "Sign in with Apple: add it?") is not one.
 */
const SIGN_IN_ASK = /(?:^\s*|[.!?:;]\s+|\bplease\s+|\b(?:can|could|would|will|until)\s+you\s+|\byou(?:'ll|’ll)?\s+(?:(?:need|have)\s+to|must)\s+)((?:sign|log)\s?(?:back\s)?in(?:to\b|\b(?=\s+(?:to|at|again|now|so|first|here)\b|\s*(?:[.!?,;]|$))))/iu;

/** Whether the card opens somewhere the person can sign in: a web page, or a tab of a Pane. */
function opensSignIn(card: CardFields): boolean {
  return card.actIn !== undefined || (card.links ?? []).some(link => isTabLink(link) || ('url' in link && /^https?:/iu.test(link.url)));
}

/** Code points, as the CLIs count them. */
function length(text: string): number {
  return [...text].length;
}

/** The questions a card asks, each with its choices: one for `choices`, several for `questions`. */
function asked(card: CardFields): Array<{ title: string; choices: NotifyChoice[] }> {
  if (card.questions?.length) return card.questions;
  return card.choices?.length ? [{ title: card.title, choices: card.choices }] : [];
}

/** Absolute paths in the text that no link opens. */
export function unlinkedPaths(text: string, links: NotifyLink[] | undefined): string[] {
  const linked = new Set((links ?? []).flatMap(link => ('path' in link ? [link.path, link.path.replace(/#.*$/u, '')] : [])));
  const found = [...text.matchAll(ABSOLUTE_PATH)].map(match => match[1].replace(/[.,;:]+$/u, ''));
  return [...new Set(found)].filter(found => !linked.has(found) && !linked.has(found.replace(/#.*$/u, '')));
}

/** The warning for a card with no HTML page explaining it (no Explainer page, no linked .html). */
export const EXPLAINER_WARNING = 'No HTML page explains this decision: link the plan, design or page that does, or give the card an Explainer page, an .html written for the person (a worker\'s --summary-file, or summary in needs_you). `runpane docs read --doc docs/approval-page.html` prints an example to copy.';

/** How a card opens the place to sign in, for the refusal and the warning. */
const SIGN_IN_LINK_FORMS = 'Link the page in --links as {"label":"Open App Store Connect","url":"https://…"}, or the tab that waits for the sign-in as {"label":"…","panel":"<panel-id>"} (a terminal running the login command is one); runpane report takes that tab as --act-in <panel-id>.';

/** The refusal, if the card breaks the contract outright, and a warning for each softer miss. */
export function checkCard(card: CardFields): CardCheck {
  const title = card.title;
  const titleLength = length(title);
  if (/[\r\n]/u.test(title)) {
    return { refusal: {
      code: 'ERR_NOTIFY_TITLE',
      message: 'The title has a line break, so the card was not posted. A title is one line saying what you need.',
      next: 'Keep the first line as the title (--title, about 80 to 100 characters) and move the rest to the context (--context), the one- or two-sentence subtitle; put each question in questions or choices (--questions, --choices).',
    }, warnings: [] };
  }
  if (titleLength > CARD_TITLE_REFUSE) {
    return { refusal: {
      code: 'ERR_NOTIFY_TITLE',
      message: `The title is ${titleLength} characters, past the ${CARD_TITLE_REFUSE} a card takes, so it was not posted.`,
      next: 'Shorten the title (--title) to about 80 to 100 characters saying what you need, put why it matters in the context (--context, one or two sentences), each question in questions or choices (--questions, --choices), and files in links (--links).',
    }, warnings: [] };
  }
  for (const question of asked(card)) {
    const recommended = question.choices.filter(choice => choice.recommended);
    if (recommended.length > 1) {
      const where = card.questions?.length ? `"${question.title}"` : 'This card';
      return { refusal: {
        code: 'ERR_NOTIFY_RECOMMENDED',
        message: `${where} recommends ${recommended.length} options (${recommended.map(choice => choice.label).join(', ')}), so the card was not posted. A question recommends one.`,
        next: 'Mark only the option you would pick with "recommended": true, and say why in its detail.',
      }, warnings: [] };
    }
  }
  const signInTitle = opensSignIn(card) ? undefined : [title.replace(QN_PREFIX, ''), ...(card.questions ?? []).map(question => question.title)].find(text => SIGN_IN_ASK.test(text));
  if (signInTitle !== undefined) {
    return { refusal: {
      code: 'ERR_NOTIFY_SIGNIN_LINK',
      message: `The card asks the person to sign in ("${signInTitle.trim()}") but opens nowhere to do it, so it was not posted.`,
      next: `${SIGN_IN_LINK_FORMS} If the card is about signing in rather than asking for it, write "sign-in".`,
    }, warnings: [] };
  }

  const warnings: string[] = [];
  if (!opensSignIn(card) && SIGN_IN_ASK.test(card.context ?? '')) warnings.push(`The subtitle asks the person to sign in, but the card opens nowhere to do it. ${SIGN_IN_LINK_FORMS}`);
  if (titleLength > CARD_TITLE_WARN) warnings.push(`The title is ${titleLength} characters; aim for 80 to 100 and move detail into --context.`);
  const context = card.context?.trim() ?? '';
  if (!context) warnings.push('No subtitle: add --context with one or two sentences on why it matters.');
  else if (length(context) > CARD_SUBTITLE_WARN) warnings.push(`The subtitle is ${length(context)} characters; keep --context to one or two sentences (up to ${CARD_SUBTITLE_WARN}) and link an Explainer page for the rest.`);
  const questions = asked(card);
  if (questions.some(question => !question.choices.some(choice => choice.recommended))) warnings.push('No option is recommended: mark the one you would pick with "recommended": true.');
  if (questions.some(question => question.choices.length > CARD_OPTIONS_WARN)) warnings.push(`A question has more than ${CARD_OPTIONS_WARN} options; offer 2 to ${CARD_OPTIONS_WARN}.`);
  if (questions.some(question => question.choices.some(choice => !choice.detail?.trim()))) warnings.push('Some options have no consequence: give each a "detail" saying what happens if it is picked.');
  const titleIds = bareIds(title.replace(QN_PREFIX, ''));
  if (titleIds.length) warnings.push(`The title names ${titleIds.join(', ')} only by id: say what each is beside it ("F-8 (the login timeout)") or name it instead, for a reader who never saw the Session.`);
  const optionIds = [...new Set(questions.flatMap(question => [
    ...(card.questions?.length ? bareIds(question.title.replace(QN_PREFIX, '')) : []),
    ...question.choices.flatMap(choice => [...bareIds(choice.label), ...bareIds(choice.detail ?? '')]),
  ]))];
  if (optionIds.length) warnings.push(`Some options name ${optionIds.join(', ')} only by id: say what each is beside it, or name it instead, for a reader who never saw the Session.`);
  if (!htmlPagePath(card.summaryPage) && !(card.links ?? []).some(isHtmlPage)) warnings.push(EXPLAINER_WARNING);
  const agentFacing = agentFacingLinks(card.links);
  if (agentFacing.length) warnings.push(`The card's links are ${agentFacing.length === card.links?.length ? 'all' : 'mostly'} files written for agents (${agentFacing.join(', ')}): attach what the person reviews (PRs, HTML pages, mock-ups, screenshots), and leave briefs, status files, logs and findings notes off unless this decision needs one.`);
  return { warnings };
}

/** The card's warnings; throws its refusal as a PaneError with a code and next step. */
export function assertCard(card: CardFields): string[] {
  const { refusal, warnings } = checkCard(card);
  if (refusal) throw new PaneError(refusal.code, refusal.message, refusal.next);
  return warnings;
}

/** A card's links and context once its links fit. */
export interface FittedLinks {
  links: NotifyLink[];
  context?: string;
}

/**
 * The links a card shows (the first NOTIFY_LINKS_MAX) and its context, which names the rest on a
 * last line, so a link with no room is never dropped unseen.
 */
export function fitLinks(links: NotifyLink[], context: string | undefined): FittedLinks {
  if (links.length <= NOTIFY_LINKS_MAX) return { links, context };
  const more = `More links: ${links.slice(NOTIFY_LINKS_MAX).map(link => link.label).join(', ')}`;
  return { links: links.slice(0, NOTIFY_LINKS_MAX), context: context?.trim() ? `${context.trimEnd()}\n\n${more}` : more };
}
