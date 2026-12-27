import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';
import { listForTile, tileOfSession, type SessionGroup, type TileList } from '@shared/types/sessionGroups';
import { activeTriggers, triggerFailed, triggerUnseen, triggersPaused } from '@shared/types/sessionTrigger';

/**
 * Session Groups, Snooze and the clock on the phone, without React Native: Home and (later) the
 * Duo's sidebar both read Sessions through these. A group's id is the same on every computer, so a
 * row from another machine filters by the group this machine lists.
 */

type Listed = { session: Pick<OrchestrationSessionRecord, 'groupId' | 'snooze'> };

/**
 * The rows the chosen tile lists (`own`), not snoozed; under No group, `grouped` are the other
 * tiles', for the "In groups" section.
 */
export function listedRows<T extends Listed>(rows: readonly T[], groups: readonly SessionGroup[], chosen: string | null): TileList<T> {
  return listForTile(rows.filter(row => !row.session.snooze), groups, chosen, row => row.session);
}

/** The chosen tile's snoozed rows, soonest to wake first. */
export function snoozedRows<T extends Listed>(rows: readonly T[], groups: readonly SessionGroup[], chosen: string | null): T[] {
  return listForTile(rows.filter(row => row.session.snooze), groups, chosen, row => row.session).own
    .sort((first, second) => Date.parse(first.session.snooze?.until ?? '') - Date.parse(second.session.snooze?.until ?? ''));
}

/**
 * Whether the list looks in every group: a search or the Working filter from the first tile, and
 * Needs you from any tile, so none hides a Session that waits on you.
 */
export function looksEverywhere(chosen: string | null, query: string, filter: string): boolean {
  return filter === 'needs' || (chosen === null && (query.trim() !== '' || filter === 'working'));
}

/** The tiles and the chosen one to list by: none while the list looks in every group. */
export function tilesToList(groups: readonly SessionGroup[], chosen: string | null, query: string, filter: string): [readonly SessionGroup[], string | null] {
  return looksEverywhere(chosen, query, filter) ? [[], null] : [groups, chosen];
}

export interface GroupCounts { sessions: number; waiting: number }

/** How many Sessions each tile has (null: the first, with those in no group), and how many approvals from them wait on you (a snoozed Session's don't). */
export function groupCounts(rows: ReadonlyArray<Listed & { waiting: number }>, groups: readonly SessionGroup[]): Map<string | null, GroupCounts> {
  const counts = new Map<string | null, GroupCounts>();
  for (const { session, waiting } of rows) {
    const tile = tileOfSession(session, groups);
    const count = counts.get(tile) ?? { sessions: 0, waiting: 0 };
    counts.set(tile, { sessions: count.sessions + 1, waiting: count.waiting + (session.snooze ? 0 : waiting) });
  }
  return counts;
}

/** What a Session's bolt shows: a trigger whose last run failed, else its soonest trigger or Claude check-back. */
export interface SessionClockMark {
  kind: 'trigger' | 'check-back';
  at: number;
  /** The trigger's name, or why the agent checks back. */
  text?: string;
  /** A trigger's last run didn't reach the agent. */
  failed?: true;
  /** An agent set a trigger the person hasn't seen: blue until they open the Session. */
  agent?: true;
  /** Every trigger is paused: a slashed bolt, and no time. */
  paused?: true;
}

export function sessionClock(session: Pick<OrchestrationSessionRecord, 'triggers' | 'checkBack' | 'openedAt'>, now: number): SessionClockMark | null {
  const triggers = activeTriggers(session.triggers);
  const failed = triggers.find(triggerFailed);
  if (failed) return { kind: 'trigger', at: Date.parse(failed.runs[0].at), text: failed.name, failed: true };
  if (triggersPaused({ triggers, checkBack: session.checkBack })) return { kind: 'trigger', at: now, paused: true };
  const agent = triggers.some(trigger => triggerUnseen(trigger, session.openedAt));
  const marks: SessionClockMark[] = [
    ...triggers.map(trigger => ({ kind: 'trigger' as const, at: Date.parse(trigger.nextRunAt ?? ''), text: trigger.name })),
    ...(session.checkBack ? [{ kind: 'check-back' as const, at: Date.parse(session.checkBack.at), text: session.checkBack.reason }] : []),
  ].filter(mark => Number.isFinite(mark.at) && mark.at > now - 60_000);
  const soonest = marks.sort((first, second) => first.at - second.at)[0];
  return soonest ? { ...soonest, ...(agent && { agent: true as const }) } : null;
}

/** A tile's place on screen, in window coordinates. */
export interface TileRect { id: string | null; x: number; y: number; width: number; height: number }

/** The tile a dragged Session was dropped on: a group's id, null for the first tile, undefined for none. */
export function tileAt(tiles: readonly TileRect[], x: number, y: number): string | null | undefined {
  return tiles.find(tile => x >= tile.x && x <= tile.x + tile.width && y >= tile.y && y <= tile.y + tile.height)?.id;
}
