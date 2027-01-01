import { create } from 'zustand';
import type { SessionPanelLayout } from '../../../shared/types/panels';

/**
 * The Session split, held across Sessions: once a split is open, every Session draws one at the
 * same width, an empty placeholder where it has nothing to show, so the chat never moves on a
 * switch. Only the person closing a split lets it go, for every Session.
 */
interface HeldSplitState {
  /** The right split's share of the stage, 0..1; null while no split is held. */
  share: number | null;
  hold: (share: number) => void;
  release: () => void;
}

export const useHeldSplitStore = create<HeldSplitState>(set => ({
  share: null,
  hold: share => set({ share }),
  release: () => set({ share: null }),
}));

/** The root split a placeholder opens; a sash drag on it sets the held width. */
export const HELD_SPLIT_ID = 'held-split';

export function heldPlaceholderId(sessionId: string): string {
  return `held-split:${sessionId}`;
}

/** The right split's share of a side-by-side layout, or null when it has none. */
export function rightSplitShare(layout: SessionPanelLayout | null | undefined): number | null {
  const root = layout?.root;
  if (root?.type !== 'split' || root.direction !== 'row') return null;
  const total = root.sizes.reduce((sum, size) => sum + size, 0);
  return total > 0 ? (root.sizes.at(-1) ?? 0) / total : null;
}

/**
 * The layout drawn while a split is held: the Session's own split at the held width, or the
 * Session beside an empty placeholder group of that width. Never stored.
 */
export function showHeldSplit(layout: SessionPanelLayout, share: number | null, placeholderId: string): SessionPanelLayout {
  if (share === null) return layout;
  const root = layout.root;
  if (root.type === 'split' && root.direction === 'row') {
    const left = root.sizes.slice(0, -1);
    const leftTotal = left.reduce((sum, size) => sum + size, 0) || 1;
    return { ...layout, root: { ...root, sizes: [...left.map(size => (size / leftTotal) * (1 - share)), share] } };
  }
  return {
    ...layout,
    root: {
      type: 'split',
      id: HELD_SPLIT_ID,
      direction: 'row',
      children: [root, { type: 'group', id: placeholderId, panelIds: [], activePanelId: null }],
      sizes: [1 - share, share],
    },
  };
}
