import { useSyncExternalStore } from 'react';

import { boxText, isEmptyDraft, notedAnswer, parseStoredDraft, sameDraft, standingPicks, storedDraft, withBoxText, withPick, type ApprovalDraft, type ReplyBoxName } from '@shared/approvalReply';
import type { NotifyAnswer, NotifyItem } from '@shared/types/notify';

import { useDaemon } from '@/daemon';
import { askedOtherwise, askedTitle, draftAnswer, joined, withLanded, withSuggestion, writtenFor } from '@/features/approvals/answerInPlace';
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

/** The suggestion standing on each card, a new object for each tap, until it is taken off or typed over. */
const tapped = new Map<string, object>();

/** Words as the person types them. `asked` is the open question's title (`askedTitle`) they are for. */
export function setBoxText(card: string, box: ReplyBoxName, text: string, asked?: string): void {
  const before = draftOf(card);
  if (box === 'reply' && text !== before.text) tapped.delete(card);
  const draft = withBoxText(before, box, text);
  setDraft(card, box === 'reply' ? writtenFor(draft, asked) : draft);
}

/** Where words or a file go. `asked`: an open question's title now. */
export interface LandingPlace {
  card: string;
  box: ReplyBoxName;
  asked?: string;
}

/** One recording or file on its way. Each start ends once: in `land`, or in `end` when nothing came of it. */
export interface Landing {
  /** Adds to what the box holds. Never changes a suggestion tapped since the start. */
  land: (add: (held: string) => string) => void;
  end: () => void;
  /** Retry: on its way again. */
  again: () => void;
}

/** Records what stands as a recording or a file starts. */
export function startLanding({ card, box, asked }: LandingPlace): Landing {
  const suggestion = tapped.get(card);
  let open = true;
  return {
    land: add => {
      if (!open) return;
      open = false;
      const now = tapped.get(card);
      setDraft(card, withLanded(draftOf(card), box, add, asked, box === 'reply' && now !== undefined && now !== suggestion));
    },
    end: () => { open = false; },
    again: () => { open = true; },
  };
}

/** Empties a draft that went, unless something was typed or picked on it since. Says whether it did. */
function clearSentDraft(card: string, sent: ApprovalDraft): boolean {
  if (!sameDraft(draftOf(card), sent)) return false;
  tapped.delete(card);
  setDraft(card, NOTHING);
  return true;
}

/** Dictated words, after what the box holds. */
export const addWords = (words: string) => (held: string) => [held.trimEnd(), words].filter(Boolean).join(' ');
/** A copied file's path on the asker's computer, on its own line. */
export const addPath = (path: string) => (held: string) => [held.trimEnd(), path].filter(Boolean).join('\n');

/** The draft key of an approval on a machine. */
export const cardOf = (profileId: string, itemId: string) => `approval/${profileId}/${itemId}`;
const OVERRIDE = '/override';

/** The approval a card of this computer is for. */
export function itemOfCard(profileId: string, card: string, items: readonly NotifyItem[]): NotifyItem | undefined {
  return items.find(item => cardOf(profileId, item.id) === card);
}

/** Whether a card of this computer can still be answered. An Override is for one already answered, so its own never closes. */
export function cardIsOpen(profileId: string, card: string, items: readonly NotifyItem[]): boolean {
  return card.endsWith(OVERRIDE) || itemOfCard(profileId, card, items)?.state === 'waiting';
}

/** The last answer sent from each card: the computer holds it a few seconds for Undo, which brings it back. */
const sentDrafts = new Map<string, ApprovalDraft>();

/** An Undo was taken: the card gets back what was picked and typed on it, with whatever landed on it since. */
export function restoreSentDraft(profileId: string, itemId: string): void {
  const card = cardOf(profileId, itemId);
  const sent = sentDrafts.get(card);
  sentDrafts.delete(card);
  if (!sent) return;
  const since = draftOf(card);
  const boxes = new Set([...Object.keys(sent.words ?? {}), ...Object.keys(since.words ?? {})]);
  setDraft(card, {
    ...since,
    ...sent,
    picks: Array.from({ length: Math.max(sent.picks.length, since.picks.length) }, (_, at) => sent.picks[at] || since.picks[at] || ''),
    text: joined(sent.text, since.text),
    ...(boxes.size ? { words: Object.fromEntries([...boxes].map(box => [box, joined(sent.words?.[box], since.words?.[box])])) } : {}),
  });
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
  /** Picks `label` on question `at`; '' clears it. Nothing is sent. */
  pick: (at: number, label: string) => void;
  /** Fills an open question with a suggestion, or takes it off ('') and brings back what was typed before it. */
  suggest: (label: string) => void;
  /** The open question was reworded after the reply was written: it waits for an edit, or for `keep`. */
  changed: boolean;
  keep: () => void;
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
  const answerOf = (from: ApprovalDraft, going: string[]) => (override ? notedAnswer(item, going, from.text) : draftAnswer(item, going, from));
  return {
    card,
    picks,
    text: draft.text,
    draft,
    pick: (at, label) => setDraft(card, withPick(item, draftOf(card), at, label)),
    suggest: label => {
      if (label) tapped.set(card, {});
      else tapped.delete(card);
      setDraft(card, withSuggestion(item, draftOf(card), label));
    },
    changed: !override && askedOtherwise(item, draft),
    keep: () => setDraft(card, writtenFor(draftOf(card), askedTitle(item))),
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
