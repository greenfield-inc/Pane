import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';

export interface SessionListFilter {
  /** The Session on screen: listed even when it is a loop's. */
  openSessionId?: string | null;
  /** Loops' Sessions, which live under Loops. */
  loopSessionIds?: { has(sessionId: string): boolean };
  /** Cards waiting on the person from this Session: a loop's Session joins the list while one waits. */
  waitingCount?: (sessionId: string) => number;
}

/**
 * The active Sessions the Sessions sidebar lists. A loop's joins while a card from it waits or while
 * it is open. A Session To-dos made (`todoNumber`, from this computer or an older one) is like any other.
 */
export function visibleOrchestrationSessions<Session extends OrchestrationSessionSummary>(
  sessions: readonly Session[],
  { openSessionId, loopSessionIds, waitingCount }: SessionListFilter,
): Session[] {
  return sessions.filter(session => {
    if (session.archived === true) return false;
    if (session.id === openSessionId || !loopSessionIds?.has(session.id)) return true;
    return (waitingCount?.(session.id) ?? 0) > 0;
  });
}
