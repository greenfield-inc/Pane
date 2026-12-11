import { useSyncExternalStore } from 'react';

import { canSendReply, isEmptyDraft, notedAnswer, parseStoredDraft, pickedAnswer, pickedWords, sameDraft, standingPicks, storedDraft, withBoxText, withBoxWords, withPick, type ApprovalDraft, type ReplyBoxName } from '@shared/approvalReply';
import type { NotifyAnswer, NotifyItem } from '@shared/types/notify';

import { useDaemon } from '@/daemon';
import { composerDraftStore } from '@/features/composer/composerDrafts';

/**
 * What the person has picked and typed on an approval and not sent. Kept on this phone with the
 * composers' drafts, so it survives leaving the card, a restart and a new version of the card,
 * until its answer is accepted. A secret is never kept here.
 */
const NOTHING: ApprovalDraft = { picks: [], text: '' };

function draftOf(card: string): ApprovalDraft {
  return parseStoredDraft(composerDraftStore.read(card).text) ?? NOTHING;
}

function setDraft(card: string, draft: ApprovalDraft): void {
  composerDraftStore.update(card, isEmptyDraft(draft) ? '' : storedDraft(draft));
}

export function setBoxText(card: string, box: ReplyBoxName, text: string): void {
  setDraft(card, withBoxText(draftOf(card), box, text));
}

/** Dictated words, after what the box holds. The card may be off screen by now: they are kept on it. */
export function addBoxWords(card: string, box: ReplyBoxName, words: string): void {
  if (words) setDraft(card, withBoxWords(draftOf(card), box, words));
}

/** A copied file's path on the asker's computer, on its own line after what the box holds. */
export function addBoxPath(card: string, path: string): void {
  const draft = draftOf(card);
  setDraft(card, withBoxText(draft, 'reply', [draft.text.trimEnd(), path].filter(Boolean).join('\n')));
}

export function useReplyDraft(card: string): ApprovalDraft {
  // The store's snapshot is the saved text, which keeps its identity between changes.
  const saved = useSyncExternalStore(listener => composerDraftStore.subscribe(card, listener), () => composerDraftStore.read(card).text);
  return parseStoredDraft(saved) ?? NOTHING;
}

export interface ApprovalReply {
  /** The draft's key: the card on its computer, or its own for an Override, which starts a new answer. */
  card: string;
  picks: string[];
  words: string[];
  text: string;
  /** Picks `label` on question `at`; '' clears it. Nothing is sent. */
  pick: (at: number, label: string) => void;
  canSend: boolean;
  /** The answer as it stands now, and how to clear what was sent once it is accepted. */
  read: () => { answer: NotifyAnswer | null; sent: ApprovalDraft };
  clear: (sent: ApprovalDraft) => void;
}

/** The person's unsent reply to a card, the same on every screen that shows it. */
export function useApprovalReply(item: NotifyItem, override = false): ApprovalReply {
  const { profile } = useDaemon();
  const card = `approval/${profile.id}/${item.id}${override ? '/override' : ''}`;
  const draft = useReplyDraft(card);
  const picks = standingPicks(item, draft);
  const words = pickedWords(item, picks, draft);
  return {
    card,
    picks,
    words,
    text: draft.text,
    pick: (at, label) => setDraft(card, withPick(item, draftOf(card), at, label)),
    canSend: override ? notedAnswer(item, picks, words, draft.text) !== null : canSendReply(item, picks, words, draft.text),
    read: () => {
      const sent = draftOf(card);
      const going = standingPicks(item, sent);
      return { answer: (override ? notedAnswer : pickedAnswer)(item, going, pickedWords(item, going, sent), sent.text), sent };
    },
    // Words or picks changed while the send was on its way stay.
    clear: sent => { if (sameDraft(draftOf(card), sent)) setDraft(card, NOTHING); },
  };
}
