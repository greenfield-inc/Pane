import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';

/**
 * Session Groups, Snooze and the clock on the phone, without React Native: Home and (later) the
 * Duo's sidebar both read Sessions through these. A group's id is the same on every computer, so a
 * row from another machine filters by the group this machine lists.
 */

type Listed = { session: Pick<OrchestrationSessionRecord, 'groupId' | 'snooze'> };

/** The rows Home lists: not snoozed, and in `groupId` when one is chosen. */
export function listedRows<T extends Listed>(rows: readonly T[], groupId: string | null): T[] {
  return rows.filter(row => !row.session.snooze && (groupId === null || row.session.groupId === groupId));
}

/** The snoozed rows (in the chosen group when there is one), soonest to wake first. */
export function snoozedRows<T extends Listed>(rows: readonly T[], groupId: string | null): T[] {
  return rows
    .filter(row => row.session.snooze && (groupId === null || row.session.groupId === groupId))
    .sort((first, second) => Date.parse(first.session.snooze?.until ?? '') - Date.parse(second.session.snooze?.until ?? ''));
}

export interface GroupCounts { sessions: number; waiting: number }

/** How many Sessions each group has, and how many approvals from them wait on you (a snoozed Session's don't). */
export function groupCounts(rows: ReadonlyArray<Listed & { waiting: number }>): Map<string, GroupCounts> {
  const counts = new Map<string, GroupCounts>();
  for (const { session, waiting } of rows) {
    if (!session.groupId) continue;
    const count = counts.get(session.groupId) ?? { sessions: 0, waiting: 0 };
    counts.set(session.groupId, { sessions: count.sessions + 1, waiting: count.waiting + (session.snooze ? 0 : waiting) });
  }
  return counts;
}

/** What a Session's clock shows: its soonest message to send later or Claude check-back. */
export interface SessionClockMark {
  kind: 'later' | 'check-back';
  at: number;
  /** The message, or why the agent checks back. */
  text?: string;
}

export function sessionClock(session: Pick<OrchestrationSessionRecord, 'later' | 'checkBack'>, now: number): SessionClockMark | null {
  const marks: SessionClockMark[] = [
    ...(session.later ?? []).map(item => ({ kind: 'later' as const, at: Date.parse(item.at), text: item.message })),
    ...(session.checkBack ? [{ kind: 'check-back' as const, at: Date.parse(session.checkBack.at), text: session.checkBack.reason }] : []),
  ].filter(mark => Number.isFinite(mark.at) && mark.at > now - 60_000);
  return marks.sort((first, second) => first.at - second.at)[0] ?? null;
}

/** A tile's place on screen, in window coordinates. */
export interface TileRect { id: string | null; x: number; y: number; width: number; height: number }

/** The tile a dragged Session was dropped on: a group's id, null for All, undefined for none. */
export function tileAt(tiles: readonly TileRect[], x: number, y: number): string | null | undefined {
  return tiles.find(tile => x >= tile.x && x <= tile.x + tile.width && y >= tile.y && y <= tile.y + tile.height)?.id;
}
