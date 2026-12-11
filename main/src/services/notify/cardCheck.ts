import { PaneError } from '../../../../shared/paneError';
import { isTabLink, NOTIFY_LINKS_MAX, type NotifyChoice, type NotifyCompact, type NotifyLink, type NotifySubQuestion } from '../../../../shared/types/notify';

/**
 * The approval card contract (D-342.2, D-347): a title of about 80 to 100 characters on one line,
 * a subtitle (the context) of one or two sentences up to 240 characters, 2 to 4 options each with
 * a consequence and one recommended, and linked references. Pane refuses only the three clear
 * mistakes (a title over 160 characters or with a line break, two recommended options in one
 * question, and a bare card: buttons with no subtitle, no consequence on any option and no page)
 * and warns on the rest, bare ids included: an approval is read by someone who never saw
 * the Session. It warns too when no HTML page explains the decision (no Explainer page and no linked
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
}

interface CardRefusal {
  code: 'ERR_NOTIFY_TITLE' | 'ERR_NOTIFY_RECOMMENDED' | 'ERR_NOTIFY_BARE';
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

/** An HTML page: a plan, design or explainer the person can read. */
const HTML_PAGE = /\.html?$/iu;

/** Whether a link opens an HTML page, a local file or an http(s) page. */
function isHtmlPage(link: NotifyLink): boolean {
  if ('path' in link) return HTML_PAGE.test(link.path.replace(/#.*$/u, ''));
  if (isTabLink(link) || !('url' in link)) return false;
  try {
    return HTML_PAGE.test(new URL(link.url).pathname);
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

/** Code points, as the CLIs count them. */
function length(text: string): number {
  return [...text].length;
}

/** The questions a card asks, each with its choices: one for `choices`, several for `questions`. */
function asked(card: CardFields): Array<{ title: string; why?: string; choices: NotifyChoice[] }> {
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

/** What the check is told about a card beyond its fields. */
export interface CardCheckOptions {
  /** Only the fields an --update gives, with no stored card to read the rest from: it can't be called bare. */
  partial?: boolean;
  /** Pane shows this card's background itself, in its Explainer: a to-do question in full. */
  background?: boolean;
}

/** The refusal for a bare card: what the next one needs, in the asker's own flags. */
export const BARE_CARD_MESSAGE = 'The card has buttons but no subtitle, no consequence on any option and no page, so it was not posted: the person would have seen only the title and the labels, with nothing to decide from.';
const BARE_CARD_NEXT = 'Add --context: one or two sentences saying what this is about and why a decision is needed now. Give each option a "detail" saying what happens next if it is picked, and mark the one you would pick with "recommended": true. Any one of a subtitle, a consequence or an Explainer page posts the card; write all three for a reader who never saw the work.';

/**
 * A card with buttons and nothing to decide from (D-1, 2026-12-10): no subtitle, no question's
 * why, no consequence on any option and no page (no Explainer page, no linked .html).
 */
function isBare(card: CardFields): boolean {
  const questions = asked(card);
  if (!questions.length || card.context?.trim()) return false;
  if (questions.some(question => question.why?.trim() || question.choices.some(choice => choice.detail?.trim()))) return false;
  return !card.summaryPage?.trim() && !(card.links ?? []).some(isHtmlPage);
}

/** The refusal, if the card breaks the contract outright, and a warning for each softer miss. */
export function checkCard(card: CardFields, options: CardCheckOptions = {}): CardCheck {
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

  if (!options.partial && !options.background && isBare(card)) {
    return { refusal: { code: 'ERR_NOTIFY_BARE', message: BARE_CARD_MESSAGE, next: BARE_CARD_NEXT }, warnings: [] };
  }

  const warnings: string[] = [];
  if (titleLength > CARD_TITLE_WARN) warnings.push(`The title is ${titleLength} characters; aim for 80 to 100 and move detail into --context.`);
  const context = card.context?.trim() ?? '';
  if (!context) warnings.push('No subtitle: add --context with one or two sentences saying what this is about and why a decision is needed now, for a reader who never saw the work.');
  else if (length(context) > CARD_SUBTITLE_WARN) warnings.push(`The subtitle is ${length(context)} characters; keep --context to one or two sentences (up to ${CARD_SUBTITLE_WARN}) and link an Explainer page for the rest.`);
  const questions = asked(card);
  if (questions.some(question => !question.choices.some(choice => choice.recommended))) warnings.push('No option is recommended: mark the one you would pick with "recommended": true, and say why in its detail.');
  if (questions.some(question => question.choices.length > CARD_OPTIONS_WARN)) warnings.push(`A question has more than ${CARD_OPTIONS_WARN} options; offer 2 to ${CARD_OPTIONS_WARN}.`);
  if (questions.some(question => question.choices.some(choice => !choice.detail?.trim()))) warnings.push('Some options have no consequence: give each a "detail" saying what happens next if it is picked.');
  const titleIds = bareIds(title.replace(QN_PREFIX, ''));
  if (titleIds.length) warnings.push(`The title names ${titleIds.join(', ')} only by id: say what each is beside it ("F-8 (the login timeout)") or name it instead, for a reader who never saw the Session.`);
  const optionIds = [...new Set(questions.flatMap(question => [
    ...(card.questions?.length ? bareIds(question.title.replace(QN_PREFIX, '')) : []),
    ...question.choices.flatMap(choice => [...bareIds(choice.label), ...bareIds(choice.detail ?? '')]),
  ]))];
  if (optionIds.length) warnings.push(`Some options name ${optionIds.join(', ')} only by id: say what each is beside it, or name it instead, for a reader who never saw the Session.`);
  if (!card.summaryPage?.trim() && !(card.links ?? []).some(isHtmlPage)) warnings.push(EXPLAINER_WARNING);
  const agentFacing = agentFacingLinks(card.links);
  if (agentFacing.length) warnings.push(`The card's links are ${agentFacing.length === card.links?.length ? 'all' : 'mostly'} files written for agents (${agentFacing.join(', ')}): attach what the person reviews (PRs, HTML pages, mock-ups, screenshots), and leave briefs, status files, logs and findings notes off unless this decision needs one.`);
  return { warnings };
}

/** The card's warnings; throws its refusal as a PaneError with a code and next step. */
export function assertCard(card: CardFields, options: CardCheckOptions = {}): string[] {
  const { refusal, warnings } = checkCard(card, options);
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
