import { needsText, optionBox, pickedWords, questionsAnswer, questionsOf, replyBeingRead, shownBoxes, type ApprovalDraft, type ReplyBoxName } from '@shared/approvalReply';
import type { NotifyAnswer, NotifyItem } from '@shared/types/notify';

/**
 * Answering an approval where it stands: on its card in a Session's chat and on the Session's
 * Approvals tab. Each question takes a pick or words of the person's own, kept in the same draft
 * as the full approval's (`notify/replyDrafts.ts`), so all three show and send the same thing.
 */

type Draft = Pick<ApprovalDraft, 'text' | 'words'>;

/** A question's own box is the whole reply's, except where several questions share the card. */
export function ownWordsBox(item: NotifyItem, at: number): ReplyBoxName {
  return asksSeveral(item) ? optionBox(item, at, '') : 'reply';
}

function asksSeveral(item: NotifyItem): boolean {
  return (item.questions?.length ?? 0) > 1;
}

/** A permission prompt and a choice-only question take only their options. */
function takesOwnWords(item: NotifyItem): boolean {
  return !item.agentPrompt && !item.optionsOnly;
}

/**
 * What was typed on each question: the picked option's words where it asks for some, else the
 * person's own where nothing is picked (a pick stands in front of them, and they come back without it).
 */
export function questionWords(item: NotifyItem, picks: readonly string[], draft: Draft): string[] {
  const picked = pickedWords(item, picks, { picks: [...picks], ...draft });
  return questionsOf(item).map((_, at) => {
    if (picks[at]) return needsText(item, at, picks[at]) ? picked[at] : '';
    return asksSeveral(item) && takesOwnWords(item) ? draft.words?.[ownWordsBox(item, at)] ?? '' : '';
  });
}

/** Every box a card can be dictated into with these picks. */
export function answerBoxes(item: NotifyItem, picks: readonly string[]): ReplyBoxName[] {
  return [...shownBoxes(item, picks), ...(asksSeveral(item) ? questionsOf(item).map((_, at) => ownWordsBox(item, at)) : [])];
}

/** The answer a draft makes, or null while it makes none. While its reader has the last reply, only an answer can go. */
export function draftAnswer(item: NotifyItem, picks: readonly string[], draft: Draft): NotifyAnswer | null {
  if (item.state !== 'waiting') return null;
  const words = questionWords(item, picks, draft);
  // Words typed for one question don't go while another is open. A reply to the whole approval does.
  if (asksSeveral(item) && !draft.text.trim() && words.some((typed, at) => !picks[at] && !typed.trim())) return null;
  const answer = questionsAnswer(item, picks, words, draft.text);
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
  options: PlacedOption[];
  /** The picked option asks for words: its box and what it holds. */
  optionWords?: { box: ReplyBoxName; text: string };
  /** The person's own words instead of an option; absent where the card takes none. */
  own?: { box: ReplyBoxName; text: string };
  answered: boolean;
}

export function placedQuestions(item: NotifyItem, picks: readonly string[], draft: Draft): PlacedQuestion[] {
  const several = asksSeveral(item);
  const words = questionWords(item, picks, draft);
  // A question with no options: what is typed is the answer, and a suggestion fills the box.
  if (item.ui === 'ask') {
    return [{
      at: 0,
      title: null,
      options: (item.suggestions ?? []).map(label => ({ label, recommended: false, on: draft.text === label })),
      own: { box: 'reply', text: item.suggestions?.includes(draft.text) ? '' : draft.text },
      answered: Boolean(draft.text.trim()),
    }];
  }
  return questionsOf(item).map((question, at): PlacedQuestion => {
    const pick = picks[at] ?? '';
    const asks = needsText(item, at, pick);
    const own = several ? (pick ? '' : words[at]) : draft.text;
    return {
      at,
      title: several ? `${at + 1}. ${question.title}` : item.questions?.length ? question.title : null,
      options: question.choices.map(choice => ({ label: choice.label, detail: choice.detail, recommended: choice.recommended === true, on: choice.label === pick })),
      ...(asks ? { optionWords: { box: optionBox(item, at, pick), text: words[at] } } : {}),
      ...(takesOwnWords(item) ? { own: { box: ownWordsBox(item, at), text: own } } : {}),
      answered: asks ? Boolean(words[at].trim()) : Boolean(pick || (takesOwnWords(item) && own.trim())),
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

/** "2 of 3 answered" until every question is, then what Send does. */
export function sendLabel(questions: readonly Pick<PlacedQuestion, 'answered'>[]): { title: string; ready: boolean } {
  const answered = questions.filter(question => question.answered).length;
  const ready = answered === questions.length && questions.length > 0;
  if (!ready && questions.length > 1) return { title: `${answered} of ${questions.length} answered`, ready };
  return { title: questions.length > 1 ? `Send ${questions.length} answers` : 'Send answer', ready };
}

/** The first question still open, and how a tap on an unfinished Send says so. Null once every question is answered. */
export function stillToAnswer(item: NotifyItem, questions: readonly PlacedQuestion[]): { at: number; message: string } | null {
  const left = questions.find(question => !question.answered);
  if (!left) return null;
  const name = asksSeveral(item) ? questionsOf(item)[left.at].title : item.title;
  return { at: left.at, message: left.optionWords ? `Still needs your words: ${name}` : `Still to answer: ${name}` };
}

/** The box the composer is typing into, on which approval. */
export interface AnswerTarget {
  itemId: string;
  at: number;
  box: ReplyBoxName;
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

/** The whole-approval reply a card of several questions also holds (typed on the full approval): it goes with the answers. */
export function replyBesideAnswers(item: NotifyItem, draft: Draft): string | null {
  return asksSeveral(item) && draft.text.trim() ? draft.text.trim() : null;
}

/** The card's small line: "Approval · 3 questions". */
export function approvalCount(item: NotifyItem): string {
  const count = item.questions?.length ?? 1;
  return count > 1 ? `Approval · ${count} questions` : 'Approval';
}
