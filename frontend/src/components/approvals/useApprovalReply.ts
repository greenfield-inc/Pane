import { canSendReply, notedAnswer, pickedAnswer, standingPicks, withPick, type ApprovalDraft } from '../../../../shared/approvalReply';
import type { NotifyAnswer, NotifyItem } from '../../../../shared/types/notify';
import { approvalDraft, clearSentDraft, setApprovalDraft, useApprovalDrafts } from '../../stores/approvalDrafts';
import { useDictationStore } from '../../stores/dictationStore';

const NOTHING: ApprovalDraft = { picks: [], text: '' };
const NO_WORDS: string[] = [];

export interface ApprovalReply {
  /** The draft's key: the card's id, or its own for an Override, which starts a new answer. */
  card: string;
  /** One label per question, '' where nothing is picked: only picks that still stand on this version. */
  picks: string[];
  words: string[];
  text: string;
  /** Picks `label` on question `at`; '' clears it. Nothing is sent. */
  pick: (at: number, label: string) => void;
  /** Send has something to send, or will once this card's dictated words are in. */
  canSend: boolean;
  /** The answer as it stands now, and how to clear what was sent once it is accepted. */
  read: () => { answer: NotifyAnswer | null; sent: ApprovalDraft };
  /** Whether the draft was still what was sent, and so is gone. */
  clear: (sent: ApprovalDraft) => boolean;
}

/** The person's unsent reply to a card, the same on every screen that shows it. */
export function useApprovalReply(item: NotifyItem, override = false): ApprovalReply {
  const card = override ? `${item.id}:override` : item.id;
  const draft = useApprovalDrafts((state) => state.drafts[card]) ?? NOTHING;
  const dictating = useCardDictating(card);
  const picks = standingPicks(item, draft);
  const words = draft.words ?? NO_WORDS;
  const answerOf = override ? notedAnswer : pickedAnswer;
  return {
    card,
    picks,
    words,
    text: draft.text,
    pick: (at, label) => {
      setApprovalDraft(card, withPick(item, approvalDraft(card), at, label));
    },
    canSend: dictating || (override ? notedAnswer(item, picks, words, draft.text) !== null : canSendReply(item, picks, words, draft.text)),
    read: () => {
      const sent = approvalDraft(card);
      return { answer: answerOf(item, standingPicks(item, sent), sent.words, sent.text), sent };
    },
    clear: (sent) => clearSentDraft(card, sent),
  };
}

const boxPrefix = (card: string) => `approval:${card}/`;

/** What dictation knows a card's box by. */
export function replyBoxId(card: string, box: string | number): string {
  return `${boxPrefix(card)}${box}`;
}

function useCardDictating(card: string): boolean {
  return useDictationStore((state) => state.phase !== 'idle' && (state.panelId?.startsWith(boxPrefix(card)) ?? false));
}

/**
 * Send on a card that is taking dictation, in any of its boxes: the recording ends and the card
 * sends once the words are in. False when it isn't, so the caller sends now.
 */
export function finishCardDictation(card: string): boolean {
  const { phase, panelId, finishAndSend } = useDictationStore.getState();
  return phase !== 'idle' && panelId !== null && panelId.startsWith(boxPrefix(card)) && finishAndSend(panelId);
}
