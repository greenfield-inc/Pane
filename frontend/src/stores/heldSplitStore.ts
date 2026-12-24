import { create } from 'zustand';
import type { PanelLayoutNode, SessionPanelLayout } from '../../../shared/types/panels';

const STORAGE_KEY = 'pane-session-split';
const DEFAULT_SHARE = 0.5;

/**
 * The Session split, one choice for every Session and kept across restarts: open, each Session
 * draws one at the same width, an empty placeholder where it has nothing to show, so the chat
 * never moves on a switch; closed, each keeps its right tabs, undrawn, until it opens again.
 */
interface HeldSplitState {
  /** Null until it is first opened or closed: a Session's own split then shows, and opens it. */
  open: boolean | null;
  /** The right split's share of the stage, 0..1. */
  share: number;
  setOpen: (open: boolean) => void;
  setShare: (share: number) => void;
}

function readSaved(): Pick<HeldSplitState, 'open' | 'share'> {
  const [open, share] = (globalThis.localStorage?.getItem(STORAGE_KEY) ?? '').split(' ');
  const width = Number(share);
  return { open: open === 'open' ? true : open === 'closed' ? false : null, share: width > 0 && width < 1 ? width : DEFAULT_SHARE };
}

export const useHeldSplitStore = create<HeldSplitState>(set => ({
  ...readSaved(),
  setOpen: open => set({ open }),
  setShare: share => set({ share }),
}));
useHeldSplitStore.subscribe(({ open, share }) => {
  if (open !== null) globalThis.localStorage?.setItem(STORAGE_KEY, `${open ? 'open' : 'closed'} ${share}`);
});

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

/** The Session's right split view: the last child of a side-by-side root, if there is one (D-261). */
export function rightSplit(layout: SessionPanelLayout | null | undefined): PanelLayoutNode | undefined {
  return layout?.root.type === 'split' && layout.root.direction === 'row' ? layout.root.children.at(-1) : undefined;
}

/**
 * The layout drawn for the shared choice. Open: the Session's own split at the held width, or the
 * Session beside an empty placeholder group of that width. Closed: the Session without its right
 * split. Null (undecided, or a tile, which keeps its own): as it is. Never stored.
 */
export function showHeldSplit(layout: SessionPanelLayout, open: boolean | null, share: number, placeholderId: string): SessionPanelLayout {
  if (open === null) return layout;
  const root = layout.root;
  if (root.type === 'split' && root.direction === 'row') {
    const left = root.sizes.slice(0, -1);
    if (!open) return { ...layout, root: root.children.length > 2 ? { ...root, children: root.children.slice(0, -1), sizes: left } : root.children[0] };
    const leftTotal = left.reduce((sum, size) => sum + size, 0) || 1;
    return { ...layout, root: { ...root, sizes: [...left.map(size => (size / leftTotal) * (1 - share)), share] } };
  }
  if (!open) return layout;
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
