import { profileDisplayName } from './agentProfiles';
import { sentenceStart } from './approvalStatus';
import { pickedAnswer, questionsOf } from './approvalReply';
import { leadingQn } from './leadingQn';
import { isTodosOwnCard, notifyAnswerCommand, type NotifyAnswerCommand, type NotifyCommentCommand, type NotifyItem, type NotifyReply, type NotifyTalkEntry } from './types/notify';

/**
 * Comment and Submit on an approval: a comment leaves the card with the person, and a submission with
 * words (or with a comment still unanswered) leaves it with the agent. The machine that holds the card
 * and every screen read the same rules here.
 */

/** Whether the person can comment on this card. The rest pause the agent's turn on the answer itself, or are Pane's own. */
export function canTakeComments(item: NotifyItem): boolean {
  return item.state === 'waiting' && (item.ui === 'options' || item.ui === 'approve' || item.ui === 'ask')
    && !item.agentPrompt && !item.optionsOnly && !item.replyIsAnswer && !item.lease && !item.machineHealth && !item.relay
    && item.originKind !== 'pane' && !isTodosOwnCard(item);
}

/** What the person said that the agent hasn't answered, oldest first. */
export function unansweredWords(item: NotifyItem): NotifyTalkEntry[] {
  return (item.talk ?? []).filter(said => said.by === undefined && said.ended !== 'answered');
}

/** How many times the person has spoken on this card: a screen that sent words waits for one more before it takes a pick as the answer. */
export function timesSaid(item: NotifyItem): number {
  return (item.talk ?? []).filter(said => said.by === undefined).length;
}

/** Those the agent may still answer in this turn: not the ones it read and left. */
export function openWords(item: NotifyItem): NotifyTalkEntry[] {
  return unansweredWords(item).filter(said => said.ended === undefined);
}

/** Submit sends picks alone as the answer; with words, or a comment still open, the agent has to act first. */
export function submitsAnswer(item: NotifyItem, text: string): boolean {
  return !text.trim() && openWords(item).length === 0;
}

/**
 * What Submit sends: an answer, or words its agent answers before it acts on the picks. A machine too
 * old for comments gets both as its one answer. Null with nothing to send.
 */
export function submitCommand(item: NotifyItem, picks: readonly string[], text = ''): NotifyAnswerCommand | NotifyCommentCommand | null {
  if (item.state !== 'waiting') return null;
  if (item.takesComments && !submitsAnswer(item, text)) {
    return { type: 'comment', id: item.id, text: text.trim(), picks: questionsOf(item).map((_, at) => picks[at] ?? ''), submit: true, version: item.version ?? 1 };
  }
  const answer = pickedAnswer(item, picks, text);
  return answer && notifyAnswerCommand(item, answer);
}

const HARD_TO_UNDO = /\b(merg(?:e|es|ed|ing)|releas(?:e|es|ed|ing)|publish\w*|deploy\w*|migrat\w+|pay(?:s|ing|ments?)?|paid|refund\w*|buy(?:ing)?|purchas\w+|delet\w+|force[- ]push\w*)\b/iu;

/** The asker marked it, or its title or an option names something that can't be taken back. */
export function isHardToUndo(item: Pick<NotifyItem, 'hardToUndo' | 'title' | 'choices' | 'questions'>): boolean {
  if (item.hardToUndo) return true;
  const questions = item.questions ?? [];
  const labels = [...item.choices ?? [], ...questions.flatMap(question => question.choices)].map(choice => choice.label);
  return [item.title, ...questions.map(question => question.title), ...labels].some(text => HARD_TO_UNDO.test(text));
}

/** Said beside Submit when a hard-to-undo pick goes with words: it isn't a yes until they are answered. Null otherwise. */
export function answersFirst(item: NotifyItem, picks: readonly string[], text: string): string | null {
  const picked = picks.find(Boolean);
  if (!item.takesComments || !picked || submitsAnswer(item, text) || !isHardToUndo(item)) return null;
  return text.trim()
    ? `Submits your comment. ${wordsReader(item)} answers it before acting on “${picked}”.`
    : `${wordsReader(item)} answers your comment before acting on “${picked}”.`;
}

/** What the person hears once a submission with words is in. */
export function submittedLine(item: NotifyItem): string {
  return `Submitted. Waiting on ${wordsReader(item)}; the card comes back when it replies`;
}

/** The words of several comments as one text. */
export function joinedWords(words: readonly NotifyTalkEntry[]): string {
  return words.map(said => said.text).filter(Boolean).join('\n');
}

/** What the person last typed, for picks sent after words that are answered since. */
function lastWords(item: NotifyItem): string {
  return (item.talk ?? []).filter(said => said.by === undefined && said.text).at(-1)?.text ?? '';
}

/**
 * A submission as the card's `reply`. In state `question` it reads "is getting more context" on every
 * version of Pane, which keeps the card with the agent there too.
 */
export function submissionReply(item: NotifyItem, said: NotifyTalkEntry): NotifyReply {
  const reply: NotifyReply = { id: said.id, text: said.text || joinedWords(unansweredWords(item)) || lastWords(item), at: said.at, state: 'question' };
  if (said.picks) reply.picks = said.picks;
  if (said.reader) reply.reader = said.reader;
  if (said.deliveredAt !== undefined) reply.deliveredAt = said.deliveredAt;
  return reply;
}

/** Whether `item.reply` is a submission's, not a reply an older screen typed. */
export function isSubmission(item: NotifyItem): boolean {
  return item.reply !== undefined && (item.talk ?? []).some(said => said.id === item.reply?.id);
}

/**
 * Words no agent read before the card's asker was gone. The ended card keeps them for the person to
 * copy, and nothing passes them on: a pick sent with a question isn't an answer until that is answered.
 */
export function keptUnread(item: NotifyItem): boolean {
  return item.undelivered !== undefined && isSubmission(item) && item.reply?.reader === undefined;
}

/** After the command that replies. A line typed by an older Pane ends without it. */
export const ANSWER_HINT = ' (keep it short; Markdown bold and bullets work)';

/** What the agent does with the words, in as few as it can be: it is read with every one of them. */
export function wordsNext(item: NotifyItem, said: NotifyTalkEntry, ref = leadingQn(item.title) ?? item.id): string {
  const update = `runpane notify --update ${ref} --what-changed "…"${ANSWER_HINT}`;
  if (!said.submitted) return `not an answer; reply: ${update}`;
  if (said.picks && isHardToUndo(item)) return `don't act on the pick; reply first: ${update}`;
  return `when done: runpane notify --took ${ref} answer; to reply: ${update}`;
}

/** The agent that asked, as its chat shows it: its profile ("Greenfield orchestrator"), else the agent ("Claude"). */
export function askingAgent(item: Pick<NotifyItem, 'source'>): string {
  return item.source.profile ? profileDisplayName(item.source.profile) : item.source.agent;
}

/** Whether `by` names the asker's own tab, not an orchestrator that relayed its card. */
function isAsker({ source }: NotifyItem, by: string): boolean {
  return by === source.name || (source.session?.orchestrator === true && by === `the ${source.session.name} orchestrator`);
}

/** Who `by` is on screen: the asker's own tab reads as its agent, anyone else by name. */
export function speakerName(item: NotifyItem, by: string): string {
  return isAsker(item, by) ? askingAgent(item) : sentenceStart(by);
}

/** The profile whose picture goes beside what `by` said, or beside where the person's words stand. Only the asker's is known. */
export function speakerProfile(item: NotifyItem, by = readerName(item)): string | undefined {
  return by === undefined || isAsker(item, by) ? item.source.profile : undefined;
}

function readerName(item: NotifyItem): string | undefined {
  return (unansweredWords(item).at(-1)?.reader ?? item.reply?.reader)?.name;
}

/** The agent the card's latest words are with. */
export function wordsReader(item: NotifyItem): string {
  const reader = readerName(item);
  return reader ? speakerName(item, reader) : askingAgent(item);
}

/** Where the person's latest words stand, in the agent's place in the talk. `moving` only while a reply is on its way. */
export interface TalkLine {
  text: string;
  moving: boolean;
  tone: 'muted' | 'warning';
  /** The tab whose stopped agent the person can start. */
  start?: string;
}

/** Null when nothing is unanswered. */
export function talkLine(item: NotifyItem): TalkLine | null {
  const said = item.state === 'waiting' ? unansweredWords(item).at(-1) : undefined;
  if (!said) return null;
  const agent = wordsReader(item);
  const warning = (text: string): TalkLine => ({ text, moving: false, tone: 'warning' });
  if (said.ended === 'limit') return warning(`${agent} reached its usage limit before it answered.`);
  if (said.ended && said.state !== 'delivered') return warning(`Pane lost the connection while sending this. Check ${agent}'s tab before you send it again.`);
  if (said.ended) return warning(`${agent} didn't answer.`);
  if (said.state === 'unread') return warning('No agent can read this right now. You can still submit a pick.');
  const read = said.state === 'delivered';
  switch (item.talkStatus?.kind ?? (read ? 'received' : 'sending')) {
    case 'sending': return { text: `Sending to ${agent}`, moving: true, tone: 'muted' };
    case 'received': return { text: `${agent} has your comment`, moving: true, tone: 'muted' };
    case 'working': return { text: `${agent} is working on it`, moving: true, tone: 'muted' };
    case 'busy': return { text: `${agent} is busy with other work and reads this next.`, moving: false, tone: 'muted' };
    case 'prompt': return warning(`${agent} is waiting on a question in its own tab.`);
    case 'limit': return warning(`${agent} is at its usage limit${read ? '' : ", so it hasn't read this yet"}.`);
    case 'stopped': {
      const line = warning(read ? `${agent} stopped.` : `${agent} isn't running, so it hasn't read this yet.`);
      return item.talkStatus?.panelId ? { ...line, start: item.talkStatus.panelId } : line;
    }
  }
}
