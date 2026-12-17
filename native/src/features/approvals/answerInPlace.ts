import { boxText, withBoxText, needsText, questionsAnswer, questionsOf, replyBeingRead, type ApprovalDraft, type ReplyBoxName } from '@shared/approvalReply';
import type { NotifyAnswer, NotifyItem } from '@shared/types/notify';

/**
 * Answering an approval where it stands: on its card in a Session's chat and on the Session's
 * Approvals tab. Each question takes a pick or words of the person's own, kept in the same draft
 * as the full approval's (`notify/replyDrafts.ts`), so all three show and send the same thing.
 */

type Draft = Pick<ApprovalDraft, 'text' | 'words'>;

/**
 * Where a question's own words are kept. Apart from the approval's reply box, so a pick can set them
 * aside while a note made on the full approval stays with its pick. An open question has only the reply box.
 * It is named by the question's title, also where that is the card's own: words typed for one question
 * never answer another.
 */
export function ownWordsBox(item: NotifyItem, at: number): ReplyBoxName {
  return item.ui === 'ask' ? 'reply' : `own words\n${at}\n${questionsOf(item)[at]?.title ?? ''}`;
}

/** The question whose pick gives way to what is typed in `target`; none when the words go with the pick. */
export function replacedPick(item: NotifyItem, target: Pick<AnswerTarget, 'at' | 'box'>): number | undefined {
  return item.ui !== 'ask' && target.box === ownWordsBox(item, target.at) ? target.at : undefined;
}

function asksSeveral(item: NotifyItem): boolean {
  return (item.questions?.length ?? 0) > 1;
}

/** A permission prompt and a choice-only question take only their options. */
export function takesOwnWords(item: NotifyItem): boolean {
  return !item.agentPrompt && !item.optionsOnly;
}

/**
 * The person's own words on each question where nothing is picked: a pick stands in front of them,
 * and they come back without it. A picked question has none; an option that needs words takes the reply box's.
 */
export function questionWords(item: NotifyItem, picks: readonly string[], draft: Draft): string[] {
  return questionsOf(item).map((_, at) => (!picks[at] && takesOwnWords(item) ? draft.words?.[ownWordsBox(item, at)] ?? '' : ''));
}

/** Every box a card can be dictated into: the reply box and each question's own words. */
export function answerBoxes(item: NotifyItem): ReplyBoxName[] {
  return ['reply', ...questionsOf(item).map((_, at) => ownWordsBox(item, at))];
}

/** What was typed on an open question before a suggestion took its place. */
const TYPED_BEFORE = 'typed before';

/**
 * The title an open question's reply was typed for, and the one for what waits behind a suggestion. Its
 * words share the reply box, which has no title in its name, so a reworded question is told by these.
 */
const ASKED = 'asked';
const ASKED_BEFORE = 'asked before';

/** What to keep beside words typed, dictated or attached now. Only an open question needs it. */
export function askedTitle(item: NotifyItem): string | undefined {
  return item.ui === 'ask' ? item.title : undefined;
}

/** Whether an open question was reworded after its reply was written: it can't go until the person edits or keeps it. */
export function askedOtherwise(item: NotifyItem, draft: Draft): boolean {
  const asked = draft.words?.[ASKED];
  return item.ui === 'ask' && Boolean(draft.text.trim() && asked) && asked !== item.title;
}

/** The reply as the person leaves it, typed or kept, is for the question as it reads now. */
export function writtenFor(draft: ApprovalDraft, asked: string | undefined): ApprovalDraft {
  return asked === undefined ? draft : { ...draft, words: { ...draft.words, [ASKED]: draft.text.trim() ? asked : '' } };
}

/** Two texts as one, losing neither. Two different titles make one no question has, so a reply for both is held. */
export function joined(first = '', second = ''): string {
  return first === second || !second.trim() ? first : !first.trim() ? second : `${first}\n${second}`;
}

/**
 * Words or a file started under the title `asked`, put in `box` by `add`. `aside`: a suggestion was tapped
 * after they were started, so they join what waits behind it and the suggestion stays the answer.
 */
export function withLanded(draft: ApprovalDraft, box: ReplyBoxName, add: (held: string) => string, asked: string | undefined, aside: boolean): ApprovalDraft {
  const into = aside ? TYPED_BEFORE : box;
  const held = boxText(draft, into);
  const after = withBoxText(draft, into, add(held));
  if (asked === undefined) return after;
  const key = aside ? ASKED_BEFORE : ASKED;
  return { ...after, words: { ...after.words, [key]: joined(held.trim() ? draft.words?.[key] : '', asked) } };
}

/** An open question's draft with `label` in its box; '' takes the suggestion off and brings back what was typed before it. */
export function withSuggestion(item: NotifyItem, draft: ApprovalDraft, label: string): ApprovalDraft {
  const suggested = item.suggestions?.includes(draft.text);
  const typed = joined(draft.words?.[TYPED_BEFORE], suggested ? '' : draft.text);
  const typedFor = joined(draft.words?.[ASKED_BEFORE], suggested || !draft.text.trim() ? '' : draft.words?.[ASKED]);
  return {
    ...draft,
    text: label || typed,
    words: { ...draft.words, [TYPED_BEFORE]: label ? typed : '', [ASKED]: label ? item.title : typedFor, [ASKED_BEFORE]: label ? typedFor : '' },
  };
}

/** Every box this version of the approval can show, whatever is picked. */
function boxesOf(item: NotifyItem): ReplyBoxName[] {
  return ['reply', TYPED_BEFORE, ASKED, ASKED_BEFORE, ...(takesOwnWords(item) ? questionsOf(item).map((_, at) => ownWordsBox(item, at)) : [])];
}

/** Whether the question being typed into still reads as it did. An update that reworded it ends the typing. */
export function boxStands(item: NotifyItem, box: ReplyBoxName): boolean {
  return boxesOf(item).includes(box);
}

/**
 * Words that can't go as they stand, so the card shows them to copy: typed on a question that has
 * since changed, or set aside for a suggestion that was then written over.
 */
export function strandedWords(item: NotifyItem, draft: Draft): { box: ReplyBoxName; text: string; why: string }[] {
  const boxes = boxesOf(item);
  const suggested = item.suggestions?.includes(draft.text);
  return Object.entries(draft.words ?? {}).flatMap(([box, text]) => {
    const aside = box === TYPED_BEFORE && !suggested;
    if (!text.trim() || (boxes.includes(box) && !aside)) return [];
    return [{ box, text: text.trim(), why: aside ? 'You wrote this before you tapped a suggestion.' : 'You typed this before the question changed.' }];
  });
}

/** The answer a draft makes, or null while it makes none. While its reader has the last reply, only an answer can go. */
export function draftAnswer(item: NotifyItem, picks: readonly string[], draft: Draft): NotifyAnswer | null {
  if (item.state !== 'waiting' || askedOtherwise(item, draft)) return null;
  const words = questionWords(item, picks, draft);
  // Picks are optional (D-643): words typed on one question go even while another is open, named by their question.
  // One question's own words go as the reply, as they do from the full approval.
  const answer = !asksSeveral(item) && words[0]?.trim() && !picks[0]
    ? questionsAnswer(item, picks, [], [words[0].trim(), draft.text.trim()].filter(Boolean).join('\n'))
    : questionsAnswer(item, picks, words, draft.text);
  return answer && 'picks' in answer && answer.text && replyBeingRead(item) ? null : answer;
}

interface PlacedOption {
  label: string;
  detail?: string;
  recommended: boolean;
  on: boolean;
}

/** One question as its card draws it. */
export interface PlacedQuestion {
  at: number;
  /** "2. Image previews", or null on a card that asks one thing, which its own title says. */
  title: string | null;
  why?: string;
  /** What the asker said about the picked option. */
  pickedDetail?: string;
  options: PlacedOption[];
  /** The picked option needs the person's words and the reply box has none yet. */
  needsWords?: boolean;
  /** The person's own words instead of an option; absent where the card takes none. */
  own?: { box: ReplyBoxName; text: string };
  answered: boolean;
  /** Answered only by words typed elsewhere on the card: nothing is picked or typed on it. */
  byReply?: boolean;
  /** The question was reworded after this was written, so it doesn't count until it is edited or kept. */
  changed?: boolean;
}

export function placedQuestions(item: NotifyItem, picks: readonly string[], draft: Draft): PlacedQuestion[] {
  const several = asksSeveral(item);
  const words = questionWords(item, picks, draft);
  // A question with no options: what is typed is the answer, and a suggestion fills the box.
  if (item.ui === 'ask') {
    const changed = askedOtherwise(item, draft);
    return [{
      at: 0,
      title: null,
      options: (item.suggestions ?? []).map(label => ({ label, recommended: false, on: draft.text === label })),
      own: { box: 'reply', text: item.suggestions?.includes(draft.text) ? '' : draft.text },
      answered: Boolean(draft.text.trim()) && !changed,
      ...(changed ? { changed } : {}),
    }];
  }
  const typedAny = Boolean(draft.text.trim()) || words.some((typed, at) => !picks[at] && typed.trim());
  return questionsOf(item).map((question, at): PlacedQuestion => {
    const pick = picks[at] ?? '';
    const asks = needsText(item, at, pick);
    const lacks = asks && !draft.text.trim();
    const own = pick ? '' : words[at];
    // Picks are optional (D-643): words typed anywhere on the card answer every question left open.
    const replied = takesOwnWords(item) && typedAny;
    const why = question.why?.trim();
    const pickedDetail = question.choices.find(choice => choice.label === pick)?.detail?.trim();
    return {
      at,
      title: several ? `${at + 1}. ${question.title}` : item.questions?.length ? question.title : null,
      options: question.choices.map(choice => ({ label: choice.label, detail: choice.detail, recommended: choice.recommended === true, on: choice.label === pick })),
      ...(why ? { why } : {}),
      ...(pickedDetail ? { pickedDetail } : {}),
      ...(lacks ? { needsWords: true } : {}),
      ...(takesOwnWords(item) ? { own: { box: ownWordsBox(item, at), text: own } } : {}),
      answered: asks ? !lacks : Boolean(pick || own.trim() || replied),
      ...(!pick && !own.trim() && replied ? { byReply: true } : {}),
    };
  });
}

/** The recommended option of every question, or null when one has none or needs words with it. */
export function recommendedPicks(item: NotifyItem): string[] | null {
  if (item.ui !== 'options' || item.agentPrompt) return null;
  const picks = questionsOf(item).map((question, at) => {
    const label = question.choices.find(choice => choice.recommended)?.label;
    return label && !needsText(item, at, label) ? label : '';
  });
  return picks.length > 0 && picks.every(Boolean) ? picks : null;
}

/**
 * Whether a card takes its answer in place. A secret, a 1Password lease, an older machine's mirror
 * and a prompt only its terminal can answer open in full instead.
 */
export function answersInPlace(item: NotifyItem): boolean {
  if (item.state !== 'waiting' || item.relay || item.agentPrompt?.inTerminal) return false;
  return item.ui === 'options' || item.ui === 'ask' || (item.ui === 'approve' && !item.lease);
}

/** "2 of 3 answered" until every question is, then what Send does. It waits for `copying`, the files still on their way. */
export function sendLabel(questions: readonly Pick<PlacedQuestion, 'answered' | 'byReply'>[], copying: readonly string[] = []): { title: string; ready: boolean } {
  if (copying.length) return { title: `Waiting for ${copying.length === 1 ? copying[0] : `${copying.length} files`}`, ready: false };
  const answered = questions.filter(question => question.answered).length;
  const ready = answered === questions.length && questions.length > 0;
  if (!ready && questions.length > 1) return { title: `${answered} of ${questions.length} answered`, ready };
  // Questions answered only by words typed elsewhere aren't answers of their own.
  const own = questions.filter(question => !question.byReply).length;
  if (questions.length > 1 && own === 0) return { title: 'Send reply', ready };
  return { title: own > 1 ? `Send ${own} answers` : 'Send answer', ready };
}

/** The first question still open, and what a tap on an unfinished Send reads out. Null once every question is answered. */
export function stillToAnswer(item: NotifyItem, questions: readonly PlacedQuestion[]): { at: number; message: string } | null {
  const left = questions.find(question => !question.answered);
  if (!left) return null;
  const name = asksSeveral(item) ? questionsOf(item)[left.at].title : item.title;
  return { at: left.at, message: `${leftLine(left)}: ${name}` };
}

/** Above a reply written before its question was reworded. */
export const CHANGED_LINE = 'The question changed after you wrote this. Edit it, or keep it as it is';

/** The line on the question itself, above its options. */
export function leftLine(question: Pick<PlacedQuestion, 'needsWords' | 'changed'>): string {
  if (question.changed) return CHANGED_LINE;
  return question.needsWords ? 'Still needs your words' : 'Still to answer';
}

/** The box the composer is typing into, on which approval. */
export interface AnswerTarget {
  itemId: string;
  at: number;
  box: ReplyBoxName;
}

/** The question a box's words answer, for a composer opened on it: the first for the reply box. */
export function boxQuestion(item: NotifyItem, box: ReplyBoxName): number {
  const at = questionsOf(item).findIndex((question, index) => box === ownWordsBox(item, index) || question.choices.some(({ label }) => box === optionBox(item, index, label)));
  return Math.max(at, 0);
}

/** What the composer's chip says it is answering: "Answering 2 · Image previews". */
export function targetLabel(item: NotifyItem, target: AnswerTarget): string {
  if (!asksSeveral(item)) return `Answering · ${item.title}`;
  if (target.box === 'reply') return `Replying · ${item.title}`;
  return `Answering ${target.at + 1} · ${questionsOf(item)[target.at]?.title ?? ''}`;
}

/** How far down its card a question ends, so the list can bring it into view above the keyboard: 0 is its top, 1 its end. */
export function targetPosition(item: NotifyItem, target: Pick<AnswerTarget, 'at'>): number {
  return (target.at + 1) / Math.max(1, item.questions?.length ?? 1);
}

/** What was typed in the full approval's reply box, which goes with the answers, and how the card names it. */
export function replyBesideAnswers(item: NotifyItem, picks: readonly string[], draft: Draft): { label: string; text: string } | null {
  const text = draft.text.trim();
  if (item.ui === 'ask' || !takesOwnWords(item) || !text) return null;
  return { label: asksSeveral(item) ? 'Your reply goes with these answers' : picks[0] ? 'Your note goes with this answer' : 'Your reply', text };
}

/** The card's small line: "Approval · 3 questions". */
export function approvalCount(item: NotifyItem): string {
  const count = item.questions?.length ?? 1;
  return count > 1 ? `Approval · ${count} questions` : 'Approval';
}
