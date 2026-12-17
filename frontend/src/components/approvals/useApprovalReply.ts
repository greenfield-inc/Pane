import { canSendReply, notedAnswer, pickedAnswer, standingPicks, withPick, type ApprovalDraft, type ReplyBoxName } from '../../../../shared/approvalReply';
import type { NotifyAnswer, NotifyItem } from '../../../../shared/types/notify';
import { approvalDraft, clearSentDraft, setApprovalDraft, useApprovalDrafts } from '../../stores/approvalDrafts';
import { useDictationStore } from '../../stores/dictationStore';
import { recommendedAnswer } from './approvalCard';

const NOTHING: ApprovalDraft = { picks: [], text: '' };

export interface ApprovalReply {
  /** The draft's key: the card's id, or its own for an Override, which starts a new answer. */
  card: string;
  /** One label per question, '' where nothing is picked: only picks that still stand on this version. */
  picks: string[];
  text: string;
  /** Picks `label` on question `at`; '' clears it. Nothing is sent. */
  pick: (at: number, label: string) => void;
  /** What ⇧↩ would pick now (`recommendedAnswer`): the recommended options, the questions without one, or null once an answer is started. */
  recommended: ReturnType<typeof recommendedAnswer>;
  /** ⇧↩: picks each question's recommended option on a card with no pick or words yet. Nothing is sent. */
  pickRecommended: () => void;
  /** Send has something to send, or will once this card's dictated words are in. */
  canSend: boolean;
  /**
   * Send, on a card one of whose boxes is taking dictation: the recording ends and the card's Send is
   * pressed again once the words are in. False when none is, so the caller sends now.
   */
  finishDictation: () => boolean;
  /** The answer as it stands now, and how to clear what was sent once it is accepted. */
  read: () => { answer: NotifyAnswer | null; sent: ApprovalDraft };
  /** Whether the draft was still what was sent, and so is gone. */
  clear: (sent: ApprovalDraft) => boolean;
}

/** The person's unsent reply to a card, the same on every screen that shows it. */
export function useApprovalReply(item: NotifyItem, override = false): ApprovalReply {
  const card = override ? `${item.id}:override` : item.id;
  const draft = useApprovalDrafts((state) => state.drafts[card]) ?? NOTHING;
  const picks = standingPicks(item, draft);
  const dictating = useDictationStore((state) => dictatingBox(card, state) !== null);
  const recommended = recommendedAnswer(item, picks, draft.text);
  const answerOf = override ? notedAnswer : pickedAnswer;
  return {
    card,
    picks,
    text: draft.text,
    pick: (at, label) => {
      setApprovalDraft(card, withPick(item, approvalDraft(card), at, label));
    },
    recommended,
    pickRecommended: () => {
      if (recommended && 'picks' in recommended) recommended.picks.forEach((label, at) => setApprovalDraft(card, withPick(item, approvalDraft(card), at, label)));
    },
    canSend: dictating || (override ? notedAnswer(item, picks, draft.text) !== null : canSendReply(item, picks, draft.text)),
    finishDictation: () => {
      const { finishAndSend, ...dictation } = useDictationStore.getState();
      const box = dictatingBox(card, dictation);
      return box !== null && finishAndSend(box);
    },
    read: () => {
      const sent = approvalDraft(card);
      const going = standingPicks(item, sent);
      return { answer: answerOf(item, going, sent.text), sent };
    },
    clear: (sent) => clearSentDraft(card, sent),
  };
}

/** What dictation knows a card's box by. */
export function replyBoxId(card: string, box: ReplyBoxName): string {
  return `approval:${card}/${box}`;
}

/** The card's reply box, as dictation knows it, when dictation is writing into it. */
function dictatingBox(card: string, { phase, panelId }: Pick<ReturnType<typeof useDictationStore.getState>, 'phase' | 'panelId'>): string | null {
  return phase !== 'idle' && panelId !== null && replyBoxId(card, 'reply') === panelId ? panelId : null;
}
