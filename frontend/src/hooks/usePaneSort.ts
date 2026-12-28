import { useCallback, useEffect } from 'react';
import { API } from '../utils/api';
import { showActionError } from '../stores/errorStore';
import { usePaneSortStore } from '../stores/paneSortStore';
import { LIST_SORT_LABELS, type ListSort } from '../../../shared/utils/listSort';

/**
 * The Projects menu's sort, an action on the host the app is on: picking one sorts every
 * project's Panes and keeps them sorted, new and renamed ones included, until a drag.
 * A host on an older Pane reports no sort, or only where new Panes go.
 *
 * Sort used to be a view setting kept on this computer. A host that has never had a sort picked,
 * opened as this computer while that old setting said Oldest first, is sorted oldest first once,
 * so the list looks as it did.
 */
export function usePaneSort(host: { id: string | undefined; local: boolean }) {
  const sort = usePaneSortStore(state => state.sort);
  const setSort = usePaneSortStore(state => state.setSort);

  useEffect(() => {
    let cancelled = false;
    setSort(undefined);
    const load = async () => {
      try {
        const response = await API.sessions.getPaneOrder();
        if (cancelled || !response.success || !response.data) {
          return;
        }
        let current = response.data.sort;
        if (!response.data.chosen && host.local) {
          const view = await window.electronAPI.uiState.getExpanded();
          if (!cancelled && view.success && view.data?.sessionSortAscending) {
            const sorted = await API.sessions.sortPanes('oldest');
            if (sorted.success) {
              current = 'oldest';
            }
          }
        }
        if (!cancelled) {
          setSort(current);
        }
      } catch (error) {
        // An older host has no Pane order: it lists newest first.
        console.warn('[sidebar] Could not read how the Panes are sorted:', error);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [host.id, host.local, setSort]);

  const pick = useCallback(async (order: ListSort) => {
    try {
      const response = await API.sessions.sortPanes(order);
      if (!response.success) {
        throw new Error(response.error ?? 'The host did not sort its Panes.');
      }
      setSort(order);
    } catch (cause) {
      showActionError(`The Panes were not sorted (${LIST_SORT_LABELS[order]})`, cause);
    }
  }, [setSort]);

  return { sort, pick };
}
