import { PaneError } from '../../../../shared/paneError';
import {
  COMPACT_BUTTONS_MAX,
  COMPACT_HEADLINE_MAX,
  COMPACT_SHORT_MAX,
  COMPACT_SUBHEAD_MAX,
  compactLength,
  compactText,
  type CompactCard,
} from '../../../../shared/approvalCompact';
import type { NotifyChoice } from '../../../../shared/types/notify';

/**
 * The checks on a card's small text (D-28, the compact-copy plan's S-4, S-8, S-9): a headline,
 * subhead or button word past its limit, empty or with a line break is refused, as is a word that
 * would answer for the wrong choice; the softer misses are warnings. A card without any of them is
 * never refused: Pane cuts the text down instead. Kept apart from cardCheck.ts so the title rules
 * and these change independently.
 */

/** The card's choices grouped by the question they answer. */
function choiceGroups(card: CompactCard): Array<{ where: string; choices: NotifyChoice[] }> {
  if (card.questions?.length) return card.questions.map((question, index) => ({ where: `questions[${index}].choices`, choices: question.choices }));
  return card.choices?.length ? [{ where: 'choices', choices: card.choices }] : [];
}

function refuse(message: string, next: string): PaneError {
  return new PaneError('ERR_NOTIFY_COMPACT', `${message} Nothing was shown to the person.`, next);
}

/** A field that is empty, has a line break or runs past `max`: the refusal that names it, its length, the limit and the fix. */
function checkField(field: string, flag: string, text: string, max: number): void {
  const length = compactLength(text);
  if (!text.trim()) throw refuse(`${field} is empty.`, `Give ${flag} one line of up to ${max} characters, or leave it out and Pane cuts one down from the card.`);
  if (/[\r\n]/u.test(text)) throw refuse(`${field} has a line break; it is one line.`, `Give ${flag} one line of up to ${max} characters.`);
  if (length > max) throw refuse(`${field} is ${length} characters, past the ${max} it takes.`, `Shorten ${flag} to ${max} characters or fewer; the card's title and context keep the detail.`);
}

/** Throws the refusal for the card's small text, if it breaks a limit or a word would answer for the wrong choice. */
export function assertCompact(card: CompactCard): void {
  if (card.compact?.headline !== undefined) checkField('The headline', '--headline (compact.headline)', card.compact.headline, COMPACT_HEADLINE_MAX);
  if (card.compact?.subhead !== undefined) checkField('The subhead', '--subhead (compact.subhead)', card.compact.subhead, COMPACT_SUBHEAD_MAX);
  for (const group of choiceGroups(card)) {
    group.choices.forEach((choice, index) => {
      if (choice.short === undefined) return;
      checkField(`The button word of ${group.where}[${index}] ("${choice.label}")`, `its "short"`, choice.short, COMPACT_SHORT_MAX);
    });
    group.choices.forEach((choice, index) => {
      const word = choice.short?.trim();
      if (!word) return;
      const twin = group.choices.findIndex((other, at) => at !== index && (other.short?.trim() === word || other.label === word));
      if (twin < 0) return;
      const other = group.choices[twin];
      const clash = other.label === word ? `is the label of "${other.label}"` : `is also the word of "${other.label}"`;
      throw refuse(
        `The button word "${word}" of "${choice.label}" ${clash}, so a phone's button could answer for the wrong choice.`,
        `Give each choice of ${group.where} its own "short", different from every other choice's word and label.`,
      );
    });
  }
}

/** Q-numbers, #123, commit hashes and file paths: what a person on a phone can't use in a headline or subhead. */
const IDS: Array<{ pattern: RegExp; what: string }> = [
  { pattern: /\b[A-Z]-\d+\b/gu, what: 'a Q-number' },
  { pattern: /#\d+\b/gu, what: 'a #number' },
  { pattern: /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gu, what: 'a commit hash' },
  { pattern: /(?:^|\s)((?:~\/|\.{1,2}\/|\/(?!\/)|[A-Za-z]:[\\/])\S+|[\w.-]+\/[\w./-]*\.\w{1,10})(?=$|[\s,.;:!?])/gu, what: 'a file path' },
];

function idsIn(text: string): string[] {
  return IDS.flatMap(({ pattern, what }) => [...text.matchAll(pattern)].map(match => `${what} (${(match[1] ?? match[0]).trim()})`));
}

/** Lower case, letters and digits only: how "the title's first words" are compared. */
function words(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Whether a card shows its choices as buttons on a phone alert: one question of 1 to 3 choices. */
function getsButtons(card: CompactCard): boolean {
  return !card.questions?.length && (card.choices?.length ?? 0) > 0 && (card.choices?.length ?? 0) <= COMPACT_BUTTONS_MAX;
}

/** The warnings on a card's small text; `asks` is false for an --update, which never warns about a missing headline. */
export function compactWarnings(card: CompactCard, options: { asks?: boolean } = {}): string[] {
  const warnings: string[] = [];
  const small = compactText(card);
  const headline = card.compact?.headline?.trim();
  if (!headline && options.asks !== false) {
    warnings.push(`No headline: phones, widgets and the Watch show "${small.headline.text}", cut down from the title. Add --headline (up to ${COMPACT_HEADLINE_MAX} characters, starting with the verb) and --subhead (up to ${COMPACT_SUBHEAD_MAX}).`);
  }
  for (const [field, flag, text] of [['headline', '--headline', headline], ['subhead', '--subhead', card.compact?.subhead?.trim()]] as const) {
    if (!text) continue;
    const ids = idsIn(text);
    if (ids.length) warnings.push(`The ${field} has ${ids.join(', ')}, which a person can't use on a phone. Say what it is in words in ${flag}; the title keeps the reference.`);
  }
  if (headline) {
    const withoutQn = (text: string) => text.replace(/^\s*Q-\d+\s*[:·.–—-]?\s*/u, '');
    const title = words(withoutQn(card.title));
    const head = words(withoutQn(headline));
    if (head && title.startsWith(head) && title !== head) warnings.push('The headline is only the title\'s first words. Write --headline as what you need, starting with the verb, in up to 40 characters.');
  }
  if (getsButtons(card)) {
    const long = (card.choices ?? []).flatMap((choice, index) => (choice.short === undefined && compactLength(choice.label) > COMPACT_SHORT_MAX ? [`"${choice.label}" shows as "${small.words[index]?.text}"`] : []));
    if (long.length) warnings.push(`Phone buttons take up to ${COMPACT_SHORT_MAX} characters: ${long.join(', ')}. Give each long choice a "short" word.`);
  }
  return warnings;
}

/**
 * An --update that changes the title and keeps the headline (S-9): the headline stays, and the
 * asker is told, since a stale headline would mislead on the phone.
 */
export function staleHeadlineWarning(before: CompactCard, after: CompactCard, givenHeadline: boolean): string[] {
  const kept = before.compact?.headline?.trim();
  if (!kept || givenHeadline || before.title === after.title) return [];
  return [`The title changed but the headline did not: phones still show "${kept}". Pass --headline with the new version if it no longer fits.`];
}
