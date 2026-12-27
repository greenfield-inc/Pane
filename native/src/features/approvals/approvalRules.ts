import { plainAnswer } from '@shared/approvalConversation';
import { receiptLine } from '@shared/approvalReceipts';
import { questionsOf } from '@shared/approvalReply';
import { splitAttached, withoutPaths, type AttachedFile } from '@shared/attachedFiles';
import { isSubmission, speakerName, talkLine } from '@shared/approvalTalk';
import type { NotifyAnswer, NotifyItem } from '@shared/types/notify';

import { placedQuestions } from './answerInPlace';
import { summaryItemId } from './approvals';

/** What one approval's page says: its questions' buttons, what was sent, and its activity. */

/** The parts of an approval's page. */
export type ApprovalPart = 'questions' | 'files' | 'explainer' | 'activity';

/** Whether its questions are answered one at a time here, its picks and words kept in the same draft as the Session's. */
export function asksQuestions(item: NotifyItem): boolean {
  if (item.relay || item.agentPrompt?.inTerminal || item.lease) return false;
  return item.ui === 'options' || item.ui === 'ask' || item.ui === 'approve';
}

/** An approval's parts, each with how many it holds: the toggle under its heading, or the unfolded Duo's thumb buttons. */
export function approvalParts(item: NotifyItem): { id: ApprovalPart; title: string; count?: number; counts?: string }[] {
  const questions = asksQuestions(item) ? placedQuestions(item, [], { text: '' }).length : 0;
  const files = item.links?.length ?? 0;
  const activity = activityLines(item).length;
  return [
    { id: 'questions', title: 'Decide', count: questions, counts: questions === 1 ? 'question' : 'questions' },
    { id: 'files', title: 'Files', count: files, counts: files === 1 ? 'file' : 'files' },
    ...(summaryItemId(item) ? [{ id: 'explainer' as const, title: 'Explainer' }] : []),
    { id: 'activity', title: 'Activity', count: activity, counts: activity === 1 ? 'entry' : 'entries' },
  ];
}

/** Whether what stands here was submitted and its agent has it. Not once there is something new to submit, or the agent can't answer. */
export function submittedAsItStands(item: NotifyItem, picks: readonly string[], text: string): boolean {
  return item.state === 'waiting' && item.readyAgain === undefined && isSubmission(item) && talkLine(item)?.tone !== 'warning'
    && !text.trim() && picks.every((pick, at) => !pick || pick === item.reply?.picks?.[at]);
}

/** The button under a question. */
export type QuestionStep =
  | { kind: 'send' }
  /** Goes to question `to`. `ready`: the question on screen has its answer. */
  | { kind: 'go'; to: number; title: string; ready: boolean };

/**
 * Send once every question has an answer, and on the last one once any has. Until then: Next, to the
 * next question, or from the last one the first still open. `said`: there are comments to submit.
 */
export function questionStep(questions: readonly { name: string; answered: boolean }[], at: number, said = false): QuestionStep {
  const answered = questions.filter(question => question.answered).length;
  if (questions.length === 1 || answered === questions.length) return { kind: 'send' };
  const here = questions[at]?.answered === true;
  const next = questions[at + 1];
  if (next) return { kind: 'go', to: at + 1, title: 'Next', ready: here };
  if (answered > 0 || said) return { kind: 'send' };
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
  const count = picks.length;
  const pick = item.ui === 'approve' ? { Approve: 'Approved', Deny: 'Denied' }[picks[0]] : picks[0];
  return `${count > 1 ? `Sent ${count} answers` : pick ?? 'Sent'} · ${item.title}`;
}

/** A done row's second line: the answer, and who gave it when it wasn't the person. */
export function doneDetail(item: NotifyItem): string | undefined {
  const receipt = receiptLine(item);
  const byYou = item.answeredBy === undefined || item.answeredBy.by === 'you';
  return [item.answerSummary && withoutPaths(item.answerSummary), item.answerSummary && byYou && !item.undelivered ? undefined : receipt].filter(Boolean).join(' · ') || undefined;
}

export type ActivityLine =
  | { key: string; at: number; kind: 'event'; icon: 'asked' | 'updated' | 'done' | 'closed'; who: string; verb: string; text: string; /** Sent with the answer. */ files?: AttachedFile[] }
  /** The person's own words. */
  | { key: string; at: number; kind: 'you'; text: string };

function sentWith(answer: string): { text: string; files: AttachedFile[] } {
  const { words, files } = splitAttached(answer);
  return { text: words, files };
}

/** Everything that happened to an approval, oldest first: asked, each update and what it answers, the person's reply, and how it ended. */
export function activityLines(item: NotifyItem): ActivityLine[] {
  const who = approvalFrom(item);
  const versions = [...item.versions ?? [], { version: item.version ?? 1, context: item.context, at: item.revision?.at ?? item.createdAt, revision: item.revision }];
  const lines: ActivityLine[] = versions.flatMap((version, index): ActivityLine[] => {
    const { revision } = version;
    if (!revision) return index === 0 ? [{ key: 'asked', at: item.createdAt, kind: 'event', icon: 'asked', who, verb: 'Asked', text: version.context?.trim() || item.title }] : [];
    // The asker's wording of a question isn't the person's: Pane keeps their own words when it has them.
    const putAs = !revision.replied && revision.asked.trim() ? [`On your question, as the agent put it: ${revision.asked.trim()}`] : [];
    const changed = [...putAs, plainAnswer(revision.whatChanged.map(line => line.trim()).filter(Boolean).join('\n'))];
    return [
      ...(revision.replied ? [{ key: `asked-${version.version}`, at: revision.at - 1, kind: 'you' as const, text: revision.replied }] : []),
      { key: `v${version.version}`, at: revision.at, kind: 'event', icon: 'updated', who: revision.by || who, verb: 'Updated', text: changed.join('\n') },
    ];
  });
  for (const said of item.talk ?? []) {
    // Words a version answered are quoted with it, and a submission of picks alone has none.
    if (said.version !== undefined || !said.text) continue;
    lines.push(said.by ? { key: said.id, at: said.at, kind: 'event', icon: 'asked', who: speakerName(item, said.by), verb: 'Replied', text: plainAnswer(said.text) } : { key: said.id, at: said.at, kind: 'you', text: said.text });
  }
  // A reply an update already answers is quoted with that update.
  if (item.reply && !isSubmission(item) && !lines.some(line => line.kind === 'you' && line.at > (item.reply?.at ?? 0))) lines.push({ key: `reply-${item.reply.id}`, at: item.reply.at, kind: 'you', text: item.reply.text });
  if (item.state === 'sent' || item.state === 'answered') {
    const by = item.answeredBy?.by;
    lines.push({ key: 'answered', at: item.resolvedAt ?? item.createdAt, kind: 'event', icon: 'done', who: by === 'autopilot' ? 'Autopilot' : by === 'orchestrator' ? 'The orchestrator' : 'You', verb: 'Answered', ...sentWith(item.answerSummary ?? '') });
  }
  for (const [index, correction] of (item.corrections ?? []).entries()) {
    lines.push({ key: `correction-${index}`, at: correction.at, kind: 'event', icon: 'updated', who: correction.by === 'you' ? 'You' : correction.by === 'autopilot' ? 'Autopilot' : 'The orchestrator', verb: 'Corrected', ...sentWith(correction.summary) });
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
 * it: several questions, or an answer that has to be typed. Every answer to a command the row
 * can't show whole opens it too.
 */
export function rowAnswers(item: NotifyItem): { kind: 'answers'; answers: QuickAnswer[] } | { kind: 'open'; title: string } {
  const questions = questionsOf(item);
  if (item.relay || item.lease || item.agentPrompt?.inTerminal) return { kind: 'open', title: 'Open' };
  if (questions.length > 1) return { kind: 'open', title: `${questions.length} questions` };
  const [question] = questions;
  if (!question) return { kind: 'open', title: item.ui === 'info' ? 'Open' : item.ui === 'secret' ? 'Enter it' : 'Answer' };
  if (question.choices.length > QUICK_MAX) return { kind: 'open', title: `${question.choices.length} options` };
  const cut = rowCommand(item)?.whole === false;
  return { kind: 'answers', answers: question.choices.map(choice => ({ label: choice.label, recommended: choice.recommended === true, opens: cut })) };
}

/**
 * What Waiting says with nothing to list. "All caught up" only when it is so for every computer: `silent` counts
 * those that didn't answer, `checking` says others are still being read, `watched` names those that answered but
 * this phone only watches, and `only` is the one listed while others are left out.
 */
export function nothingWaitingWords({ machines, silent, checking = false, watched = [], only }: { machines: number; silent: number; checking?: boolean; watched?: readonly string[]; only?: string }): { title: string; message: string } {
  if (silent > 0 && silent === machines) return { title: 'Can’t check right now', message: `What’s waiting on you shows here once ${only ?? (machines === 1 ? 'your computer' : 'one of your computers')} answers.` };
  if (checking) return { title: 'Checking…', message: `Asking ${only ?? (machines === 1 ? 'your computer' : 'your computers')} what’s waiting on you.` };
  const names = watched.join(' and ');
  if (watched.length > 0 && watched.length === machines - silent) return { title: 'Nothing to show', message: `This phone only watches ${names}, so ${watched.length === 1 ? 'its' : 'their'} questions and permission requests stay there. Agents waiting in their terminal show here.` };
  if (watched.length > 0) return { title: 'Nothing to answer here', message: `This phone only watches ${names}, so questions there stay there. New ones from your other computers show up here.` };
  if (silent > 0) return { title: 'Nothing on your other computers', message: 'Nothing is waiting on the computers that answered. New questions show up here.' };
  if (only) return { title: `Nothing waiting on ${only}`, message: 'Turn on All machines to see what’s waiting on your other computers.' };
  return { title: 'All caught up', message: 'Nothing is waiting on you. Agents keep working, and new questions show up here.' };
}

/** The list's note for a machine that answered, but not with everything that waits on it. */
export function unreadWaiting(name: string): { title: string; text: string } {
  return { title: `${name} isn’t up to date.`, text: 'Some of what’s waiting there couldn’t be read. Pull down to try again.' };
}

/** The list's note for a machine that can't be reached, in place of its approvals. With none known, more may have come since. */
export function offlineWaiting({ name, waiting }: { name: string; waiting: number }): { title: string; text: string } {
  if (waiting === 0) return { title: `${name} is offline.`, text: 'If something is waiting there, it shows when it’s back online.' };
  return { title: `${name} is offline.`, text: `${waiting} waiting. ${waiting === 1 ? 'It comes' : 'They come'} back when it’s online.` };
}
