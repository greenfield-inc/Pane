import { useSyncExternalStore } from 'react';

import { boxText, isEmptyDraft, needsText, notedAnswer, optionBox, parseStoredDraft, pickedWords, sameDraft, standingPicks, storedDraft, withBoxText, withBoxWords, withPick, type ApprovalDraft, type ReplyBoxName } from '@shared/approvalReply';
import type { NotifyAnswer, NotifyItem } from '@shared/types/notify';

import { useDaemon } from '@/daemon';
import { draftAnswer, landingBox, withSuggestion } from '@/features/approvals/answerInPlace';
import { composerDraftStore } from '@/features/composer/composerDrafts';

/**
 * What the person has picked and typed on an approval and not sent. Kept on this phone with the
 * composers' drafts, so it survives leaving the card, a restart and a new version of the card,
 * until its answer is accepted. A secret is never kept here.
 */
const NOTHING: ApprovalDraft = { picks: [], text: '' };

/** What a card's draft holds at this moment, which a component's last render may not have yet. */
export function draftOf(card: string): ApprovalDraft {
  return parseStoredDraft(composerDraftStore.read(card).text) ?? NOTHING;
}

function setDraft(card: string, draft: ApprovalDraft): void {
  composerDraftStore.update(card, isEmptyDraft(draft) ? '' : storedDraft(draft));
}

/** Words of the person's own take the place of the pick on question `replaces`. */
function withoutPick(draft: ApprovalDraft, replaces: number | undefined): ApprovalDraft {
  return replaces === undefined || !draft.picks[replaces] ? draft : { ...draft, picks: draft.picks.map((pick, at) => (at === replaces ? '' : pick)) };
}

/**
 * Takes the pick off question `at` as a recording or a file for its own words starts. What lands later
 * (`addBoxWords`, `addBoxPath`) leaves picks alone: one made since is the person's last word.
 */
export function clearPick(card: string, at: number): void {
  const draft = draftOf(card);
  if (draft.picks[at]) setDraft(card, withoutPick(draft, at));
}

export function setBoxText(card: string, box: ReplyBoxName, text: string, replaces?: number): void {
  setDraft(card, withBoxText(text.trim() ? withoutPick(draftOf(card), replaces) : draftOf(card), box, text));
}

/** Dictated words, after what the box holds. The card may be off screen by now: they are kept on it. */
export function addBoxWords(card: string, box: ReplyBoxName, words: string): void {
  const draft = draftOf(card);
  if (words) setDraft(card, withBoxWords(draft, landingBox(draft, box), words));
}

/** A copied file's path on the asker's computer, on its own line after what the box holds. */
export function addBoxPath(card: string, path: string, box: ReplyBoxName = 'reply'): void {
  const draft = draftOf(card);
  const landing = landingBox(draft, box);
  setDraft(card, withBoxText(draft, landing, [boxText(draft, landing).trimEnd(), path].filter(Boolean).join('\n')));
}

/** Empties a draft that went, unless something was typed or picked on it since. Says whether it did. */
export function clearSentDraft(card: string, sent: ApprovalDraft): boolean {
  if (!sameDraft(draftOf(card), sent)) return false;
  setDraft(card, NOTHING);
  return true;
}

const cardOf = (profileId: string, itemId: string) => `approval/${profileId}/${itemId}`;
const OVERRIDE = '/override';

/** What is being asked about a card: a draft beside its answer's own. */
export const askCard = (card: string) => `${card}/ask`;

/** Whether a card of this computer can still be answered. An Override is for one already answered, so its own never closes. */
export function cardIsOpen(profileId: string, card: string, items: readonly NotifyItem[]): boolean {
  return card.endsWith(OVERRIDE) || items.some(item => item.state === 'waiting' && [cardOf(profileId, item.id), askCard(cardOf(profileId, item.id))].includes(card));
}

/** The last answer sent from each card: the computer holds it a few seconds for Undo, which brings it back. */
const sentDrafts = new Map<string, ApprovalDraft>();

/** An Undo was taken: the card gets back what was picked and typed on it, unless something new is there. */
export function restoreSentDraft(profileId: string, itemId: string): void {
  const card = cardOf(profileId, itemId);
  const sent = sentDrafts.get(card);
  sentDrafts.delete(card);
  if (sent && isEmptyDraft(draftOf(card))) setDraft(card, sent);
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
  text: string;
  /** Everything picked and typed, by box. */
  draft: ApprovalDraft;
  /** Picks `label` on question `at`; '' clears it. Nothing is sent. Returns the box the pick asks for words in, if any. */
  pick: (at: number, label: string) => ReplyBoxName | null;
  /** Fills an open question with a suggestion, or takes it off ('') and brings back what was typed before it. */
  suggest: (label: string) => void;
  canSend: boolean;
  /** The answer as it stands now, and how to clear what was sent once it is accepted. */
  read: () => { answer: NotifyAnswer | null; sent: ApprovalDraft };
  clear: (sent: ApprovalDraft) => void;
}

/** The person's unsent reply to a card, the same on every screen that shows it. */
export function useApprovalReply(item: NotifyItem, override = false): ApprovalReply {
  const { profile } = useDaemon();
  const card = `${cardOf(profile.id, item.id)}${override ? OVERRIDE : ''}`;
  const draft = useReplyDraft(card);
  const picks = standingPicks(item, draft);
  const answerOf = (from: ApprovalDraft, going: string[]) => (override ? notedAnswer(item, going, pickedWords(item, going, from), from.text) : draftAnswer(item, going, from));
  return {
    card,
    picks,
    text: draft.text,
    draft,
    pick: (at, label) => {
      setDraft(card, withPick(item, draftOf(card), at, label));
      return needsText(item, at, label) ? optionBox(item, at, label) : null;
    },
    suggest: label => setDraft(card, withSuggestion(item, draftOf(card), label)),
    canSend: answerOf(draft, picks) !== null,
    read: () => {
      const sent = draftOf(card);
      return { answer: answerOf(sent, standingPicks(item, sent)), sent };
    },
    // Words or picks changed while the send was on its way stay.
    clear: sent => {
      if (clearSentDraft(card, sent)) sentDrafts.set(card, sent);
    },
  };
}
