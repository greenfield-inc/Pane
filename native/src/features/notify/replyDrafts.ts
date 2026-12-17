import { useSyncExternalStore } from 'react';

import { boxText, isEmptyDraft, needsText, notedAnswer, optionBox, parseStoredDraft, pickedWords, sameDraft, standingPicks, storedDraft, withBoxText, withPick, type ApprovalDraft, type ReplyBoxName } from '@shared/approvalReply';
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

/** Words of the person's own take the place of the pick on question `replaces`. */
function withoutPick(draft: ApprovalDraft, replaces: number | undefined): ApprovalDraft {
  return replaces === undefined || !draft.picks[replaces] ? draft : { ...draft, picks: draft.picks.map((pick, at) => (at === replaces ? '' : pick)) };
}

/**
 * The recordings and files on their way for one question's own words, and the pick they stand in for.
 * The pick is off while they are; if the last ends and nothing took its place, it goes back.
 */
interface UnderWay {
  open: number;
  box: ReplyBoxName;
  /** The draft with the pick the latest start took off. Gone once words landed for it, or a newer pick was made. */
  was?: ApprovalDraft;
  /** The person has typed in the box since. */
  typed: boolean;
}
const underWay = new Map<string, UnderWay>();
/** Picks that went back, untouched since: Retry takes such a one off again, but never one the person made. */
const putBack = new Set<string>();
/** The suggestion standing on each card, a new object for each tap, until it is taken off or typed over. */
const tapped = new Map<string, object>();
const questionOf = (card: string, at: number) => `${card}\n${at}`;

/** Words as the person types them. `asked` is the open question's title (`askedTitle`) they are for. */
export function setBoxText(card: string, box: ReplyBoxName, text: string, replaces?: number, asked?: string): void {
  const before = draftOf(card);
  for (const [question, started] of underWay) if (question.startsWith(`${card}\n`) && started.box === box) started.typed = Boolean(text.trim());
  if (box === 'reply' && text !== before.text) tapped.delete(card);
  const draft = withBoxText(text.trim() ? withoutPick(before, replaces) : before, box, text);
  setDraft(card, box === 'reply' ? writtenFor(draft, asked) : draft);
}

/** Where words or a file go. `replaces`: the question whose pick they stand in for. `asked`: an open question's title now. */
export interface LandingPlace {
  card: string;
  box: ReplyBoxName;
  replaces?: number;
  asked?: string;
}

/** One recording or file on its way. Each start ends once: in `land`, or in `end` when nothing came of it. */
export interface Landing {
  /** Adds to what the box holds. Never changes an option or a suggestion tapped since the start. */
  land: (add: (held: string) => string) => void;
  /** Nothing came of it: the pick it took off goes back, unless the person has answered anew. */
  end: () => void;
  /** Retry: on its way again, with everything chosen since its first start still later than it. */
  again: () => void;
}

/** Records what stands as a recording or a file starts. `item` is the approval as it is when asked for. */
export function startLanding({ card, box, replaces, asked }: LandingPlace, item: () => NotifyItem | undefined): Landing {
  const question = replaces === undefined ? null : questionOf(card, replaces);
  const suggestion = tapped.get(card);
  /** What this start took off, or found already off. */
  let took: ApprovalDraft | undefined;
  let open = false;
  const begin = (retried: boolean) => {
    open = true;
    if (question === null || replaces === undefined) return;
    const started = underWay.get(question) ?? { open: 0, box, typed: false };
    const before = draftOf(card);
    if (before.picks[replaces] && (!retried || putBack.has(question))) {
      started.was = before;
      started.box = box;
      started.typed = false;
      setDraft(card, withoutPick(before, replaces));
      putBack.delete(question);
      took = before;
    } else if (!retried) took = started.was;
    started.open += 1;
    underWay.set(question, started);
  };
  const finish = (landed: boolean) => {
    open = false;
    const started = question === null ? undefined : underWay.get(question);
    if (!started || question === null || replaces === undefined) return;
    if (landed && started.was === took) started.was = undefined;
    started.open -= 1;
    if (started.open > 0) return;
    underWay.delete(question);
    const { was, typed } = started;
    const draft = draftOf(card);
    if (!was || typed || draft.picks[replaces]) return;
    const now = item();
    // Picks made since on a newer version of the card stay: the old one joins them only where it still stands there.
    if (!draft.picks.some(Boolean) || draft.version === was.version) {
      const picks = Array.from({ length: Math.max(draft.picks.length, replaces + 1) }, (_, at) => (at === replaces ? was : draft).picks[at] ?? '');
      setDraft(card, { ...draft, picks, version: was.version });
    } else if (now && standingPicks(now, was)[replaces]) setDraft(card, withPick(now, draft, replaces, was.picks[replaces]));
    else return;
    putBack.add(question);
  };
  begin(false);
  return {
    land: add => {
      if (!open) return;
      const now = tapped.get(card);
      setDraft(card, withLanded(draftOf(card), box, add, asked, box === 'reply' && now !== undefined && now !== suggestion));
      finish(true);
    },
    end: () => { if (open) finish(false); },
    again: () => { if (!open) begin(true); },
  };
}

/** Empties a draft that went, unless something was typed or picked on it since. Says whether it did. */
export function clearSentDraft(card: string, sent: ApprovalDraft): boolean {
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

/** What is being asked about a card: a draft beside its answer's own. */
export const askCard = (card: string) => `${card}/ask`;

/** The approval a card of this computer is for: its answer's draft, or the question asked about it. */
export function itemOfCard(profileId: string, card: string, items: readonly NotifyItem[]): NotifyItem | undefined {
  return items.find(item => [cardOf(profileId, item.id), askCard(cardOf(profileId, item.id))].includes(card));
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
  /** Picks `label` on question `at`; '' clears it. Nothing is sent. Returns the box the pick asks for words in, if any. */
  pick: (at: number, label: string) => ReplyBoxName | null;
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
  const answerOf = (from: ApprovalDraft, going: string[]) => (override ? notedAnswer(item, going, pickedWords(item, going, from), from.text) : draftAnswer(item, going, from));
  return {
    card,
    picks,
    text: draft.text,
    draft,
    pick: (at, label) => {
      // The person's own choice now, so nothing on its way for this question puts an older one back.
      const started = underWay.get(questionOf(card, at));
      if (started) started.was = undefined;
      putBack.delete(questionOf(card, at));
      setDraft(card, withPick(item, draftOf(card), at, label));
      return needsText(item, at, label) ? optionBox(item, at, label) : null;
    },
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
