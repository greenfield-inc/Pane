import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { listForTile, type SessionGroup } from '../../../shared/types/sessionGroups';

export interface SessionListFilter {
  /** The window's groups; none while Session Groups is off. */
  groups: readonly Pick<SessionGroup, 'id'>[];
  /** The window's chosen group; null is the first tile. */
  chosen: string | null;
}

/**
 * The active Sessions the Sessions sidebar lists under the window's chosen tile (`own`), and those
 * its "In groups" section holds (`grouped`). Snoozed ones go to the Snoozed section instead
 * (`snoozedOrchestrationSessions`). A Session To-dos made (`todoNumber`) is listed like any other.
 */
export function visibleOrchestrationSessions<Session extends OrchestrationSessionSummary>(
  sessions: readonly Session[],
  { groups, chosen }: SessionListFilter,
): { own: Session[]; grouped: Session[] } {
  return listForTile(sessions.filter(session => session.archived !== true && !session.snooze), groups, chosen, session => session);
}

/** The chosen tile's snoozed Sessions, soonest to wake first. */
export function snoozedOrchestrationSessions<Session extends OrchestrationSessionSummary>(
  sessions: readonly Session[],
  { groups, chosen }: SessionListFilter,
): Session[] {
  return listForTile(sessions.filter(session => session.archived !== true && session.snooze), groups, chosen, session => session).own
    .sort((a, b) => Date.parse(a.snooze?.until ?? '') - Date.parse(b.snooze?.until ?? ''));
}
