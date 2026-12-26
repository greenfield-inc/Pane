import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { SESSION_LIST_SUMMARY, type OrchestrationSessionCreateInput, type OrchestrationSessionListResult, type OrchestrationSessionSummary, type SessionRuntimes } from '@shared/types/orchestrationSession';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import type { MachineCommand } from '@/daemon/machines';

import { newId, type Attempt } from './attempt';
import type { CreatedSession } from './createSession';

/** How long one press of Create keeps trying through a dropped connection: the live connection's own budget. */
const KEEP_TRYING_MS = 5 * 60_000;
/** How long one try waits when there is a live connection to tell when to try again. */
const TRY_MS = 30_000;
const PAUSE_MS = 1_000;

/** The computer can't say whether the first try made a Session: trying again by itself won't help. */
class UndecidedError extends RemoteUnconfirmedResultError {}

const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/**
 * Creates a Session so that trying again never makes a second one unseen. A try whose answer was
 * lost is looked up before another is sent. A computer runs a request id once and gives any repeat
 * of it the first answer (main/src/daemon/recentWrites.ts), so reading the list under the create's
 * own id brings back one of two things:
 * - the create's answer: that is the Session the first try made, or why the computer refused it;
 * - the list: the create never ran, and can't run late, as its id is now taken. Or the computer ran
 *   it and forgot (10 minutes, or a restart), and then the list holds a Session that wasn't there
 *   before the first try. Which one can't be told, so nothing is sent and the person is asked to look.
 */
export async function createSurely({ profile, name, input, attempt, before, send, whenConnected, timeoutMs }: {
  profile: RemotePaneConnectionProfile;
  name: string;
  input: OrchestrationSessionCreateInput;
  attempt: Attempt;
  /** The Sessions the computer had before the first try, when its list was read. */
  before: readonly string[] | undefined;
  /** Sends one request straight to the computer, under a request id. */
  send: MachineCommand;
  /** Waits for the live connection, on the computer the phone is on. Without one, each press is one try. */
  whenConnected?: (timeoutMs: number) => Promise<void>;
  timeoutMs: number;
}): Promise<CreatedSession> {
  const unconfirmed = `The connection dropped before ${name} answered, so the Session may already be there. Create looks for it before making one. If you change anything here, Create makes a new one.`;
  const tryMs = whenConnected ? TRY_MS : timeoutMs;
  const deadline = Date.now() + KEEP_TRYING_MS;
  const createId = () => `${attempt.id}-create`;
  for (;;) {
    try {
      await whenConnected?.(Math.max(1, deadline - Date.now()));
    } catch (error) {
      throw attempt.session ? new RemoteUnconfirmedResultError(unconfirmed) : error;
    }
    try {
      if (attempt.session) {
        const made = await findMade(attempt.session);
        if (made) return made;
        attempt.id = newId();
      }
      // An older Pane drops a model and effort it doesn't know and starts on its defaults, so each try checks
      // that the computer, which may have changed Pane since the picker read it, still takes them.
      if (input.model !== undefined || input.effort !== undefined) {
        const runtimes = await send<SessionRuntimes>(profile, 'orchestration-sessions:runtimes', [], unconfirmed, tryMs);
        if (!runtimes?.chatChoices) throw new Error(`${name} now runs a Pane that can’t set the model or effort, so it would start on its defaults. Nothing was sent. Press Create again to start on the default model, or update Pane there.`);
      }
      attempt.session = { before: before && new Set(before) };
      return await send<CreatedSession>(profile, 'orchestration-sessions:create', [input, { chatTabs: true, chatAgents: true }], unconfirmed, tryMs, createId());
    } catch (error) {
      if (!(error instanceof RemoteUnconfirmedResultError) || error instanceof UndecidedError || !whenConnected || Date.now() >= deadline) throw error;
      await pause(PAUSE_MS);
    }
  }

  /** The Session the last try made, or undefined when it certainly made none. */
  async function findMade(session: NonNullable<Attempt['session']>): Promise<CreatedSession | undefined> {
    const answer = await send<CreatedSession | OrchestrationSessionListResult<OrchestrationSessionSummary>>(profile, 'orchestration-sessions:list', [SESSION_LIST_SUMMARY], unconfirmed, tryMs, createId()).catch((error: Error) => {
      if (error instanceof RemoteUnconfirmedResultError) throw error;
      // The create's own refusal, or a list that failed. The computer repeats either for ten minutes, so the
      // next press looks under a new id. It still compares with `before`: a refused create can leave its
      // Session behind. One still running is seen too, as the computer's list waits for it.
      attempt.id = newId();
      throw new UndecidedError(`${name} answered: ${error.message.replace(/[.\s]+$/, '')}. Nothing new was sent. Create looks for the Session again, then tries again.`);
    });
    if ('session' in answer) return answer;
    const since = answer.sessions.filter(candidate => !session.before?.has(candidate.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (!since[0]) return undefined;
    // Pressing Create again after this is the person's own answer: none of these is the one.
    session.before = new Set(answer.sessions.map(candidate => candidate.id));
    throw new UndecidedError(`${name} can’t say whether the first try made a Session. The newest there is “${since[0].name}”: look at it first. If it isn’t this one, Create makes a new one.`);
  }
}
