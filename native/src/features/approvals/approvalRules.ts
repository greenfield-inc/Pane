import { receiptLine } from '@shared/approvalReceipts';
import { needsText, pickedAnswer, questionsOf, replyBeingRead } from '@shared/approvalReply';
import type { NotifyAnswer, NotifyItem } from '@shared/types/notify';

/** What one approval's page says: its questions' buttons, what was sent, and its activity. */

/** The button under a question. */
export type QuestionStep =
  | { kind: 'send' }
  /** Goes to question `to`. `ready`: the question on screen has its answer. */
  | { kind: 'go'; to: number; title: string; ready: boolean };

/**
 * Send once every question has an answer. Until then: the next question, or from the last one the
 * first still open.
 */
export function questionStep(questions: readonly { name: string; answered: boolean }[], at: number): QuestionStep {
  const answered = questions.filter(question => question.answered).length;
  if (questions.length === 1 || answered === questions.length) return { kind: 'send' };
  const here = questions[at]?.answered === true;
  const next = questions[at + 1];
  if (next) return { kind: 'go', to: at + 1, title: `${here ? 'Next:' : 'Skip to'} ${next.name}`, ready: here };
  return { kind: 'go', to: questions.findIndex(question => !question.answered), title: `${answered} of ${questions.length} answered`, ready: false };
}

/** Who a question belongs to, as the page names them: its Session, else its Pane. */
export function approvalFrom(item: NotifyItem): string {
  return item.source.session?.name || item.source.name;
}

/** Each question with what was answered. The computer keeps one line for the whole answer, joined with " · ". */
export function sentAnswers(item: NotifyItem): { question: string; answer: string }[] {
  const summary = item.answerSummary?.trim();
  if (!summary) return [];
  const questions = questionsOf(item);
  const parts = summary.split(' · ');
  if (questions.length > 1 && parts.length === questions.length) return questions.map((question, at) => ({ question: question.title, answer: parts[at] }));
  return [{ question: questions.length === 1 ? questions[0].title : item.title, answer: summary }];
}

/** What a toast says went: the answer, then the approval, so two in a row can be told apart. */
export function answeredLine(item: NotifyItem, answer: NotifyAnswer): string {
  const picks = 'picks' in answer ? answer.picks : 'choice' in answer ? [answer.choice] : 'approved' in answer ? [answer.approved ? 'Approve' : 'Deny'] : [];
  const count = 'answers' in answer ? answer.answers.length : picks.length;
  const pick = item.ui === 'approve' ? { Approve: 'Approved', Deny: 'Denied' }[picks[0]] : picks[0];
  return `${count > 1 ? `Sent ${count} answers` : pick ?? 'Sent'} · ${item.title}`;
}

/** A done row's second line: the answer, and who gave it when it wasn't the person. */
export function doneDetail(item: NotifyItem): string | undefined {
  const receipt = receiptLine(item);
  const byYou = item.answeredBy === undefined || item.answeredBy.by === 'you';
  return [item.answerSummary, item.answerSummary && byYou && !item.undelivered ? undefined : receipt].filter(Boolean).join(' · ') || undefined;
}

/** The person can ask about it: their words reach whoever asked, which a permission prompt, a secret or a card that takes only its options can't do. */
export function canAsk(item: NotifyItem): boolean {
  if (item.state !== 'waiting' || item.relay || item.agentPrompt || item.optionsOnly) return false;
  return item.ui === 'options' || item.ui === 'ask' || (item.ui === 'approve' && !item.lease);
}

/** What is asked about it, as a reply with no picks. Null while there is nothing to send, or its reader has the last one. */
export function askAnswer(item: NotifyItem, text: string): NotifyAnswer | null {
  return canAsk(item) && text.trim() && !replyBeingRead(item) ? pickedAnswer(item, [], [], text) : null;
}

export type ActivityLine =
  | { key: string; at: number; kind: 'event'; icon: 'asked' | 'updated' | 'done' | 'closed'; who: string; verb: string; text: string }
  /** The person's own words. */
  | { key: string; at: number; kind: 'you'; text: string };

/** Everything that happened to an approval, oldest first: asked, each update and what it answers, the person's reply, and how it ended. */
export function activityLines(item: NotifyItem): ActivityLine[] {
  const who = approvalFrom(item);
  const versions = [...item.versions ?? [], { version: item.version ?? 1, context: item.context, at: item.revision?.at ?? item.createdAt, revision: item.revision }];
  const lines: ActivityLine[] = versions.flatMap((version, index): ActivityLine[] => {
    const { revision } = version;
    if (!revision) return index === 0 ? [{ key: 'asked', at: item.createdAt, kind: 'event', icon: 'asked', who, verb: 'Asked', text: version.context?.trim() || item.title }] : [];
    const changed = revision.whatChanged.map(line => line.trim()).filter(Boolean);
    return [
      ...(revision.asked.trim() ? [{ key: `asked-${version.version}`, at: revision.at - 1, kind: 'you' as const, text: revision.asked.trim() }] : []),
      { key: `v${version.version}`, at: revision.at, kind: 'event', icon: 'updated', who: revision.by || who, verb: 'Updated', text: changed.join('\n') },
    ];
  });
  // A reply an update already answers is quoted with that update.
  if (item.reply && !lines.some(line => line.kind === 'you' && line.at > (item.reply?.at ?? 0))) lines.push({ key: `reply-${item.reply.id}`, at: item.reply.at, kind: 'you', text: item.reply.text });
  if (item.state === 'sent' || item.state === 'answered') {
    const by = item.answeredBy?.by;
    lines.push({ key: 'answered', at: item.resolvedAt ?? item.createdAt, kind: 'event', icon: 'done', who: by === 'autopilot' ? 'Autopilot' : by === 'orchestrator' ? 'The orchestrator' : 'You', verb: 'Answered', text: item.answerSummary ?? '' });
  }
  for (const [index, correction] of (item.corrections ?? []).entries()) {
    lines.push({ key: `correction-${index}`, at: correction.at, kind: 'event', icon: 'updated', who: correction.by === 'you' ? 'You' : correction.by === 'autopilot' ? 'Autopilot' : 'The orchestrator', verb: 'Corrected', text: correction.summary });
  }
  if (item.closed) lines.push({ key: 'closed', at: item.closed.at, kind: 'event', icon: 'closed', who: item.closed.by === 'you' ? 'You' : item.closed.by === 'autopilot' ? 'Autopilot' : item.closed.by === 'orchestrator' ? 'The orchestrator' : 'Pane', verb: 'Closed', text: item.closed.reason });
  return lines.sort((a, b) => a.at - b.at);
}

/** An answer on a waiting row: one tap sends it, or (`opens`) opens the approval. */
export interface QuickAnswer { label: string; recommended: boolean; opens: boolean }

/** A longer command is cut on the row. A shorter one is drawn whole, however many lines that takes. */
const COMMAND_MAX = { characters: 160, lines: 4 };

/**
 * What approving would run, and whether the row shows all of it: nobody approves in one tap what they
 * can't see. An agent's own permission prompt has it in its context, or whole in its title.
 */
export function rowCommand(item: NotifyItem): { text: string; whole: boolean } | null {
  if (item.agentPrompt?.inTerminal) return null;
  const text = (item.agentPrompt ? item.context : item.ui === 'approve' ? item.detail : undefined)?.trim();
  if (!text) return null;
  return { text, whole: text.length <= COMMAND_MAX.characters && text.split(/\r\n|\r|\n/).length <= COMMAND_MAX.lines };
}

/** More than this many options, and the row opens the approval instead. */
const QUICK_MAX = 4;

/**
 * What a waiting row offers under its text: each option of its one question, or one chip that opens
 * it: several questions, or an answer that has to be typed. An option that asks for words opens it
 * too, and so does every answer to a command the row can't show whole.
 */
export function rowAnswers(item: NotifyItem): { kind: 'answers'; answers: QuickAnswer[] } | { kind: 'open'; title: string } {
  const questions = questionsOf(item);
  if (item.relay || item.lease || item.agentPrompt?.inTerminal) return { kind: 'open', title: 'Open' };
  if (questions.length > 1) return { kind: 'open', title: `${questions.length} questions` };
  const [question] = questions;
  if (!question) return { kind: 'open', title: item.ui === 'info' ? 'Open' : item.ui === 'secret' ? 'Enter it' : 'Answer' };
  if (question.choices.length > QUICK_MAX) return { kind: 'open', title: `${question.choices.length} options` };
  const cut = rowCommand(item)?.whole === false;
  return { kind: 'answers', answers: question.choices.map(choice => ({ label: choice.label, recommended: choice.recommended === true, opens: cut || needsText(item, 0, choice.label) })) };
}

/** The list's note for a machine that can't be reached, in place of its approvals. */
export function offlineWaiting({ name, waiting }: { name: string; waiting: number }): { title: string; text: string } {
  return { title: `${name} is offline.`, text: `${waiting} waiting. ${waiting === 1 ? 'It comes' : 'They come'} back when it’s online.` };
}
