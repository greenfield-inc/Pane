import type { Reorder } from '@/features/sessionGroups/DragToGroup';
import { useReorderSessions } from '@/features/sessions/hooks';
import { toastFailure } from '@/ui';

import type { SessionRow } from './homeSessions';
import { listOf, movedOrder, reorderList } from './sessionReorder';

/**
 * Where each shown row sits in the list it reorders in, and how a drop saves the list's new order.
 * A refused save puts the list back and says so.
 */
export function useReorderRows(scope: string) {
  const reorder = useReorderSessions();
  return (rows: readonly SessionRow[], row: SessionRow): Reorder => {
    const list = listOf(rows, row);
    // By key: the list can hand a row from a newer read than the one it renders.
    const index = list.findIndex(item => item.key === row.key);
    return {
      scope,
      list: reorderList(row),
      index,
      count: list.length,
      onMove: async to => {
        try {
          const { saved } = await reorder(movedOrder(list.map(item => item.session.id), index, to));
          saved.catch((error: unknown) => toastFailure('Couldn’t save the order', error));
        } catch (error) {
          toastFailure('Couldn’t save the order', error);
        }
      },
    };
  };
}
