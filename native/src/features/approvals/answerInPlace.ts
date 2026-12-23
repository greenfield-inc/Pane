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

/** Two texts as one, losing neither. */
export function joined(first = '', second = ''): string {
  return first === second || !second.trim() ? first : !first.trim() ? second : `${first}\n${second}`;
}

/**
 * Words or a file put in `box` by `add`. `aside`: a suggestion was tapped after they were started, so
 * they join what waits behind it and the suggestion stays the answer.
 */
export function withLanded(draft: ApprovalDraft, box: ReplyBoxName, add: (held: string) => string, aside: boolean): ApprovalDraft {
  const into = aside ? TYPED_BEFORE : box;
  return withBoxText(draft, into, add(boxText(draft, into)));
}

/** An open question's draft with `label` in its box; '' takes the suggestion off and brings back what was typed before it. */
export function withSuggestion(item: NotifyItem, draft: ApprovalDraft, label: string): ApprovalDraft {
  const suggested = item.suggestions?.includes(draft.text);
  const typed = joined(draft.words?.[TYPED_BEFORE], suggested ? '' : draft.text);
  return { ...draft, text: label || typed, words: { ...draft.words, [TYPED_BEFORE]: label ? typed : '' } };
}

/** The answer a draft makes, or null while it makes none. */
export function draftAnswer(item: NotifyItem, picks: readonly string[], draft: Draft): NotifyAnswer | null {
  if (item.state !== 'waiting') return null;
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
}

export function placedQuestions(item: NotifyItem, picks: readonly string[], draft: Draft): PlacedQuestion[] {
  const several = asksSeveral(item);
  // A question with no options: what is typed is the answer, and a suggestion fills the box.
  if (item.ui === 'ask') {
    return [{
      at: 0,
      title: null,
      options: (item.suggestions ?? []).map(label => ({ label, recommended: false, on: draft.text === label })),
      answered: Boolean(draft.text.trim()),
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

/**
 * What Send does: "0 of 3 answered" until one question of several is, then "Send 1 of 3 answers" until
 * every one is. It waits for `copying`, the files still on their way.
 */
export function sendLabel(questions: readonly Pick<PlacedQuestion, 'answered' | 'byReply'>[], copying: readonly string[] = []): { title: string; ready: boolean } {
  if (copying.length) return { title: `Waiting for ${copying.length === 1 ? copying[0] : `${copying.length} files`}`, ready: false };
  const answered = questions.filter(question => question.answered).length;
  const ready = answered > 0;
  if (questions.length > 1 && answered < questions.length) return { title: ready ? `Send ${answered} of ${questions.length} answers` : `${answered} of ${questions.length} answered`, ready };
  // Questions answered only by words typed elsewhere aren't answers of their own.
  const own = questions.filter(question => !question.byReply).length;
  if (questions.length > 1 && own === 0) return { title: 'Send reply', ready };
  return { title: own > 1 ? `Send ${own} answers` : 'Send answer', ready };
}

/** The first question still open, and what a tap on Send with nothing to send reads out. Null once any question is answered. */
export function stillToAnswer(item: NotifyItem, questions: readonly PlacedQuestion[]): { at: number; message: string } | null {
  const left = questions.find(question => !question.answered);
  if (!left || questions.some(question => question.answered)) return null;
  const name = asksSeveral(item) ? questionsOf(item)[left.at].title : item.title;
  return { at: left.at, message: `${LEFT_LINE}: ${name}` };
}

/** The line on the question itself, above its options. */
export const LEFT_LINE = 'Still to answer';

/** The box the composer is typing into, on which approval. */
export interface AnswerTarget {
  itemId: string;
  at: number;
  box: ReplyBoxName;
  /** Opened by the row's mic: the words come by voice, so the keyboard stays down. */
  byVoice?: boolean;
}

/** The draft box that holds the message an approval is closed with. */
export const CLOSE_BOX = 'close';

/**
 * What the composer's chip says it is doing: "Replying · Ship the checkout?", and on a card that
 * asks several questions, the one `at` is on: "Replying · 2 of 3 · Ship the checkout?". A close's
 * message (`box` is the close box) says "Closing · Ship the checkout?".
 */
export function targetLabel(item: NotifyItem, at?: number, box: ReplyBoxName = 'reply'): string {
  if (box === CLOSE_BOX) return `Closing · ${item.title}`;
  const count = item.questions?.length ?? 0;
  const which = at !== undefined && count > 1 ? ` · ${at + 1} of ${count}` : '';
  return `${item.ui === 'ask' ? 'Answering' : 'Replying'}${which} · ${item.title}`;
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

/** The approval screen's bar (Back, "1 of N" and the arrows), in points, without the safe area above it. */
const APPROVAL_BAR = 44;
/** The answer box at its smallest (its chip, one line, its buttons) with the room around it, in points. */
const ANSWER_BOX_MIN = 170;

/**
 * Whether the approval bar still fits above the keyboard with the answer box under it. A phone on its
 * side leaves too little: the bar steps aside while the box is open, and comes back with the keyboard down.
 */
export function barFitsWhileAnswering(windowHeight: number, keyboardHeight: number, topInset: number): boolean {
  return windowHeight - keyboardHeight - topInset >= APPROVAL_BAR + ANSWER_BOX_MIN;
}
