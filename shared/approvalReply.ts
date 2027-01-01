import type { NotifyAnswer, NotifyItem, NotifySubQuestion } from './types/notify';
import { boundary, decodeOptionalBoundary } from './validation/boundaryDecoder';

/**
 * A person's unsent reply to an approval, and the answer it makes. The desktop, the browser and
 * the phone share it, so a pick and the reply box's words send the same way on each.
 */

/** One approval's unsent reply. */
export interface ApprovalDraft {
  /** One label per question; '' where nothing is picked. */
  picks: string[];
  /** The reply box: a note, an answer of the person's own, or a question. */
  text: string;
  /** The phone's bookkeeping beside the reply box (what an open question's reply was typed for), by name. */
  words?: Record<string, string>;
  /** The card's version the picks were made on. */
  version?: number;
}

/** One box of a card: `reply`, or the phone's bookkeeping beside it. */
export type ReplyBoxName = string;

/** A reply left this long is for an approval that ended some other way. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

const storedSchema = boundary.object({
  picks: boundary.array(boundary.string),
  text: boundary.string,
  words: boundary.optional(boundary.record(boundary.string)),
  version: boundary.optional(boundary.number),
  at: boundary.number,
});

/** A draft as a device stores it. */
export function storedDraft(draft: ApprovalDraft, now = Date.now()): string {
  return JSON.stringify({ ...draft, at: now });
}

/** A stored draft; null for none, one that can't be read, or one left for a month. */
export function parseStoredDraft(value: string | null, now = Date.now()): ApprovalDraft | null {
  if (!value) return null;
  try {
    const stored = decodeOptionalBoundary(JSON.parse(value), storedSchema);
    if (!stored || now - stored.at > KEPT_MS) return null;
    const draft: ApprovalDraft = { picks: stored.picks, text: stored.text };
    if (stored.words) draft.words = stored.words;
    if (stored.version !== undefined) draft.version = stored.version;
    return draft;
  } catch {
    return null;
  }
}

export function isEmptyDraft(draft: ApprovalDraft): boolean {
  return !draft.text && !draft.picks.some(Boolean) && !Object.values(draft.words ?? {}).some(Boolean);
}

/** Nothing was picked or typed between `a` and `b`. */
export function sameDraft(a: ApprovalDraft, b: ApprovalDraft): boolean {
  return a.text === b.text && a.picks.join('\n') === b.picks.join('\n') && JSON.stringify(a.words ?? {}) === JSON.stringify(b.words ?? {});
}

/** What `box` holds. */
export function boxText(draft: ApprovalDraft, box: ReplyBoxName): string {
  return box === 'reply' ? draft.text : draft.words?.[box] ?? '';
}

export function withBoxText(draft: ApprovalDraft, box: ReplyBoxName, text: string): ApprovalDraft {
  return box === 'reply' ? { ...draft, text } : { ...draft, words: { ...draft.words, [box]: text } };
}

/** Dictated words, after what the box holds. */
export function withBoxWords(draft: ApprovalDraft, box: ReplyBoxName, words: string): ApprovalDraft {
  const before = boxText(draft, box).trimEnd();
  return withBoxText(draft, box, before ? `${before} ${words}` : words);
}

/** Picks `label` on question `at` of this version of the card; '' clears it. */
export function withPick(item: NotifyItem, draft: ApprovalDraft, at: number, label: string): ApprovalDraft {
  const picks = [...standingPicks(item, draft)];
  while (picks.length <= at) picks.push('');
  picks[at] = label;
  return { ...draft, picks, version: item.version ?? 1 };
}

type Asked = Pick<NotifyItem, 'ui' | 'title' | 'choices' | 'questions'>;
/** What decides the answer picks and words make. */
export type Answerable = Asked & Pick<NotifyItem, 'agentPrompt' | 'optionsOnly'>;

/** The questions an item asks: approve reads as Approve or Deny. */
export function questionsOf(item: Asked): NotifySubQuestion[] {
  if (item.questions?.length) return item.questions;
  if (item.ui === 'options' && item.choices?.length) return [{ title: item.title, choices: item.choices }];
  if (item.ui === 'approve') return [{ title: item.title, choices: [{ label: 'Approve' }, { label: 'Deny' }] }];
  return [];
}

/** The picks that stand on this version: a new version clears them, and keeps what was typed (D-653). */
export function standingPicks(item: NotifyItem, draft: ApprovalDraft): string[] {
  return draft.version === undefined || draft.version === (item.version ?? 1) ? draft.picks : [];
}

/**
 * The draft as it stands on this version of the card, on screens that take comments: the agent may
 * answer one by changing the card, and a pick stays unless its own option changed.
 */
export function carriedDraft(item: NotifyItem, draft: ApprovalDraft): ApprovalDraft {
  const version = item.version ?? 1;
  if (draft.version === undefined || draft.version === version) return draft;
  const before = item.versions?.find(old => old.version === draft.version);
  const asked = before ? questionsOf({ ui: item.ui, title: before.title, choices: before.choices, questions: before.questions }) : [];
  const picks = questionsOf(item).map((question, at) => {
    const named = asked.findIndex(old => old.title === question.title);
    const from = named === -1 ? at : named;
    const pick = draft.picks[from];
    const was = asked[from]?.choices.find(choice => choice.label === pick);
    const now = question.choices.find(choice => choice.label === pick);
    return was && now && was.detail === now.detail && was.image === now.image ? pick : '';
  });
  return { ...draft, picks, version };
}

/**
 * One pick with the words as its note, or the words as the answer: what an Override sends, and a
 * question that can't take a reply (a permission prompt, or one that takes only its options).
 */
export function notedAnswer(item: Answerable, picks: readonly string[], text = ''): NotifyAnswer | null {
  const note = text.trim();
  const [pick] = picks;
  if (!pick) return note && item.ui !== 'approve' && !item.agentPrompt && !item.optionsOnly ? { text: note } : null;
  if (item.ui === 'approve') return note ? { approved: pick === 'Approve', note } : { approved: pick === 'Approve' };
  return note ? { choice: pick, note } : { choice: pick };
}

/**
 * The answer picks and the reply box make, or null while nothing is picked or typed. Some questions of
 * several may stay unpicked: their asker reads them as not answered. Anything typed is a reply its asker reads.
 */
export function pickedAnswer(item: Answerable, picks: readonly string[], text = ''): NotifyAnswer | null {
  if (item.agentPrompt || (item.optionsOnly && !item.questions?.length)) return notedAnswer(item, picks, text);
  const questions = questionsOf(item);
  const all = questions.map((_, at) => picks[at] ?? '');
  const typed = item.optionsOnly ? '' : text.trim();
  if (typed) return { picks: all, text: typed };
  if (!all.some(Boolean)) return null;
  return { picks: all };
}

/** Two texts as one, losing neither. */
export function joined(first = '', second = ''): string {
  return first === second || !second.trim() ? first : !first.trim() ? second : `${first}\n${second}`;
}

/** "Send 2 of 3 answers" while picks alone leave some of several questions unanswered; null otherwise. */
export function partialSendLabel(item: NotifyItem, picks: readonly string[], text = ''): string | null {
  const answer = pickedAnswer(item, picks, text);
  if (!answer || !('picks' in answer) || answer.text) return null;
  const answered = answer.picks.filter(Boolean).length;
  return answered < answer.picks.length ? `Send ${answered} of ${answer.picks.length} answers` : null;
}

/** What Send sends now, for the line under it: “Ship it”, "2 of 3 answers and your comment". Null with nothing to send. */
export function sendingWords(item: NotifyItem, picks: readonly string[], text = ''): string | null {
  const questions = questionsOf(item);
  const picked = questions.flatMap((_, at) => picks[at] || []);
  const parts: string[] = [];
  if (questions.length === 1 && picked.length) parts.push(`“${picked[0]}”`);
  else if (picked.length && picked.length < questions.length) parts.push(`${picked.length} of ${questions.length} answers`);
  else if (picked.length) parts.push(picked.length === 2 ? 'both answers' : `all ${picked.length} answers`);
  if (text.trim() && !item.optionsOnly) parts.push(questions.length ? 'your comment' : 'your answer');
  return parts.join(' and ') || null;
}

/** Whether Send has something to send now: picks and the reply box make an answer while the question waits. */
export function canSendReply(item: NotifyItem, picks: readonly string[], text = ''): boolean {
  return item.state === 'waiting' && pickedAnswer(item, picks, text) !== null;
}
