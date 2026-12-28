import { create } from 'zustand';
import type { ListSort } from '../../../shared/utils/listSort';

interface PaneSortState {
  /** The Pane sort in force on the host the app is on; undefined once a drag arranged the Panes by hand. */
  sort?: ListSort;
  setSort: (sort: ListSort | undefined) => void;
}

/** Shared so a drag in the Pane list (sessionStore) clears the sort the Projects menu marks. */
export const usePaneSortStore = create<PaneSortState>(set => ({
  sort: undefined,
  setSort: sort => set({ sort }),
}));
