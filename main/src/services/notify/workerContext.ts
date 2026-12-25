import fs from 'fs';
import path from 'path';
import { boundary, decodeOptionalBoundary, type BoundarySchema, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { NOTIFY_LINK_LABEL_MAX, NOTIFY_QUESTIONS_MAX, tabLink, type NotifyChoice, type NotifyCompact, type NotifyLink, type NotifySubQuestion } from '../../../../shared/types/notify';
import type { TerminalAgentReport } from '../../../../shared/types/panels';
import { PaneError } from '../../../../shared/paneError';
import { admitCard, type AdmittedCard } from './cardAdmit';
import { fitLinks } from './cardCheck';
import { checkedFileTabLinks, keptFileTabLinks } from './tabLinks';
import { assertCompact, compactWarnings } from './compactCheck';

/** The longest context a card carries; cards clamp it to a few lines with Show more. */
const MAX_CONTEXT = 2_000;
/** An options card takes 1 to 9 choices. */
const MAX_CHOICES = 9;
/** How Pane's journal marks a summary it cut short. */
const TRUNCATION_MARKER = '[summary truncated]';
/** How much of a worker's status file a card reads when its report summary was cut short. */
const MAX_STATUS_FILE = 256 * 1024;
const RECOMMENDED = /\s*\((recommended)\)\s*$/iu;

/** An option written as an object, which can carry its button word, whether it needs the person's words, and its picture. */
const optionObjectSchema = boundary.object({
  label: boundary.string,
  short: boundary.optional(boundary.string),
  detail: boundary.optional(boundary.string),
  recommended: boundary.optional(boundary.boolean),
  needsText: boundary.optional(boundary.boolean),
  image: boundary.optional(boundary.string),
});
/** One needs_you option, as Pane reads it. */
interface NeedsYouOption {
  label: string;
  short?: string;
  detail?: string;
  recommended?: boolean;
  needsText?: boolean;
  image?: string;
}
/** An option: its label (with "(recommended)" on the one to pick), read as `{ label }`, or the object form. */
const optionSchema: BoundarySchema<NeedsYouOption> = {
  decode: (current) => {
    const label = decodeOptionalBoundary(current.value, boundary.string);
    return label !== undefined ? { label } : optionObjectSchema.decode(current);
  },
};
const questionSchema = boundary.object({
  q: boundary.optional(boundary.string),
  why: boundary.optional(boundary.string),
  options: boundary.optional(boundary.array(optionSchema)),
});
const needsYouSchema = boundary.object({
  title: boundary.optional(boundary.string),
  /** The card's small text (D-28): headline and subhead, as notify takes them. */
  compact: boundary.optional(boundary.object({ headline: boundary.optional(boundary.string), subhead: boundary.optional(boundary.string) })),
  why: boundary.optional(boundary.string),
  questions: boundary.optional(boundary.array(questionSchema)),
  files: boundary.optional(boundary.array(boundary.string)),
  summary: boundary.optional(boundary.string),
});

type NeedsYou = NonNullable<ReturnType<typeof needsYouSchema.decode>>;

/** What a card shows from a status file or a `needs_you` block, in place of its raw JSON. */
export interface StatusCard {
  context?: string;
  choices?: NotifyChoice[];
  /** Several questions, each with its own buttons, when every one has options to press. */
  questions?: NotifySubQuestion[];
  /** The context with those questions written out, for a card that can't show their buttons. */
  questionsContext?: string;
  links?: NotifyLink[];
  /** The asker's own Explainer page (`summary` in needs_you), as written: maybe relative. */
  summaryPage?: string;
  /** needs_you.compact: the card's headline and subhead. */
  compact?: NotifyCompact;
}

function cut(text: string): string {
  if (text.length <= MAX_CONTEXT) return text;
  const head = text.slice(0, MAX_CONTEXT);
  const space = head.lastIndexOf(' ');
  return `${(space > MAX_CONTEXT * 0.8 ? head.slice(0, space) : head).trimEnd()}…`;
}

function parse(text: string): JsonValue | undefined {
  try {
    // SAFETY: JSON.parse yields a JSON value, which the decoders check.
    return JSON.parse(text) as JsonValue;
  } catch {
    return undefined;
  }
}

/** The JSON object that starts at `start`, read to its closing brace, or undefined when it was cut short. */
function objectAt(text: string, start: number): JsonValue | undefined {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) return parse(text.slice(start, index + 1));
    }
  }
  return undefined;
}

/**
 * The named field's value from JSON that may be cut short: an object read to its closing brace, or
 * a string. Undefined when it isn't there whole.
 */
function fieldOf(text: string, key: string): JsonValue | undefined {
  const match = new RegExp(`"${key}"\\s*:\\s*(\\{|"(?:[^"\\\\]|\\\\.)*")`, 'u').exec(text);
  if (!match) return undefined;
  return match[1] === '{' ? objectAt(text, match.index + match[0].length - 1) : parse(match[1]);
}

function needsYouOf(json: JsonValue | undefined, text: string): NeedsYou | undefined {
  if (json === undefined) {
    const nested = fieldOf(text, 'needs_you');
    // A bare needs_you block cut short has no whole question to show: it gets a plain line.
    return nested === undefined ? undefined : decodeOptionalBoundary(nested, needsYouSchema) ?? undefined;
  }
  const root = decodeOptionalBoundary(json, boundary.jsonObject);
  if (!root) return undefined;
  const nested = root.needs_you;
  if (nested !== undefined) return nested === null ? undefined : decodeOptionalBoundary(nested, needsYouSchema) ?? undefined;
  return Array.isArray(root.questions) ? decodeOptionalBoundary(root, needsYouSchema) ?? undefined : undefined;
}

function plainLine(json: JsonValue | undefined, text: string): string | undefined {
  const root = json === undefined ? undefined : decodeOptionalBoundary(json, boundary.jsonObject);
  if (json !== undefined && !root) return undefined;
  // Each field on its own, so one that isn't a string doesn't hide the others.
  return ['summary', 'step', 'title']
    .map(key => decodeOptionalBoundary(root ? root[key] : fieldOf(text, key), boundary.string)?.trim())
    .find(Boolean);
}

function sameText(a: string, b: string): boolean {
  const norm = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return norm(b).includes(norm(a));
}

/** An option's label as written, "(recommended)" included. */
function optionText(option: NeedsYouOption): string {
  return option.label;
}

function choicesOf(options: NeedsYouOption[]): NotifyChoice[] | undefined {
  const choices: NotifyChoice[] = [];
  for (const option of options) {
    const text = optionText(option);
    const recommended = RECOMMENDED.test(text) || option.recommended === true;
    const label = text.replace(RECOMMENDED, '').trim();
    if (!label || choices.some(choice => choice.label === label)) continue;
    const choice: NotifyChoice = recommended ? { label, recommended: true } : { label };
    if (option.detail?.trim()) choice.detail = option.detail.trim();
    if (option.short !== undefined) choice.short = option.short;
    if (option.needsText) choice.needsText = true;
    if (option.image !== undefined) choice.image = option.image;
    choices.push(choice);
  }
  return choices.length > 0 && choices.length <= MAX_CHOICES ? choices : undefined;
}

function linkOf(file: string): NotifyLink | undefined {
  const target = file.trim();
  if (!target) return undefined;
  // A tab, written as the pane:// link `runpane links create --pane <id> --panel <id>` prints (#1975).
  // Unchecked here, and never a file: tabLinks.ts checks it as --links are, and refuses one with no panel.
  if (/^pane:/iu.test(target)) {
    const query = new URLSearchParams(target.includes('?') ? target.slice(target.indexOf('?') + 1) : '');
    return { label: '', panel: query.get('panel') ?? '', pane: query.get('pane') ?? '', url: target };
  }
  if (/^https?:\/\/\S+$/iu.test(target)) {
    const label = target.replace(/^https?:\/\//iu, '').replace(/\/$/u, '');
    return { label: label.slice(0, 80), url: target };
  }
  const label = path.basename(target.replace(/#.*$/u, '')) || target;
  return { label: label.slice(0, 80), path: target };
}

function listed(questions: NonNullable<NeedsYou['questions']>): string {
  const list = questions.map((question, index) => `${index + 1}. ${question.q?.trim() ?? ''}${question.options?.length ? ` (${question.options.map(optionText).join(' / ')})` : ''}`.trimEnd());
  const whys = questions.map(question => question.why?.trim()).filter((why): why is string => Boolean(why));
  return [...list, ...whys].join('\n');
}

function cardOf(needsYou: NeedsYou, title: string): StatusCard {
  const questions = (needsYou.questions ?? []).filter(question => question.q?.trim() || question.options?.length);
  const parts: string[] = [];
  const card: StatusCard = {};
  if (questions.length === 1) {
    const [question] = questions;
    const ask = question.q?.trim();
    if (ask && !sameText(ask, title)) parts.push(ask);
    if (question.why?.trim()) parts.push(question.why.trim());
    const choices = question.options ? choicesOf(question.options) : undefined;
    if (choices) card.choices = choices;
  } else if (questions.length > 1 && questions.length <= NOTIFY_QUESTIONS_MAX && questions.every(question => question.q?.trim() && question.options?.length)) {
    // Each question gets its own buttons; the needs_you `why` below is the card's subtitle.
    const subQuestions = questions.map(question => {
      const choices = choicesOf(question.options ?? []);
      if (!choices) return undefined;
      const why = question.why?.trim();
      const sub: NotifySubQuestion = { title: question.q?.trim() ?? '', choices };
      if (why) sub.why = why;
      return sub;
    });
    if (subQuestions.every((sub): sub is NotifySubQuestion => sub !== undefined)) {
      card.questions = subQuestions;
      card.questionsContext = cut([listed(questions), needsYou.why?.trim()].filter(Boolean).join('\n\n'));
    } else parts.push(listed(questions));
  } else if (questions.length > 1) {
    // Some question has nothing to press: they are listed, and answered in words.
    parts.push(listed(questions));
  } else if (needsYou.title?.trim() && !sameText(needsYou.title.trim(), title)) {
    parts.push(needsYou.title.trim());
  }
  if (needsYou.why?.trim() && !parts.includes(needsYou.why.trim())) parts.push(needsYou.why.trim());
  if (parts.length) card.context = cut(parts.join('\n\n'));
  const links = (needsYou.files ?? []).map(linkOf).filter((link): link is NotifyLink => link !== undefined);
  if (links.length) card.links = links;
  if (needsYou.summary?.trim() && /\.html?(#.*)?$/iu.test(needsYou.summary.trim())) card.summaryPage = needsYou.summary.trim();
  const compact = needsYou.compact;
  if (compact && (compact.headline !== undefined || compact.subhead !== undefined)) card.compact = compact;
  return card;
}

/** Whether a needs_you gives its card anything besides the question; if not, a line of the status file stands in. */
function fillsCard(card: StatusCard): boolean {
  return Boolean(card.context || card.choices || card.questions || card.links || card.summaryPage || card.compact);
}

/**
 * A card's content from text that is a status file or a `needs_you` block, sent as JSON (often
 * cut short by the journal): the question and why as context, its options as choices, its files
 * as links. JSON it doesn't recognize gives one plain line (summary, step or title) or nothing,
 * never the raw text. Undefined when the text isn't JSON (prose starting with a bracket included),
 * so prose stays as written.
 */
export function statusCard(text: string, title: string): StatusCard | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  const body = trimmed.endsWith(TRUNCATION_MARKER) ? trimmed.slice(0, -TRUNCATION_MARKER.length).trimEnd() : trimmed;
  const json = parse(body);
  // Prose can start with a bracket ("[WIP] …", a Markdown link): only JSON, or JSON the journal
  // cut short (its marker, or a key right after the opening bracket), is read as JSON.
  if (json === undefined && body === trimmed && !/^[{[]\s*"/u.test(body)) return undefined;
  const needsYou = needsYouOf(json, body);
  if (needsYou) {
    const card = cardOf(needsYou, title);
    if (fillsCard(card)) return card;
  }
  const line = plainLine(json, body);
  return line ? { context: cut(line) } : {};
}

/**
 * A worker's question card, from its report summary. A report sent with `--summary-file` carries
 * the whole status file, which already opens beside the card as the worker's status link; from it
 * the card takes the `needs_you` question, choices and files. Prose stays as written, capped.
 */
export function workerReportCard(summary: string | undefined, question: string): StatusCard {
  const text = summary?.trim();
  if (!text) return {};
  return statusCard(text, question) ?? { context: cut(text) };
}

/**
 * All that a report's card asks the person, and the to-do, PR and commit it is about, as one string
 * to compare with another report's: spaces and letter case don't count, every other change does. Undefined when the report asks nothing, or
 * its page, prose or status file was cut short, so what the card shows can't be known. A whole
 * needs_you that fills the card is enough, wherever the rest was cut.
 */
export function askedText({ question, choices, questions, compact, actIn, summary, summaryTruncated, summaryPath, todo, pr, head }: TerminalAgentReport): string | undefined {
  if (!question?.trim()) return undefined;
  const text = summary?.trim() ?? '';
  // The whole needs_you, not the card made from it, which caps long text and drops a repeated question.
  const needsYou = /^[{[]/u.test(text) ? needsYouOf(parse(text), text) : undefined;
  if (summaryTruncated && !(needsYou && fillsCard(cardOf(needsYou, question)))) return undefined;
  const asked = { question, choices, questions, compact, actIn, summaryPath, todo, pr, head, needsYou, shown: (statusCard(text, question) ?? { context: text }).context };
  return JSON.stringify(asked, (_key, value: JsonValue | undefined) => decodeOptionalBoundary(value, boundary.string)?.replace(/\s+/gu, ' ').trim().toLowerCase() ?? value);
}

/**
 * This machine's status file, read whole up to MAX_STATUS_FILE, in place of a report summary the
 * journal cut short (it keeps 2,000 characters, and a long needs_you runs past that). Only a regular
 * file holding JSON counts: a pipe, a device or prose leaves the summary as it is.
 */
function statusFileText(summaryPath: string): { text: string; overLimit: boolean } | undefined {
  let fd: number | undefined;
  try {
    // Non-blocking, so a FIFO can't hang the main process before fstat turns it away.
    fd = fs.openSync(summaryPath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return undefined;
    const buffer = Buffer.alloc(Math.min(stat.size, MAX_STATUS_FILE));
    const text = buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, buffer.length, 0)).replace(/^\uFEFF/u, '');
    return text.trimStart().startsWith('{') ? { text, overLimit: stat.size > MAX_STATUS_FILE } : undefined;
  } catch {
    // Moved or deleted since the report: the summary is what is left.
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * A question whose text ends with its options in brackets, "(A / B)" or "(A (recommended) / B)".
 * Each option may hold one bracketed note; a slash needs a space either side, so "(iOS/Android)" is prose.
 * A unit such as "(requests / second)" matches too: telling it from "(Yes / No)" would take a parser
 * for meaning, so the refusal names the rewording instead of guessing.
 */
const PACKED_OPTIONS = /\((?:[^()]|\([^()]*\))*?\s\/\s(?:[^()]|\([^()]*\))*\)\s*[.?!]?\s*$/u;

function packedOptionsError(question: string): PaneError {
  const list = PACKED_OPTIONS.exec(question)?.[0].trim() ?? '';
  return new PaneError(
    'ERR_REPORT_PACKED_OPTIONS',
    `The question ends with its options in brackets, ${list}, but the report gives no buttons for them, so the person would get a card with nothing to press. Nothing was shown to the person.`,
    'Give the options as buttons: runpane report --state blocked --question \'Q-3: Use the invoice id?\' '
      + '--choices \'[{"label":"Invoice id","recommended":true},{"label":"Invoice number"}]\' (or --questions for several), '
      + 'or pass your status file as --summary-file with the options in needs_you.questions[].options. Drop the bracketed list from --question. '
      + 'If the question asks for a value rather than a choice, word the unit as prose ("in requests per second") or drop the spaces around the slash ("(requests/second)").',
  );
}

/** A blocked report's own buttons, `--choices` or `--questions`, come before a status file's needs_you. */
export interface WorkerCardOptions {
  /** Keep a card that fails the check as it was sent, for reports recorded before the check existed. */
  quietly?: boolean;
  /** The report's --summary-file. */
  summaryPath?: string;
  /** Read summaryPath in place of the summary: this machine's own report, which was cut short. */
  readStatusFile?: boolean;
  /** The label of the status file's own link, listed first among the card's links. */
  statusLabel?: string;
  /** The report's own buttons, from --choices or --questions. */
  choices?: NotifyChoice[];
  questions?: NotifySubQuestion[];
  /** The report's own --headline and --subhead: each part given comes before needs_you.compact's. */
  compact?: NotifyCompact;
  /** The report's --act-in: the tab the person must act in, as the card's main action and first link. */
  actIn?: { pane: string; panel: string; label: string };
}

/** The main action's words for a tab titled `title`: "Open App Store Connect". */
export function actInLabel(title: string): string {
  const label = `Open ${title.trim()}`;
  return [...label].length > NOTIFY_LINK_LABEL_MAX ? `${[...label].slice(0, NOTIFY_LINK_LABEL_MAX - 1).join('')}…` : label;
}

/**
 * A worker's question card as Pane posts it: built from its report, tidied when the question is an
 * old paragraph, and checked. Its buttons are the report's `--choices` or `--questions`, else its
 * status file's needs_you options. Throws the check's refusal (a PaneError), and refuses a question
 * that packs its options into the text with no buttons for them; `quietly` keeps a card that fails
 * as it was sent instead, for reports recorded before the checks existed. Links past what a card
 * shows are named in its context.
 */
export function workerCard(summary: string | undefined, question: string, options: WorkerCardOptions = {}): StatusCard & { title: string; asSent?: AdmittedCard['asSent']; warnings: string[] } {
  const { summaryPath } = options;
  // An .html passed as --summary-file is the card's Explainer page, never its subtitle.
  const html = summaryPath !== undefined && /\.html?$/iu.test(summaryPath);
  const file = !html && summaryPath && options.readStatusFile ? statusFileText(summaryPath) : undefined;
  const card = html ? {} : workerReportCard(file?.text ?? summary, question);
  if (options.questions?.length) {
    card.questions = options.questions;
    delete card.choices;
  } else if (options.choices?.length) {
    card.choices = options.choices;
    delete card.questions;
  }
  if (!card.choices?.length && !card.questions?.length && PACKED_OPTIONS.test(question) && !options.quietly) {
    throw packedOptionsError(question);
  }
  const statusLink = summaryPath && options.statusLabel ? [{ label: options.statusLabel, path: summaryPath }] : [];
  const actIn = options.actIn ? [tabLink(actInLabel(options.actIn.label), options.actIn.pane, options.actIn.panel, true)] : [];
  const fileLinks = options.quietly ? keptFileTabLinks(card.links) : checkedFileTabLinks(card.links, 'needs_you.files');
  const fitted = fitLinks([...actIn, ...statusLink, ...(fileLinks ?? []).filter(link => !('path' in link) || link.path !== summaryPath)], card.context);
  const compact = options.compact || card.compact ? { ...card.compact, ...options.compact } : undefined;
  const summaryPage = html ? summaryPath : card.summaryPage;
  const fields = { title: question, context: fitted.context, choices: card.choices, questions: card.questions, links: fitted.links.length ? fitted.links : undefined, compact, summaryPage };
  const fileWarnings = file?.overLimit && !card.choices && !card.questions
    ? [`The status file is over ${MAX_STATUS_FILE / 1024} KB and Pane found no whole needs_you in its first ${MAX_STATUS_FILE / 1024} KB, so the card has no buttons or file links. Put needs_you near the top of the file, or shorten the file, and report again.`]
    : [];
  let admitted: AdmittedCard;
  try {
    assertCompact(fields);
    admitted = admitCard(fields);
  } catch (error) {
    if (!options.quietly) throw error;
    return { ...card, ...fields, summaryPage: card.summaryPage, warnings: fileWarnings };
  }
  const { title, context, choices, questions, links } = admitted.card;
  // A status file's options are plain labels, with no field for a consequence: that warning is no use to a worker.
  const warnings = [...fileWarnings, ...admitted.warnings.filter(warning => !warning.startsWith('Some options have no consequence')), ...compactWarnings({ ...admitted.card, compact })];
  const worker: StatusCard & { title: string; asSent?: AdmittedCard['asSent']; warnings: string[] } = { title, context, choices, questions, links, summaryPage: card.summaryPage, asSent: admitted.asSent, warnings };
  if (compact) worker.compact = compact;
  return worker;
}
