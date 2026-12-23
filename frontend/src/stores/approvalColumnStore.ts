import { create } from 'zustand';

/**
 * Which approval the column shows on each surface (P4): a Session (keyed `session:<id>`), a
 * to-do's split (keyed `todo:<number>`, D-407), a Session's To-dos tab (keyed `session-todos:<id>`,
 * T-23), or the Approvals screen. One column per surface; ✕ closes it and shows what was
 * underneath again.
 */
export type ApprovalSurface = `session:${string}` | `todo:${number}` | `session-todos:${string}` | 'approvals';

interface OpenApproval {
  itemId: string;
  /** The column's tab: `qa`, `summary`, `origin` or a link's key. */
  tab: string;
  /** Another approval opened in place from a link: Back returns to `itemId`. */
  nested?: string;
}

interface ApprovalColumnState {
  open: Partial<Record<ApprovalSurface, OpenApproval>>;
  openApproval(surface: ApprovalSurface, itemId: string, tab?: string): void;
  setTab(surface: ApprovalSurface, itemId: string, tab: string): void;
  openNested(surface: ApprovalSurface, itemId: string, nested: string | undefined): void;
  close(surface: ApprovalSurface): void;
  /**
   * The approval just answered on each surface, when the column moved on to the next one by itself
   * (T-88): the next card says it was sent, with Undo while it can be. Paging or picking clears it.
   */
  advanced: Partial<Record<ApprovalSurface, string>>;
  noteAdvanced(surface: ApprovalSurface, itemId: string | null): void;
  /** The reply last seen on each card (its `readyAgain`): another card's column offers one not seen yet. */
  seenReplies: Record<string, number>;
  noteReplySeen(itemId: string, at: number): void;
  /** Cards dismissed from a chat's dock (Q-389): chat → item id → the `dockKey` it was dismissed at. */
  docked: Record<string, Record<string, string>>;
  dismissDocked(chat: string, itemId: string, key: string): void;
  /**
   * Status lines dismissed under a Session's chat (P7, #1944): Session → item id → the `statusKey`
   * it was dismissed at. Kept here, not in the line, so a remount does not bring them back.
   */
  statusDismissed: Record<string, Record<string, string>>;
  dismissStatus(sessionId: string, itemId: string, key: string): void;
}

export const useApprovalColumnStore = create<ApprovalColumnState>((set) => ({
  open: {},
  // Opening an approval by hand ends the "Sent" line the column moved on with (T-88).
  openApproval: (surface, itemId, tab = 'qa') => set((state) => {
    const advanced = { ...state.advanced };
    delete advanced[surface];
    return { open: { ...state.open, [surface]: { itemId, tab } }, advanced };
  }),
  // Approvals opens its column from the list's selection, so a tab can be the first thing set.
  setTab: (surface, itemId, tab) => set((state) => ({ open: { ...state.open, [surface]: { itemId, tab } } })),
  openNested: (surface, itemId, nested) => set((state) => {
    const next: OpenApproval = { itemId, tab: 'qa' };
    if (nested) next.nested = nested;
    return { open: { ...state.open, [surface]: next } };
  }),
  close: (surface) => set((state) => {
    const open = { ...state.open };
    delete open[surface];
    return { open };
  }),
  advanced: {},
  noteAdvanced: (surface, itemId) => set((state) => {
    const advanced = { ...state.advanced };
    if (itemId) advanced[surface] = itemId;
    else delete advanced[surface];
    return { advanced };
  }),
  seenReplies: {},
  noteReplySeen: (itemId, at) => set((state) => (state.seenReplies[itemId] === at ? state : { seenReplies: { ...state.seenReplies, [itemId]: at } })),
  docked: {},
  dismissDocked: (chat, itemId, key) => set((state) => ({ docked: { ...state.docked, [chat]: { ...state.docked[chat], [itemId]: key } } })),
  statusDismissed: {},
  dismissStatus: (sessionId, itemId, key) => set((state) => ({
    statusDismissed: { ...state.statusDismissed, [sessionId]: { ...state.statusDismissed[sessionId], [itemId]: key } },
  })),
}));

/** Opens an approval in a Session's column (from its count, an inline card, or a link). */
export function openSessionApproval(sessionId: string, itemId: string): void {
  useApprovalColumnStore.getState().openApproval(`session:${sessionId}`, itemId);
}

/** A to-do page's split column: the approval it shows, opened on its Q&A tab. */
export function todoApprovalSurface(todoNumber: number): `todo:${number}` {
  return `todo:${todoNumber}`;
}
