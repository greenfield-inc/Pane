import { withoutPaths } from './attachedFiles';
import { NO_ANSWER_MS, agentTrouble, openWords, saidUnanswered, sentenceStart, talkLine, troubleWords, wordsReader } from './approvalTalk';
import type { NotifyItem } from './types/notify';

/**
 * Where an approval stands after the person sends (P7, D-344), in the words every surface uses:
 * the chat's status line, the Approvals list, the column and the phone. The reader is named for
 * every kind (the asker's tab, the orchestrator that relayed it, Autopilot), never "its reader".
 */

export type ApprovalHolder = 'you' | 'agent' | 'done';

export type ApprovalStatusKind = 'reading' | 'asking' | 'ready-again' | 'taken' | 'sent' | 'unread';

export interface ApprovalStatus {
  kind: ApprovalStatusKind;
  /** One line, such as "okta-sso-account is reading your reply to Q-42". */
  text: string;
  tone: 'muted' | 'warning' | 'info' | 'success';
}

/** "Q-42", when the title leads with one. */
export function approvalQn(item: Pick<NotifyItem, 'title'>): string | undefined {
  return /^\s*(Q-\d+)\b/u.exec(item.title)?.[1];
}

/** Who reads the person's reply, as the approval names it: the reader, else the asker. */
export function replyReader(item: Pick<NotifyItem, 'reply' | 'source'>): string {
  return item.reply?.reader?.name ?? item.source.name;
}

/**
 * Who holds the approval now, for every count, list and alert. The person's words, sent as a comment
 * or with Submit, leave it with the agent until it replies, reads them and ends its turn, or can't
 * answer (`agentTrouble`). An agent nothing is known about gives it back after 15 minutes, so a card
 * never stays out of the counts unseen.
 */
export function approvalHolder(item: Pick<NotifyItem, 'state' | 'reply' | 'readyAgain' | 'talk' | 'talkStatus' | 'unreachable'>, now = Date.now()): ApprovalHolder {
  if (item.state !== 'waiting') return 'done';
  if (item.readyAgain !== undefined) return 'you';
  if (openWords(item).length > 0) {
    if (item.unreachable || agentTrouble(item)) return 'you';
    return item.talkStatus === undefined && saidUnanswered(item, now) ? 'you' : 'agent';
  }
  if (item.reply?.state === 'reading' || item.reply?.state === 'question') return 'agent';
  return 'you';
}

/** When the person said what the agent hasn't answered: the wait runs from the first of it. */
export function waitingSince(item: NotifyItem): number {
  return openWords(item)[0]?.at ?? item.reply?.at ?? item.createdAt;
}

/** With the agent for 15 minutes: "No answer yet", which stays out of the counts. */
export function noAnswerYet(item: NotifyItem, now = Date.now()): boolean {
  return approvalHolder(item, now) === 'agent' && now - waitingSince(item) >= NO_ANSWER_MS;
}

/** What the agent holding the card is doing, for its row: "Greenfield is working on it". */
export function heldWords(item: NotifyItem, now = Date.now()): string {
  if (noAnswerYet(item, now)) return `No answer yet from ${wordsReader(item)}`;
  return talkLine(item, now)?.text.replace(/\.$/u, '') ?? approvalStatus(item)?.text ?? `${wordsReader(item)} has your reply`;
}

/** Said in one line beside a Session's message box: about one approval, or several folded into it. */
export interface WaitingLine {
  /** What Open opens: the longest wait. */
  id: string;
  text: string;
  /** The longest wait began here; absent when the agent can't answer. */
  since?: number;
  more: number;
  tone: 'muted' | 'warning';
}

/** "Q-19, Q-20", or "4 approvals". */
function namesOf(items: readonly NotifyItem[]): string {
  const names = items.map(approvalQn).filter((name) => name !== undefined);
  if (names.length === items.length && names.length <= 3) return names.join(', ');
  return items.length === 1 ? `“${items[0].title}”` : `${items.length} approvals`;
}

/** The approvals the agent has: those with no answer after 15 minutes first, the rest as "1 more". */
export function waitingLine(items: readonly NotifyItem[], now = Date.now()): WaitingLine | null {
  const held = items.filter((item) => approvalHolder(item, now) === 'agent').sort((a, b) => waitingSince(a) - waitingSince(b));
  if (held.length === 0) return null;
  const late = held.filter((item) => noAnswerYet(item, now));
  const named = late.length > 0 ? late : held;
  const reader = wordsReader(named[0]);
  const who = named.every((item) => wordsReader(item) === reader) ? reader : 'agents';
  return {
    id: named[0].id,
    text: `${late.length > 0 ? 'No answer yet' : `Waiting on ${who}`} · ${namesOf(named)}`,
    since: waitingSince(named[0]),
    more: held.length - named.length,
    tone: late.length > 0 ? 'warning' : 'muted',
  };
}

/** The approvals whose agent can't answer, by what the first one's is stopped on. */
export function troubleLine(items: readonly NotifyItem[]): WaitingLine | null {
  const troubled = items.filter((item) => agentTrouble(item) !== undefined);
  if (troubled.length === 0) return null;
  const text = troubleWords(troubled[0]);
  const same = troubled.filter((item) => troubleWords(item) === text);
  return { id: same[0].id, text: `${text} · ${namesOf(same)}`, more: troubled.length - same.length, tone: 'warning' };
}

/**
 * The status line after a send, or null while the approval simply waits on the person. `withQn`
 * names the approval ("… your reply to Q-42"), for lines shown away from its card.
 */
export function approvalStatus(item: Pick<NotifyItem, 'title' | 'state' | 'reply' | 'readyAgain' | 'source' | 'answerSummary'>, withQn = false): ApprovalStatus | null {
  const qn = withQn ? approvalQn(item) : undefined;
  const to = qn ? ` to ${qn}` : '';
  const on = qn ? ` on ${qn}` : '';
  const reader = replyReader(item);
  if (item.state === 'waiting' && item.readyAgain !== undefined) return { kind: 'ready-again', text: `${qn ? `${qn} · ` : ''}Updated · ready again`, tone: 'info' };
  const reply = item.reply;
  if (!reply) return null;
  switch (reply.state) {
    case 'reading':
      return item.state === 'waiting' ? { kind: 'reading', text: `${sentenceStart(reader)} is reading your reply${to}`, tone: 'muted' } : null;
    case 'question':
      return item.state === 'waiting' ? { kind: 'asking', text: `${sentenceStart(reader)} is getting more context${on}${reply.status && !/^getting more context/iu.test(reply.status) ? `: ${reply.status}` : ''}`, tone: 'warning' } : null;
    case 'answer': {
      const picked = reply.picks?.filter(Boolean) ?? [];
      const what = picked.length ? `${picked.join(' · ')}, with your note` : `“${withoutPaths(reply.text)}”`;
      return { kind: 'taken', text: `Taken as your answer${on}: ${what}`, tone: 'success' };
    }
    case 'sent':
      return { kind: 'sent', text: `Sent to ${reader}${qn ? ` (${qn})` : ''}`, tone: 'success' };
    case 'unread':
      return item.state === 'waiting' ? { kind: 'unread', text: `No agent can read your reply${to} right now. You can still pick an option.`, tone: 'warning' } : null;
  }
}
