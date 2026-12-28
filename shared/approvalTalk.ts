import { profileDisplayName } from './agentProfiles';
import { pickedAnswer, questionsOf } from './approvalReply';
import { leadingQn } from './leadingQn';
import { isTodosOwnCard, notifyAnswerCommand, type NotifyAnswerCommand, type NotifyCommentCommand, type NotifyItem, type NotifyReply, type NotifyTalkEntry } from './types/notify';

/**
 * Comment and Submit on an approval: both leave the card with the agent until it answers
 * (`approvalHolder` in approvalStatus.ts), and a comment is never the answer. The machine that holds
 * the card and every screen read the same rules here.
 */

/** This long without an answer reads "No answer yet". */
export const NO_ANSWER_MS = 15 * 60_000;

/** "the Doozy orchestrator" opens a sentence as "The Doozy orchestrator"; a tab's name ("okta-sso-account") stays as it is. */
export function sentenceStart(text: string): string {
  return /^the\s/u.test(text) ? `T${text.slice(1)}` : text;
}

/** Whether the person can comment on this card. The rest pause the agent's turn on the answer itself, or are Pane's own. */
export function canTakeComments(item: NotifyItem): boolean {
  return item.state === 'waiting' && (item.ui === 'options' || item.ui === 'approve' || item.ui === 'ask')
    && !item.agentPrompt && !item.optionsOnly && !item.replyIsAnswer && !item.lease && !item.machineHealth && !item.relay
    && item.originKind !== 'pane' && !isTodosOwnCard(item);
}

/** What the person said that the agent hasn't answered, oldest first. */
export function unansweredWords(item: Pick<NotifyItem, 'talk'>): NotifyTalkEntry[] {
  return (item.talk ?? []).filter(said => said.by === undefined && said.ended !== 'answered');
}

/** How many times the person has spoken on this card: a screen that sent words waits for one more before it takes a pick as the answer. */
export function timesSaid(item: NotifyItem): number {
  return (item.talk ?? []).filter(said => said.by === undefined).length;
}

/** Those the agent may still answer in this turn: not the ones it read and left. */
export function openWords(item: Pick<NotifyItem, 'talk'>): NotifyTalkEntry[] {
  return unansweredWords(item).filter(said => said.ended === undefined);
}

/** Whether the first of the words the agent hasn't answered is 15 minutes old. */
export function saidUnanswered(item: Pick<NotifyItem, 'talk'>, now: number): boolean {
  const first = openWords(item)[0];
  return first !== undefined && now - first.at >= NO_ANSWER_MS;
}

/**
 * Why the agent can't answer the person's words now, so the card is theirs again: it stopped, is at its
 * usage limit, or waits on a question in its own tab; no agent can read them, or they may not have arrived.
 */
export function agentTrouble(item: Pick<NotifyItem, 'state' | 'readyAgain' | 'talk' | 'talkStatus'>): 'stopped' | 'limit' | 'prompt' | 'unread' | 'lost' | undefined {
  if (item.state !== 'waiting' || item.readyAgain !== undefined) return undefined;
  const said = unansweredWords(item).at(-1);
  if (!said) return undefined;
  if (said.ended === 'limit') return 'limit';
  if (said.ended) return said.state === 'delivered' ? undefined : 'lost';
  if (said.state === 'unread') return 'unread';
  const kind = item.talkStatus?.kind;
  return kind === 'stopped' || kind === 'limit' || kind === 'prompt' ? kind : undefined;
}

/** The same in a few words, for a list row or a line: "Greenfield stopped". */
export function troubleWords(item: NotifyItem): string {
  const agent = wordsReader(item);
  switch (agentTrouble(item)) {
    case 'limit': return `${agent} is at its usage limit`;
    case 'prompt': return `${agent} is asking you something in its tab`;
    case 'unread': return 'No agent can read your comment';
    case 'lost': return `Check ${agent}'s tab`;
    default: return `${agent} stopped`;
  }
}

/** The same on its own card, with what the person can do. `here`: the card sits over the agent's own chat. */
export function troubleHelp(item: NotifyItem, here = false): string {
  const agent = wordsReader(item);
  const act = item.ui === 'ask' ? 'answer' : 'pick';
  switch (agentTrouble(item)) {
    case 'limit': return `${agent} is at its usage limit. You can still ${act}.`;
    case 'prompt': return `${agent} is asking you something ${here ? 'below' : 'in its tab'}. Answer that, or ${act} without it.`;
    case 'unread': return `No agent can read your comment right now. You can still ${act}.`;
    case 'lost': return `Pane lost the connection while sending your comment. Check ${agent}'s tab.`;
    default: return `${agent} stopped. Start it, or ${act} without it.`;
  }
}

/** Read, and the agent's turn ended without a reply: "Greenfield read this. No reply." */
export function readWithoutReply(item: NotifyItem): boolean {
  const said = item.state === 'waiting' && item.readyAgain === undefined ? unansweredWords(item).at(-1) : undefined;
  return said?.ended === 'silent' && said.state === 'delivered';
}

/** Why a card that came back without a reply is the person's again: its agent can't answer (amber), or read it and left. */
export function backNote(item: NotifyItem): { tone: 'warning' | 'muted'; text: string } | null {
  if (agentTrouble(item)) return { tone: 'warning', text: troubleWords(item) };
  return readWithoutReply(item) ? { tone: 'muted', text: `${wordsReader(item)} read this. No reply` } : null;
}

/**
 * Submit sends picks alone as the answer; with words, or a comment still open, the agent has to act
 * first. One that can't answer doesn't hold up a pick, unless the pick is hard to undo.
 */
export function submitsAnswer(item: NotifyItem, text: string): boolean {
  return !text.trim() && (openWords(item).length === 0 || (agentTrouble(item) !== undefined && !isHardToUndo(item)));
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

/** Said once the person moves on from a card whose agent has their words. */
export function submittedLine(item: NotifyItem): string {
  return `${leadingQn(item.title) ?? 'The approval'} is with ${wordsReader(item)}. It comes back when it replies.`;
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
export function talkLine(item: NotifyItem, now = Date.now()): TalkLine | null {
  const said = item.state === 'waiting' ? unansweredWords(item).at(-1) : undefined;
  if (!said) return null;
  const agent = wordsReader(item);
  const warning = (text: string): TalkLine => ({ text, moving: false, tone: 'warning' });
  if (said.ended === 'limit') return warning(`${agent} reached its usage limit before it answered.`);
  if (said.ended && said.state !== 'delivered') return warning(`Pane lost the connection while sending this. Check ${agent}'s tab before you send it again.`);
  if (said.ended) return { text: `${agent} read this. No reply.`, moving: false, tone: 'muted' };
  if (said.state === 'unread') return warning('No agent can read this right now. You can still submit a pick.');
  const read = said.state === 'delivered';
  if (item.talkStatus === undefined && saidUnanswered(item, now)) return warning(`Pane can't see ${agent}, so it may not have read this.`);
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
