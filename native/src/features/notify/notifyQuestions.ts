import { approvalHolder, approvalStatus } from '@shared/approvalStatus';
import { askingAgent, backNote, isSubmission, wordsReader } from '@shared/approvalTalk';
import { withoutPaths } from '@shared/attachedFiles';
import type { NotifyAnswer, NotifyItem, NotifySharedState, NotifyUi } from '@shared/types/notify';

/** The desktop card's kind labels (frontend/src/components/notify/notifyFormat.ts). */
export const NOTIFY_KIND_LABEL = {
  options: 'Needs a choice',
  approve: 'Needs approval',
  ask: 'Needs an answer',
  secret: 'Asking for a secret',
  info: 'Update',
} satisfies Record<NotifyUi, string>;

/** Questions that wait on the person, oldest first. */
export function waitingQuestions(state: NotifySharedState | undefined): NotifyItem[] {
  return (state?.items ?? []).filter(item => approvalHolder(item) === 'you').sort((a, b) => a.createdAt - b.createdAt);
}

/** An agent prompt whose agent stopped waiting on Pane: only its terminal can answer it now. */
export function inTerminalMessage(item: NotifyItem): string {
  return `${askingAgent(item)} is asking in the terminal now. Open the Pane to answer.`;
}

/** How a reply's status line is coloured: green taken as the answer, amber asked about, blue ready again. */
export type ReplyTone = 'success' | 'warning' | 'accent' | 'muted';

/**
 * What the phone says about the person's typed reply, or about an approval that came back
 * updated (the desktop's chips, as text). `fix` is the one-tap correction it offers, if any.
 */
export interface ReplyStatus {
  text: string;
  tone: ReplyTone;
  /** A second line: what the reader is doing, or the reply as typed. */
  detail?: string;
}

/**
 * Where the person's reply stands, in the words every surface uses (`approvalStatus` in
 * shared/approvalStatus.ts, which names the reader for every kind), with this phone's tone.
 */
export function replyStateLine(item: NotifyItem): { text: string; tone: ReplyTone } | null {
  const status = approvalStatus(item);
  return status ? { text: status.text, tone: status.tone === 'info' ? 'accent' : status.tone } : null;
}

/** On a row or a short card of the person's: who replied, why nobody did, or where their reply stands. */
export function backLine(item: NotifyItem): { text: string; tone: ReplyTone } | null {
  if (item.state === 'waiting' && item.readyAgain !== undefined && item.talk?.length) return { text: `${wordsReader(item)} replied`, tone: 'accent' };
  return backNote(item) ?? replyStateLine(item);
}

export function replyStatus(item: NotifyItem): ReplyStatus | null {
  // A submission's place is in the talk, beside its words.
  if (item.state === 'waiting' && isSubmission(item)) return null;
  const line = replyStateLine(item);
  const reply = item.reply;
  if (!line || !reply || (item.state === 'waiting' && item.readyAgain !== undefined)) return line;
  const quote = `You wrote: “${withoutPaths(reply.text)}”${reply.picks?.some(Boolean) ? ` (picked: ${reply.picks.filter(Boolean).join(' · ')})` : ''}`;
  return { ...line, detail: quote };
}

/** A typed reply, which its reader takes as an answer or a question, rather than an answer as it stands. */
export function isReply(answer: NotifyAnswer): boolean {
  return 'picks' in answer && Boolean(answer.text?.trim());
}

/** A lease's length in words: "30 minutes", "24 hours", "7 days" (whole days past one). */
export function leaseLengthText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const [count, unit] = minutes > 1440 && minutes % 1440 === 0 ? [minutes / 1440, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}
