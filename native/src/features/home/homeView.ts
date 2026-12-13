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

const scrolls = new Map<string, { offset: number }>();

/**
 * How far down one of Home's lists was, for the remount a switch brings. `list` names the machine
 * (or All), the filter and the row count, so a list that changed starts at the top.
 */
export function homeScroll(list: string) {
  const scroll = scrolls.get(list) ?? { offset: 0 };
  scrolls.set(list, scroll);
  return scroll;
}
