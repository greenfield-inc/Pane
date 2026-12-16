import type { NotifyChoice, NotifyCompact, NotifySubQuestion } from './types/notify';

/**
 * The small text of an approval (D-28): what a phone alert, a widget, the hold menu, the Watch and
 * the Live Activity show in place of the card's whole title, subtitle and choice labels. Each part
 * is the agent's (`compact.headline`, `compact.subhead`, a choice's `short`) when given, and
 * otherwise cut down from the card by the fixed rules below (the mockup's Option 3, unchanged).
 * The desktop and the phone both call `compactText`, so no surface shortens text by itself.
 */

/** A headline takes up to this many characters (code points, as titles are counted). */
export const COMPACT_HEADLINE_MAX = 40;
/** A subhead takes up to this many characters. */
export const COMPACT_SUBHEAD_MAX = 80;
/** A choice's button word takes up to this many characters. */
export const COMPACT_SHORT_MAX = 12;
/** A surface with this many buttons or fewer shows the words; past it, or for several questions, the Open label. */
export const COMPACT_BUTTONS_MAX = 3;

/** One part of the small text, and whose it is: the agent's, or cut down by Pane. */
export interface CompactPart {
  text: string;
  from: 'agent' | 'cut';
}

export interface CompactText {
  headline: CompactPart;
  /** Absent when the card has neither a subhead nor a subtitle. */
  subhead?: CompactPart;
  /** One button word per choice, in order; empty for a card without choices or with several questions. */
  words: CompactPart[];
  /** "Open · 3 choices" or "Open · 4 questions" for a card a two-button surface can't answer; null otherwise. */
  open: string | null;
}

/** The parts of a card the small text is made from. */
export interface CompactCard {
  title: string;
  context?: string;
  choices?: NotifyChoice[];
  questions?: NotifySubQuestion[];
  compact?: NotifyCompact;
}

/** Code points, as Pane counts a title. */
export function compactLength(text: string): number {
  return [...text].length;
}

/** The text cut at a word to `max` characters, with "…" when it was cut. */
export function cutAtWord(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  let cut = chars.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  if (space > max * 0.5) cut = cut.slice(0, space);
  // Escapes, not the characters: the widget extension's script is built to ASCII, and a regex keeps its characters.
  return `${cut.replace(/[\s,;:\u00b7.\u2013-]+$/u, '')}…`;
}

/** Without anything in brackets or #123, and with the spaces those left tidied. */
function tidy(text: string): string {
  // Each step reads the text once: no bracket is looked for past the last ")", and a run of spaces
  // is tried only from its start. A subtitle can be any length.
  const brackets = text.lastIndexOf(')') + 1;
  return (text.slice(0, brackets).replace(/\([^)]*\)/gu, '') + text.slice(brackets))
    .replace(/#\d+/gu, '')
    .replace(/(?<!\s)\s+([?:,.])/gu, '$1')
    .replace(/\s{2,}/gu, ' ')
    .trim();
}

/**
 * The cut-down headline: no leading Q-number, nothing in brackets, no #123; the clause that ends at
 * the first "?" when the title asks a question, else what comes before the first colon or " so ";
 * cut at a word to 40 characters.
 */
export function cutHeadline(title: string): string {
  let text = tidy(title.replace(/^\s*Q-\d+\s*[:\u00b7.\u2013\u2014-]?\s*/u, ''));
  const question = text.indexOf('?');
  if (question >= 0) {
    text = text.slice(0, question + 1);
    const colon = text.lastIndexOf(': ');
    if (colon >= 0) text = text.slice(colon + 2);
  } else if (text.includes(': ')) {
    text = text.slice(0, text.indexOf(': '));
  } else if (text.includes(' so ')) {
    text = text.slice(0, text.indexOf(' so '));
  }
  text = text.trim();
  // A title that is only a Q-number or brackets leaves nothing: its own words, cut.
  if (!text) return cutAtWord(title.trim().replace(/\s+/gu, ' '), COMPACT_HEADLINE_MAX);
  return cutAtWord(text.charAt(0).toUpperCase() + text.slice(1), COMPACT_HEADLINE_MAX);
}

/** The cut-down subhead: the subtitle's first sentence (of its first line), cut at a word to 80. Undefined without a subtitle. */
export function cutSubhead(context: string | undefined): string | undefined {
  const line = context?.split(/\r\n?|\n/u).map(part => part.trim()).find(Boolean);
  if (!line) return undefined;
  const sentence = tidy(line).split(/(?<=[.?!])\s/u)[0]?.trim();
  return sentence ? cutAtWord(sentence, COMPACT_SUBHEAD_MAX) : undefined;
}

/** The cut-down button word: the label without #123 and brackets, cut at a comma, then at a word to 12. */
export function cutShort(label: string): string {
  const text = tidy(label).split(',')[0].trim() || label.trim();
  if (compactLength(text) <= COMPACT_SHORT_MAX) return text;
  const words = text.split(' ');
  let short = words[0];
  for (let index = 1; index < words.length && compactLength(`${short} ${words[index]}`) <= COMPACT_SHORT_MAX; index += 1) short += ` ${words[index]}`;
  return [...short].slice(0, COMPACT_SHORT_MAX).join('');
}

/**
 * Each choice's button word: its `short`, else cut down. A cut-down word that would read as another
 * choice (the same word twice, or another choice's label) falls back to its own label, so a button
 * always names exactly one choice. Pane refuses a card whose own words do that (S-4).
 */
function wordsFor(choices: NotifyChoice[]): CompactPart[] {
  const words: CompactPart[] = choices.map(choice => (choice.short?.trim() ? { text: choice.short.trim(), from: 'agent' } : { text: cutShort(choice.label), from: 'cut' }));
  return words.map((word, index) => {
    if (word.from === 'agent') return word;
    const clash = words.some((other, at) => at !== index && other.text === word.text) || choices.some((choice, at) => at !== index && choice.label === word.text);
    return clash ? { text: choices[index].label, from: 'cut' } : word;
  });
}

/** The small text for any card: the agent's part where given, the cut-down text otherwise, part by part. */
export function compactText(card: CompactCard): CompactText {
  const headline = card.compact?.headline?.trim();
  const subhead = card.compact?.subhead?.trim();
  const cutSub = subhead ? undefined : cutSubhead(card.context);
  const text: CompactText = {
    headline: headline ? { text: headline, from: 'agent' } : { text: cutHeadline(card.title), from: 'cut' },
    words: [],
    open: null,
  };
  if (subhead) text.subhead = { text: subhead, from: 'agent' };
  else if (cutSub) text.subhead = { text: cutSub, from: 'cut' };
  if (card.questions?.length) {
    text.open = `Open · ${card.questions.length} questions`;
  } else if (card.choices?.length) {
    text.words = wordsFor(card.choices);
    // An option that needs words can't be answered by a button: the card is opened for it.
    if (card.choices.length > 2 || card.choices.some(choice => choice.needsText)) text.open = `Open · ${card.choices.length} choices`;
  }
  return text;
}

/**
 * The choice a button's text names: the text itself when it is a choice's label, else the label of
 * the choice whose button word it is (S-4). An old phone answers with the text on the button it
 * showed, so a short word must answer for its choice. Undefined when it names none.
 */
export function choiceForButton(card: CompactCard, text: string): string | undefined {
  const choices = card.choices ?? [];
  if (choices.some(choice => choice.label === text)) return text;
  const words = wordsFor(choices);
  const at = words.findIndex(word => word.text === text);
  return at >= 0 ? choices[at].label : undefined;
}

/**
 * `--update`: a reworded choice keeps its button word unless it gives a new one (S-9). A choice is
 * the one it rewords when its `was` (or else its label) is that choice's label.
 */
export function keepShorts(before: NotifyChoice[] | undefined, after: NotifyChoice[]): NotifyChoice[] {
  if (!before?.length) return after;
  return after.map((choice) => {
    if (choice.short !== undefined) return choice;
    const earlier = before.find(candidate => candidate.label === (choice.was ?? choice.label));
    return earlier?.short ? { ...choice, short: earlier.short } : choice;
  });
}
