import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';

export interface SessionListFilter {
  /** The window's chosen Session Group; null or absent is All. */
  groupId?: string | null;
}

/**
 * The active Sessions the Sessions sidebar lists, in the window's chosen group. Snoozed ones go to
 * the Snoozed section instead (`snoozedOrchestrationSessions`). A loop's Session is listed like any
 * other, with its clock. A Session To-dos made (`todoNumber`) is like any other too.
 */
export function visibleOrchestrationSessions<Session extends OrchestrationSessionSummary>(
  sessions: readonly Session[],
  { groupId }: SessionListFilter,
): Session[] {
  return sessions.filter(session => session.archived !== true && !session.snooze && inGroup(session, groupId));
}

/** The chosen group's snoozed Sessions, soonest to wake first. */
export function snoozedOrchestrationSessions<Session extends OrchestrationSessionSummary>(
  sessions: readonly Session[],
  { groupId }: SessionListFilter,
): Session[] {
  return sessions
    .filter(session => session.archived !== true && session.snooze && inGroup(session, groupId))
    .sort((a, b) => Date.parse(a.snooze?.until ?? '') - Date.parse(b.snooze?.until ?? ''));
}

function inGroup(session: OrchestrationSessionSummary, groupId: string | null | undefined): boolean {
  return !groupId || session.groupId === groupId;
}
