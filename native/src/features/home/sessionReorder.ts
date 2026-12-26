import type { QueryClient, QueryKey } from '@tanstack/react-query';

import type { OrchestrationSessionListResult, OrchestrationSessionSummary } from '@shared/types/orchestrationSession';
import { moveWithinOwnPlaces } from '@shared/utils/sessionOrder';

/**
 * Holding a Session and dragging it up or down, without React Native. Like the desktop, a drag
 * reorders only the list it started in: one machine's Pinned Sessions, or the rest of them.
 */

type Orderable = { machineKey: string; session: { id: string; isPinned?: boolean } };

/** Which list a row drags in: its machine's Pinned Sessions or the rest. */
export function reorderList(row: Orderable): string {
  return `${row.machineKey}:${row.session.isPinned ? 'pinned' : 'sessions'}`;
}

/** The rows shown in `row`'s list, in the order shown. */
export function listOf<Row extends Orderable>(rows: readonly Row[], row: Row): Row[] {
  const list = reorderList(row);
  return rows.filter(other => reorderList(other) === list);
}

/** Where a row lifted from `from` lands after moving `dy` points, in a list of `count` rows `step` high. */
export function dropIndex(from: number, dy: number, step: number, count: number): number {
  'worklet';
  if (step <= 0) return from;
  return Math.min(count - 1, Math.max(0, from + Math.round(dy / step)));
}

/** How far the row at `index` slides out of the way while the lifted one would land at `to`. */
export function slideBy(index: number, from: number, to: number, step: number): number {
  'worklet';
  if (from < 0 || index === from) return 0;
  if (from < index && index <= to) return -step;
  if (to <= index && index < from) return step;
  return 0;
}

/** The list's ids after its row at `from` moves to `to`: what the host saves. */
export function movedOrder(ids: readonly string[], from: number, to: number): string[] {
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/**
 * Saves a list's new order as the desktop does (`orchestration-sessions:reorder`), showing it at
 * once. Resolves once it shows, with `saved` settling when the host answers; a refused save puts
 * the list back in its previous order before `saved` rejects.
 */
export async function reorderSessions(
  cache: { queryClient: QueryClient; queryKey: QueryKey },
  sessionIds: string[],
  send: (sessionIds: string[]) => Promise<unknown>,
): Promise<{ saved: Promise<void> }> {
  const { queryClient, queryKey } = cache;
  await queryClient.cancelQueries({ queryKey });
  const listed = new Set(sessionIds);
  const previous = (queryClient.getQueryData<OrchestrationSessionListResult<OrchestrationSessionSummary>>(queryKey)?.sessions ?? []).flatMap(session => (listed.has(session.id) ? [session.id] : []));
  const arrange = (ids: string[]) => queryClient.setQueryData<OrchestrationSessionListResult<OrchestrationSessionSummary>>(queryKey, list => list && {
    ...list,
    sessions: moveWithinOwnPlaces(list.sessions, ids, session => session.id),
  });
  arrange(sessionIds);
  return {
    saved: send(sessionIds).then(() => undefined, (error: unknown) => {
      arrange(previous);
      throw error;
    }),
  };
}
