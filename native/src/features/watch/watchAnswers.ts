import type { NotifyAnswer, NotifyAnswerCommand, NotifyRemoteCommand } from '@shared/types/notify';

import type { NotifySendResult } from '@/features/notify/notifyActions';

/** An answer tapped on the Apple Watch, as the iPhone's native side hands it over. */
export interface WatchAnswer {
  /** Names this tap, so the result goes back to the tap that asked. */
  token: string;
  /** The question's id in the widget snapshot: `<computer>:question:<notify id>`. */
  question: string;
  /**
   * What was tapped: a button's `value` from the snapshot (`approve`, `deny`, `choice:<label>`,
   * each ending `::v<version>`), `text:<words>` for a dictated reply, or `open` to open the
   * question on this iPhone.
   */
  /** The revision shown when dictation began. Older watches omit it. */
  revision?: string;
  value: string;
}

const MARK = ':question:';

/** A tapped value and the version it names (`versionedValue` in widgetSnapshot.ts); none for a reply the watch dictated or a card drawn before values named one. */
function readValue(value: string): { value: string; version?: number } {
  // The watch writes a dictated reply itself, so words that end like a version are only words.
  const versioned = value.startsWith('text:') ? null : /^([\s\S]*)::v(\d+)$/.exec(value);
  return versioned ? { value: versioned[1] ?? '', version: Number(versioned[2]) } : { value };
}

/**
 * The computer to send to and the command to send, or null when the tap can't be an answer: the
 * id isn't an approval's, or the value isn't one the snapshot offers.
 */
export function commandForWatchAnswer(answer: Pick<WatchAnswer, 'question' | 'value' | 'revision'>): { host: string; command: NotifyRemoteCommand } | null {
  const at = answer.question.indexOf(MARK);
  if (at <= 0) return null;
  const host = answer.question.slice(0, at);
  const id = answer.question.slice(at + MARK.length);
  if (!id) return null;
  const { value, version } = readValue(answer.value);
  const send = (given: NotifyAnswer) => {
    const command: NotifyAnswerCommand = { type: 'answer', id, answer: given };
    if (version !== undefined) command.version = version;
    return { host, command };
  };
  if (value === 'approve') return send({ approved: true });
  if (value === 'deny') return send({ approved: false });
  if (value.startsWith('choice:')) {
    const choice = value.slice('choice:'.length);
    return choice ? send({ choice }) : null;
  }
  if (value.startsWith('text:')) {
    const text = value.slice('text:'.length).trim();
    if (!text) return null;
    const reply = send({ text });
    if (answer.revision !== undefined) {
      const revision = Number(answer.revision);
      if (!Number.isSafeInteger(revision) || revision < 1) return null;
      reply.command.version = revision;
    }
    return reply;
  }
  return null;
}

export const WATCH_OPEN = 'open';

/**
 * What "Open on iPhone" points at: the data an alert carries so that tapping it opens the question
 * (`notifyId`) or the Pane (`paneId`) on its computer. Null for an id that names neither.
 */
export function openTargetForWatch(question: string): { hostProfileId: string; notifyId?: string; paneId?: string } | null {
  for (const [mark, key] of [[MARK, 'notifyId'], [':pane:', 'paneId']] as const) {
    const at = question.indexOf(mark);
    const id = at > 0 ? question.slice(at + mark.length) : '';
    if (id) return { hostProfileId: question.slice(0, at), [key]: id };
  }
  return null;
}

/**
 * What the watch is told. `sent` lets its card move on; `opened` means the question now waits on
 * this iPhone's screen; anything else it shows, with `message`.
 */
export interface WatchAnswerResult {
  status: NotifySendResult['status'] | 'opened';
  message: string;
}

const WATCH_OPENED: WatchAnswerResult = { status: 'opened', message: 'Look at your iPhone.' };

/** "Open on iPhone" could not post its alert: nothing was answered, and nothing shows on the phone. */
const WATCH_NOT_OPENED: WatchAnswerResult = { status: 'retry', message: 'Not opened: your iPhone could not show the alert. Open Pane there.' };
const WATCH_ALERTS_OFF: WatchAnswerResult = { status: 'refused', message: 'Not opened: alerts are off for Pane on your iPhone. Open Pane there.' };

/** Posts the alert that "Open on iPhone" asks for, and says so when it could not. */
export async function openForWatch(question: string, deps: { allowed(): Promise<boolean>; post(target: { hostProfileId: string; notifyId?: string; paneId?: string }): Promise<unknown> }): Promise<WatchAnswerResult> {
  const target = openTargetForWatch(question);
  if (!target) return WATCH_NOT_AN_ANSWER;
  try {
    if (!(await deps.allowed())) return WATCH_ALERTS_OFF;
    await deps.post(target);
    return WATCH_OPENED;
  } catch {
    return WATCH_NOT_OPENED;
  }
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
