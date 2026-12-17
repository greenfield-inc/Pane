import { boxText, withBoxText, pickedAnswer, questionsOf, type ApprovalDraft, type ReplyBoxName } from '@shared/approvalReply';
import type { NotifyAnswer, NotifyItem } from '@shared/types/notify';

/**
 * Answering an approval where it stands: on its card in a Session's chat and on the Session's
 * Approvals tab. Each question takes a pick, and the card has one reply box (D-653), kept in the same
 * draft as the full approval's (`notify/replyDrafts.ts`), so all three show and send the same thing.
 */

type Draft = Pick<ApprovalDraft, 'text' | 'words'>;

/** A permission prompt and a choice-only question take only their options. */
export function takesReply(item: NotifyItem): boolean {
  return !item.agentPrompt && !item.optionsOnly;
}

function asksSeveral(item: NotifyItem): boolean {
  return (item.questions?.length ?? 0) > 1;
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

/** The answer a draft makes, or null while it makes none. */
export function draftAnswer(item: NotifyItem, picks: readonly string[], draft: Draft): NotifyAnswer | null {
  if (item.state !== 'waiting' || askedOtherwise(item, draft)) return null;
  return pickedAnswer(item, picks, draft.text);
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
  answered: boolean;
  /** Answered only by words typed elsewhere on the card: nothing is picked or typed on it. */
  byReply?: boolean;
  /** The question was reworded after this was written, so it doesn't count until it is edited or kept. */
  changed?: boolean;
}

export function placedQuestions(item: NotifyItem, picks: readonly string[], draft: Draft): PlacedQuestion[] {
  const several = asksSeveral(item);
  // A question with no options: what is typed is the answer, and a suggestion fills the box.
  if (item.ui === 'ask') {
    const changed = askedOtherwise(item, draft);
    return [{
      at: 0,
      title: null,
      options: (item.suggestions ?? []).map(label => ({ label, recommended: false, on: draft.text === label })),
      answered: Boolean(draft.text.trim()) && !changed,
      ...(changed ? { changed } : {}),
    }];
  }
  // Picks are optional (D-643): the reply answers every question left open.
  const replied = takesReply(item) && Boolean(draft.text.trim());
  return questionsOf(item).map((question, at): PlacedQuestion => {
    const pick = picks[at] ?? '';
    const why = question.why?.trim();
    const pickedDetail = question.choices.find(choice => choice.label === pick)?.detail?.trim();
    return {
      at,
      title: several ? `${at + 1}. ${question.title}` : item.questions?.length ? question.title : null,
      options: question.choices.map(choice => ({ label: choice.label, detail: choice.detail, recommended: choice.recommended === true, on: choice.label === pick })),
      ...(why ? { why } : {}),
      ...(pickedDetail ? { pickedDetail } : {}),
      answered: Boolean(pick || replied),
      ...(!pick && replied ? { byReply: true } : {}),
    };
  });
}

/** The recommended option of every question, or null when one has none. */
export function recommendedPicks(item: NotifyItem): string[] | null {
  if (item.ui !== 'options' || item.agentPrompt) return null;
  const picks = questionsOf(item).map(question => question.choices.find(choice => choice.recommended)?.label ?? '');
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
export function leftLine(question: Pick<PlacedQuestion, 'changed'>): string {
  return question.changed ? CHANGED_LINE : 'Still to answer';
}

/** The box the composer is typing into, on which approval. */
export interface AnswerTarget {
  itemId: string;
  at: number;
  box: ReplyBoxName;
}

/** What the composer's chip says it is answering: "Replying · Ship the checkout?". */
export function targetLabel(item: NotifyItem): string {
  return `${item.ui === 'ask' ? 'Answering' : 'Replying'} · ${item.title}`;
}

/** How far down its card a question ends, so the list can bring it into view above the keyboard: 0 is its top, 1 its end. */
export function targetPosition(item: NotifyItem, target: Pick<AnswerTarget, 'at'>): number {
  return (target.at + 1) / Math.max(1, item.questions?.length ?? 1);
}

/** The card's small line: "Approval · 3 questions". */
export function approvalCount(item: NotifyItem): string {
  const count = item.questions?.length ?? 1;
  return count > 1 ? `Approval · ${count} questions` : 'Approval';
}
