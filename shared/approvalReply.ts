import type { NotifyAnswer, NotifyItem, NotifyQuestionAnswer, NotifySubQuestion } from './types/notify';
import { boundary, decodeOptionalBoundary } from './validation/boundaryDecoder';

/**
 * A person's unsent reply to an approval, and the answer it makes. The desktop, the browser and
 * the phone share it, so an option that needs words opens a box and sends the same way on each.
 */

/** One approval's unsent reply. */
export interface ApprovalDraft {
  /** One label per question; '' where nothing is picked. */
  picks: string[];
  /** The reply box: a note, an answer of the person's own, or a question. */
  text: string;
  /** What was typed in an option's own box (`needsText`), by its `optionBox`: only that option ever shows or sends it. */
  words?: Record<string, string>;
  /** The card's version the picks were made on. */
  version?: number;
}

/** One box of a card: `reply`, or an option's own (`optionBox`). */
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

/** The questions an item asks: approve reads as Approve or Deny. */
export function questionsOf(item: Asked): NotifySubQuestion[] {
  if (item.questions?.length) return item.questions;
  if (item.ui === 'options' && item.choices?.length) return [{ title: item.title, choices: item.choices }];
  if (item.ui === 'approve') return [{ title: item.title, choices: [{ label: 'Approve' }, { label: 'Deny' }] }];
  return [];
}

/**
 * Whether picking `label` on question `at` opens a text box. A permission prompt and a question that
 * takes only its options have nowhere to send words, so nothing on them does.
 */
export function needsText(item: Asked & Pick<NotifyItem, 'agentPrompt' | 'optionsOnly'>, at: number, label: string | undefined): boolean {
  if (!label || item.agentPrompt || item.optionsOnly) return false;
  return questionsOf(item)[at]?.choices.find(choice => choice.label === label)?.needsText === true;
}

/**
 * The box `label` opens on question `at`. An option that reads differently after an update is another
 * one, with its own box; so is one under another of several questions. A card's own title can be reworded.
 */
export function optionBox(item: Asked, at: number, label: string): ReplyBoxName {
  const question = questionsOf(item)[at];
  const choice = question?.choices.find(candidate => candidate.label === label);
  return [at, item.questions?.length ? question?.title : '', label, choice?.detail ?? ''].join('\n');
}

/** Each pick's own words, '' where it has none. */
export function pickedWords(item: Asked, picks: readonly string[], draft: ApprovalDraft): string[] {
  return picks.map((pick, at) => (pick ? draft.words?.[optionBox(item, at, pick)] ?? '' : ''));
}

/** The boxes a card shows with these picks. */
export function shownBoxes(item: NotifyItem, picks: readonly string[]): ReplyBoxName[] {
  return ['reply', ...picks.flatMap((pick, at) => (needsText(item, at, pick) ? [optionBox(item, at, pick)] : []))];
}

/** A picked option that needs words has none yet, so nothing can be sent. */
export function missesWords(item: NotifyItem, picks: readonly string[], words: readonly string[] = []): boolean {
  return picks.some((pick, at) => needsText(item, at, pick) && !words[at]?.trim());
}

/**
 * The reply's text: each picked option's own words, then the reply box. With several questions each
 * option's words are named by their question, since one text carries them all.
 */
export function replyWords(item: NotifyItem, picks: readonly string[], words: readonly string[] = [], text = ''): string {
  const questions = questionsOf(item);
  const own = picks.flatMap((pick, at) => {
    const typed = words[at]?.trim();
    if (!typed || !needsText(item, at, pick)) return [];
    return [questions.length > 1 ? `${questions[at].title} ${pick}: ${typed}` : typed];
  });
  return [...own, text.trim()].filter(Boolean).join('\n');
}

/**
 * The picks that still stand on this version: one is kept only where its option reads exactly as it
 * did, under the same question. A half-written reply keeps its pick through a reworded card title.
 */
export function standingPicks(item: NotifyItem, draft: ApprovalDraft): string[] {
  if (draft.version === undefined || draft.version === (item.version ?? 1)) return draft.picks;
  const before = item.versions?.find(version => version.version === draft.version);
  if (!before) return [];
  const then = questionsOf({ ui: item.ui, title: before.title, choices: before.choices, questions: before.questions });
  return questionsOf(item).map((question, at) => {
    const pick = draft.picks[at];
    const now = question.choices.find(choice => choice.label === pick);
    const old = then[at]?.choices.find(choice => choice.label === pick);
    if (!now || !old || (now.detail ?? '') !== (old.detail ?? '')) return '';
    return question.title === then[at].title || boxText(draft, optionBox(item, at, pick)).trim() ? pick : '';
  });
}

/**
 * One pick with the words as its note, or the words as the answer: what an Override sends, and a
 * question that can't take a reply (a permission prompt, or one that takes only its options).
 */
export function notedAnswer(item: NotifyItem, picks: readonly string[], words: readonly string[] = [], text = ''): NotifyAnswer | null {
  if (missesWords(item, picks, words)) return null;
  const note = replyWords(item, picks, words, text);
  const [pick] = picks;
  if (!pick) return note && item.ui !== 'approve' && !item.agentPrompt && !item.optionsOnly ? { text: note } : null;
  if (item.ui === 'approve') return note ? { approved: pick === 'Approve', note } : { approved: pick === 'Approve' };
  return note ? { choice: pick, note } : { choice: pick };
}

/** The answer picks and words make, or null while a question or an option's words are missing. Anything typed is a reply its asker reads. */
export function pickedAnswer(item: NotifyItem, picks: readonly string[], words: readonly string[] = [], text = ''): NotifyAnswer | null {
  if (item.agentPrompt || (item.optionsOnly && !item.questions?.length)) return notedAnswer(item, picks, words, text);
  if (missesWords(item, picks, words)) return null;
  const questions = questionsOf(item);
  const all = questions.map((_, at) => picks[at] ?? '');
  const typed = item.optionsOnly ? '' : replyWords(item, all, words, text);
  if (typed) return { picks: all, text: typed };
  if (questions.length === 0 || !all.every(Boolean)) return null;
  return { picks: all };
}

/**
 * What a card that takes a pick or typed words on each question sends: `words[at]` is what was typed
 * on question `at`, and `text` the whole approval's reply box. Words on every question left unpicked
 * make an answer of its own for each, on a machine that takes them. On an older one, with a question
 * still open, or with the reply box used too, all the words go as one reply that names each question.
 * Null when nothing can be sent. A card that takes only its options (`optionsOnly`) must show no reply
 * box, since its text has nowhere to go; a card without choices passes what was typed as `text`.
 */
export function questionsAnswer(item: NotifyItem, picks: readonly string[], words: readonly string[], text = ''): NotifyAnswer | null {
  if (missesWords(item, picks, words)) return null;
  const questions = questionsOf(item);
  const given = questions.map((_, at): NotifyQuestionAnswer => {
    const typed = words[at]?.trim();
    return { ...(picks[at] && { pick: picks[at] }), ...(typed && { words: typed }) };
  });
  if (!given.some(one => one.words)) return pickedAnswer(item, picks, [], text);
  if (item.agentPrompt || item.optionsOnly) return null;
  if (item.takesQuestionWords && !text.trim() && given.every(one => one.pick || one.words)) return { answers: given };
  const named = given.flatMap(({ pick, words: typed }, at) => {
    if (!typed) return [];
    return [questions.length > 1 ? `${questions[at].title} → ${pick ? `${pick}: ` : ''}${typed}` : typed];
  });
  return { picks: given.map(one => one.pick ?? ''), text: [...named, text.trim()].filter(Boolean).join('\n') };
}

/** The last reply reached its reader, which hasn't said how it took it yet. */
export function replyBeingRead(item: NotifyItem): boolean {
  return item.reply?.state === 'reading' && item.reply.deliveredAt !== undefined;
}

/** Whether Send has something to send now. One reply at a time with its reader: while it reads the last one, only picks can go. */
export function canSendReply(item: NotifyItem, picks: readonly string[], words: readonly string[] = [], text = ''): boolean {
  if (item.state !== 'waiting') return false;
  const answer = pickedAnswer(item, picks, words, text);
  if (!answer) return false;
  return !('picks' in answer && answer.text && replyBeingRead(item));
}
