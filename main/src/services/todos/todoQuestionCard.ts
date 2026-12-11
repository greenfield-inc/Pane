import type { NotifyChoice, NotifyLink, NotifySubQuestion, NotifySummarySection } from '../../../../shared/types/notify';
import type { TodoQuestionCard } from '../../../../shared/types/todos';
import { admitCard, type CardFiles } from '../notify/cardAdmit';
import { EXPLAINER_WARNING, type CardFields } from '../notify/cardCheck';
import { firstSentence } from '../notify/cardTidy';

/**
 * A to-do question as an approval card (T-147). Approvals are only for asking a person, so only the two
 * asks that reach the person make one: `todos comment --escalate` (the requester hands the question on)
 * and `todos ask` when the requester is the person or is gone. Both take notify's card fields (`--title`,
 * `--context`, `--choices`, `--questions`), checked by notify's own admitCard: the same refusals and the
 * same warnings. A `todos ask` to an agent requester is plain text in its tab and never becomes a card.
 * With no title, Pane writes a short one from the question, never the whole text: the question and the
 * escalation go in full on the Explainer instead.
 */

/** A generated title is cut to this, as the card contract asks (80 to 100 characters). */
const TITLE_MAX = 100;
/** A generated subtitle is cut to this, the card contract's one or two sentences. */
const SUBTITLE_MAX = 240;

export interface TodoQuestionInput {
  /** The question in words: the orchestrator's `todos ask` text. */
  question: string;
  /** The card fields whoever asks the person gave: the escalating requester, or the orchestrator asking the person. */
  card?: TodoQuestionCard;
  /** Set when the requester escalates: who, and their words. */
  escalation?: { by: string; text: string };
  /** The subtitle Pane uses when nobody gave one and there is no escalation (the requester is gone, say). */
  fallbackContext?: string;
  /** For tests: the disk admitCard checks named files on. */
  files?: CardFiles;
}

export interface TodoQuestionCardResult {
  title: string;
  context?: string;
  choices?: NotifyChoice[];
  questions?: NotifySubQuestion[];
  /** Files the card's text names, which admitCard links. */
  links?: NotifyLink[];
  summarySections: NotifySummarySection[];
  warnings: string[];
}

/** One line, single spaces. */
function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** The text cut to `max` code points: at its last sentence end when that keeps most of it, else at a word, with "…". */
export function clipText(text: string, max: number): string {
  const line = oneLine(text);
  const points = [...line];
  if (points.length <= max) return line;
  const room = points.slice(0, max - 1).join('');
  const sentence = /^(.*[.?!])\s/su.exec(room)?.[1];
  if (sentence && [...sentence].length >= max / 2) return sentence;
  const space = room.lastIndexOf(' ');
  return `${(space > max / 2 ? room.slice(0, space) : room).replace(/[\s,;:.-]+$/u, '')}…`;
}

/** A short title from a question: its first sentence, cut to a card title's length. */
export function shortTitle(question: string): string {
  const line = oneLine(question);
  return clipText(firstSentence(line)?.head ?? line, TITLE_MAX);
}

/** Whether the asker gave any card field. */
export function hasCardFields(card: TodoQuestionCard | undefined): boolean {
  return Boolean(card && (card.title?.trim() || card.context?.trim() || card.choices?.length || card.questions?.length));
}

/** Only the fields given, blank ones dropped; buttons are questions or choices, never both. */
function givenFields(given: TodoQuestionCard | undefined): TodoQuestionCard {
  const card: TodoQuestionCard = {};
  if (given?.title?.trim()) card.title = given.title;
  if (given?.context?.trim()) card.context = given.context;
  if (given?.questions?.length) card.questions = given.questions;
  else if (given?.choices?.length) card.choices = given.choices;
  return card;
}

/**
 * The card for a to-do question, checked as notify checks a card. Throws notify's refusal (a
 * PaneError: a title over 160 characters or with a line break, two recommended options) when
 * the asker gave fields; Pane's own title and subtitle always fit.
 */
export function todoQuestionCard(input: TodoQuestionInput): TodoQuestionCardResult {
  const { question, escalation } = input;
  const card = givenFields(input.card);
  const title = card.title ?? shortTitle(question);
  const summarySections: NotifySummarySection[] = [];
  // The question in full whenever the title doesn't already say all of it.
  if (oneLine(question) !== oneLine(title)) summarySections.push({ heading: 'The question', text: question.trim() });
  let context = card.context;
  if (escalation) {
    if (oneLine(escalation.text) !== oneLine(question)) summarySections.push({ heading: `Why ${escalation.by} couldn't settle it`, text: escalation.text.trim() });
    context ??= clipText(`${escalation.by} couldn't settle it: ${firstSentence(oneLine(escalation.text))?.head ?? escalation.text}`, SUBTITLE_MAX);
  } else if (context === undefined) {
    context = input.fallbackContext;
    if (context === undefined && card.title === undefined) {
      // The rest of the question after the title's sentence, when there is more.
      const rest = firstSentence(oneLine(question))?.rest;
      if (rest) context = clipText(rest, SUBTITLE_MAX);
    }
  }

  let fields: CardFields = { title, context, choices: card.choices, questions: card.questions };
  const warnings: string[] = [];
  if (hasCardFields(input.card)) {
    // The question in full is on Pane's own Explainer, so buttons without a subtitle still have their background.
    const admitted = admitCard(fields, { tidy: false, files: input.files, background: summarySections.length > 0 });
    // A to-do question can't carry links or an Explainer page (todos ask and --escalate take only
    // --title, --context and --choices or --questions), and Pane writes its Explainer from the full
    // text: the explainer warning would ask for something the asker can't give.
    warnings.push(...admitted.warnings.filter(warning => warning !== EXPLAINER_WARNING));
    fields = admitted.card;
  } else {
    warnings.push('No --title or options: Pane wrote a short title and put the full text in the Explainer. Pass --title, --context and --choices (as runpane notify takes them) so the person can decide from the card.');
  }
  const result: TodoQuestionCardResult = { title: fields.title, summarySections, warnings };
  if (fields.context?.trim()) result.context = fields.context;
  if (fields.choices?.length) result.choices = fields.choices;
  if (fields.questions?.length) result.questions = fields.questions;
  if (fields.links?.length) result.links = fields.links;
  return result;
}
