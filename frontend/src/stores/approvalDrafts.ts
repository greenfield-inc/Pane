import { create } from 'zustand';
import { isEmptyDraft, parseStoredDraft, sameDraft, storedDraft, withBoxText, withBoxWords, type ApprovalDraft, type ReplyBoxName } from '../../../shared/approvalReply';

/**
 * Every approval's unsent reply, by the approval's id: what's picked and what's typed in
 * the reply box. Kept until its Send is accepted, through a reload, a new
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

function readAll(): ApprovalDraftState['drafts'] {
  const kept = storage();
  const drafts: ApprovalDraftState['drafts'] = {};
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

/** The last answer sent from each approval, while the app runs: Undo brings it back. */
const sentDrafts = new Map<string, ApprovalDraft>();

/**
 * After an accepted Send: clears the draft only if it is still what was sent, and says whether it
 * did. Words or picks changed while Send was pending stay (F-15). `text` is the reply as it went,
 * with the paths of its files, which Undo brings back too.
 */
export function clearSentDraft(id: string, sent: ApprovalDraft, text = sent.text): boolean {
  const same = sameDraft(approvalDraft(id), sent);
  if (same) {
    setApprovalDraft(id, null);
    sentDrafts.set(id, { ...sent, text });
  }
  return same;
}

/** After an accepted Undo: the approval gets back what was picked and typed, unless another answer was begun since. */
export function restoreSentDraft(id: string): void {
  const sent = sentDrafts.get(id);
  sentDrafts.delete(id);
  if (sent && isEmptyDraft(approvalDraft(id))) setApprovalDraft(id, sent);
}
