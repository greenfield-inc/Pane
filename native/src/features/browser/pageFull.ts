import { create } from 'zustand';

/**
 * The page tab that fills the window, or null. Everything around the page steps aside in place
 * (`WideFrame`, `TerminalScreen`) and the page's web view keeps its spot in the tree: drawing it
 * anywhere else, a `Modal` included, would load the page again.
 */
export const usePageFull = create<{ panelId: string | null }>(() => ({ panelId: null }));
