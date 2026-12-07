import { create } from 'zustand';

interface MainAreaHostState {
  host: HTMLElement | null;
  setHost: (host: HTMLElement | null) => void;
}

/**
 * Where the New Session page draws (T-63 round 6): a box-less element in the main area. The Sidebar
 * owns New (its projects, machines and machine switch), so the page is portalled here rather than
 * passed up; it covers the view underneath without unmounting it, so no terminal remounts or refits.
 */
export const useMainAreaHost = create<MainAreaHostState>(set => ({
  host: null,
  setHost: host => set({ host }),
}));
