import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { triggerFailed } from '../../../shared/types/sessionTrigger';

export interface SessionListFilter {
  hideRepeating?: boolean;
  /** The window's chosen Session Group; null or absent is All. */
  groupId?: string | null;
}

/**
 * The active Sessions the Sessions sidebar lists, in the window's chosen group. Snoozed ones go to
 * the Snoozed section instead (`snoozedOrchestrationSessions`). A Session To-dos made (`todoNumber`)
 * is listed like any other.
 */
export function visibleOrchestrationSessions<Session extends OrchestrationSessionSummary>(
  sessions: readonly Session[],
  { groupId, hideRepeating }: SessionListFilter,
): Session[] {
  return sessions.filter(session => {
    if (session.archived || session.snooze || !inGroup(session, groupId)) return false;
    if (!hideRepeating || session.isPinned) return true;
    const triggers = session.triggers ?? [];
    return !triggers.some(trigger => trigger.enabled && trigger.cron) || triggers.some(triggerFailed);
  });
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
