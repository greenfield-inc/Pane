import type { NotifyRemoteCommand } from '@shared/types/notify';

import type { NotifySendResult } from '@/features/notify/notifyActions';

/** An answer tapped on the Apple Watch, as the iPhone's native side hands it over. */
export interface WatchAnswer {
  /** Names this tap, so the result goes back to the tap that asked. */
  token: string;
  /** The question's id in the widget snapshot: `<computer>:question:<notify id>`. */
  question: string;
  /** The tapped button's `value` from the snapshot's `quick` list. */
  value: string;
}

const MARK = ':question:';

/**
 * The computer to send to and the command to send, or null when the tap can't be an answer: the
 * id isn't an approval's, or the value isn't one the snapshot offers.
 */
export function commandForWatchAnswer(answer: Pick<WatchAnswer, 'question' | 'value'>): { host: string; command: NotifyRemoteCommand } | null {
  const at = answer.question.indexOf(MARK);
  if (at <= 0) return null;
  const host = answer.question.slice(0, at);
  const id = answer.question.slice(at + MARK.length);
  if (!id) return null;
  if (answer.value === 'approve') return { host, command: { type: 'answer', id, answer: { approved: true } } };
  if (answer.value === 'deny') return { host, command: { type: 'answer', id, answer: { approved: false } } };
  if (answer.value.startsWith('choice:')) {
    const choice = answer.value.slice('choice:'.length);
    return choice ? { host, command: { type: 'answer', id, answer: { choice } } } : null;
  }
  return null;
}

/** What the watch is told. `sent` lets its card move on; anything else it shows, with `message`. */
export interface WatchAnswerResult {
  status: NotifySendResult['status'];
  message: string;
}

export const WATCH_NOT_PAIRED: WatchAnswerResult = { status: 'refused', message: 'Not sent: this iPhone is no longer paired with that computer.' };
export const WATCH_NOT_AN_ANSWER: WatchAnswerResult = { status: 'refused', message: 'Not sent: open Pane on your iPhone to answer this one.' };

export function watchResult(result: NotifySendResult): WatchAnswerResult {
  return result.status === 'sent' ? { status: 'sent', message: '' } : { status: result.status, message: result.message };
}

/**
 * Answers each tap once. The native side hands a tap over again until it is finished (an event
 * can fire before anything listens), so a token already in hand is skipped: an answer must reach
 * the computer once, never twice.
 */
export function watchAnswerHandler(deps: {
  take(): Promise<WatchAnswer[]>;
  send(answer: WatchAnswer): Promise<WatchAnswerResult>;
  finish(token: string, result: WatchAnswerResult): Promise<void>;
  /**
   * Called after an answer was sent or the computer refused it (already answered, withdrawn),
   * to give the watch a snapshot without that question.
   */
  settled(): void;
}): () => Promise<void> {
  const inHand = new Set<string>();
  return async () => {
    const answers = await deps.take().catch(() => []);
    await Promise.all(answers.filter(answer => !inHand.has(answer.token)).map(async answer => {
      inHand.add(answer.token);
      const result = await deps.send(answer).catch((): WatchAnswerResult => ({ status: 'unconfirmed', message: 'Your answer may have been sent. Check the question on your iPhone.' }));
      await deps.finish(answer.token, result).catch(() => undefined);
      if (result.status === 'sent' || result.status === 'refused') deps.settled();
    }));
  };
}
