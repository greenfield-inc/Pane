import { create } from 'zustand';
import { isEmptyDraft, parseStoredDraft, sameDraft, storedDraft, withBoxText, withBoxWords, type ApprovalDraft, type ReplyBoxName } from '../../../shared/approvalReply';

/**
 * Every approval's unsent reply, by the approval's id: what's picked, what's typed in a picked
 * option's own box, and the reply box. Kept until its Send is accepted, through a reload, a new
 * version of the card and any window of Pane (each is a localStorage entry of its own). A secret
 * or password field never uses this.
 */
const STORAGE_PREFIX = 'pane.approval-draft.';

const EMPTY: ApprovalDraft = { picks: [], text: '' };

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readAll(): Record<string, ApprovalDraft> {
  const kept = storage();
  const drafts: Record<string, ApprovalDraft> = {};
  if (!kept) return drafts;
  for (const key of Object.keys(kept)) {
    if (!key.startsWith(STORAGE_PREFIX)) continue;
    const draft = parseStoredDraft(kept.getItem(key));
    if (draft) drafts[key.slice(STORAGE_PREFIX.length)] = draft;
    else kept.removeItem(key);
  }
  return drafts;
}

function save(id: string, draft: ApprovalDraft | null): void {
  try {
    if (draft) storage()?.setItem(STORAGE_PREFIX + id, storedDraft(draft));
    else storage()?.removeItem(STORAGE_PREFIX + id);
  } catch {
    // A full or blocked store only means the reply is not kept through a reload.
  }
}

interface ApprovalDraftState {
  drafts: Record<string, ApprovalDraft>;
}

export const useApprovalDrafts = create<ApprovalDraftState>(() => ({ drafts: readAll() }));

function put(id: string, draft: ApprovalDraft | null): void {
  useApprovalDrafts.setState((state) => {
    const drafts = { ...state.drafts };
    if (draft) drafts[id] = draft;
    else delete drafts[id];
    return { drafts };
  });
}

// The pop-up card and the main window show the same reply.
globalThis.window?.addEventListener?.('storage', (event) => {
  if (event.key?.startsWith(STORAGE_PREFIX)) put(event.key.slice(STORAGE_PREFIX.length), parseStoredDraft(event.newValue));
});

export function approvalDraft(id: string): ApprovalDraft {
  return useApprovalDrafts.getState().drafts[id] ?? EMPTY;
}

export function setApprovalDraft(id: string, draft: ApprovalDraft | null): void {
  const empty = !draft || isEmptyDraft(draft);
  put(id, empty ? null : draft);
  save(id, empty ? null : draft);
}

export function setBoxText(id: string, box: ReplyBoxName, text: string): void {
  setApprovalDraft(id, withBoxText(approvalDraft(id), box, text));
}

/** Dictated words, after what the box holds. The card may be off screen by now: they are kept on it. */
export function addBoxWords(id: string, box: ReplyBoxName, words: string): void {
  setApprovalDraft(id, withBoxWords(approvalDraft(id), box, words));
}

/**
 * After an accepted Send: clears the draft only if it is still what was sent, and says whether it
 * did. Words or picks changed while Send was pending stay (F-15).
 */
export function clearSentDraft(id: string, sent: ApprovalDraft): boolean {
  const same = sameDraft(approvalDraft(id), sent);
  if (same) setApprovalDraft(id, null);
  return same;
}
