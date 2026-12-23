import { create } from 'zustand';

/** The answer the last-approval toast confirms (T-156), and where Undo goes back to. */
interface SentToast {
  itemId: string;
  /** A new toast for the same approval starts its timer over. */
  key: number;
  /** After Undo: shows the approval again where it was answered. */
  reopen: () => void;
}

interface ApprovalSentToastState {
  toast: SentToast | null;
  show(itemId: string, reopen: () => void): void;
  clear(): void;
}

let shown = 0;

/**
 * Answering the last waiting approval takes the person straight back to where they were (T-156);
 * this toast, shown above whatever they went back to, says what was sent and to whom.
 */
export const useApprovalSentToastStore = create<ApprovalSentToastState>((set) => ({
  toast: null,
  show: (itemId, reopen) => { shown += 1; set({ toast: { itemId, key: shown, reopen } }); },
  clear: () => set({ toast: null }),
}));
