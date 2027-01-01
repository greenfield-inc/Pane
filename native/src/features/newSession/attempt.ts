import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { CreateSessionRequest } from '@shared/types/session';

/** One create, through every tap of Create until the computer answers it. */
export interface Attempt {
  /** Starts each of its request ids. A computer runs a request id once, and gives a repeat the first answer. */
  id: string;
  /** A Pane in the repository's own folder: the first tap's request (New suggests another name once the Pane shows), and the Panes there before it. */
  folder?: {
    request: CreateSessionRequest;
    panesBefore: ReadonlySet<string>;
    /** The computer took it, but the Pane hadn't come in time: the next tap looks for it, then creates under a new id. */
    gaveUp?: boolean;
  };
  /** A Session whose create was sent and not yet answered: the Sessions there before it, when they were known (`createSurely`). */
  session?: { before?: ReadonlySet<string> };
}

export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const unanswered = new WeakMap<object, Map<string, Attempt>>();

/**
 * Runs a create so that sending the same draft again can't make a second one: while the computer
 * hasn't confirmed it, the next try for that draft and `target` carries the same request ids. An
 * answer, good or bad, ends the attempt. So does any edit, as drafts are replaced, not changed.
 */
export async function withAttempt<T>(draft: object, target: string, run: (attempt: Attempt) => Promise<T>): Promise<T> {
  const waiting = unanswered.get(draft) ?? new Map<string, Attempt>();
  unanswered.set(draft, waiting);
  const attempt = waiting.get(target) ?? { id: newId() };
  waiting.set(target, attempt);
  try {
    const result = await run(attempt);
    waiting.delete(target);
    return result;
  } catch (error) {
    if (!(error instanceof RemoteUnconfirmedResultError)) waiting.delete(target);
    throw error;
  }
}
