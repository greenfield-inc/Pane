import { create } from 'zustand';

import type { SessionFilter } from './homeSessions';

interface HomeViewState {
  query: string;
  filter: SessionFilter;
  setQuery(query: string): void;
  setFilter(filter: SessionFilter): void;
}

/** Home's search and filter. Switching machines remounts Home; both stay, and a relaunch starts without them. */
export const useHomeView = create<HomeViewState>(set => ({
  query: '',
  filter: 'all',
  setQuery: query => set({ query }),
  setFilter: filter => set({ filter }),
}));
