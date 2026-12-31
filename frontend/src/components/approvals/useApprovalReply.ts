import { canSendReply, carriedDraft, notedAnswer, partialSendLabel, standingPicks, withPick, type ApprovalDraft, type ReplyBoxName } from '../../../../shared/approvalReply';
import { submitCommand, timesSaid } from '../../../../shared/approvalTalk';
import { notifyAnswerCommand, type NotifyAnswerCommand, type NotifyCommentCommand, type NotifyItem } from '../../../../shared/types/notify';
import { approvalDraft, clearSentDraft, setApprovalDraft, setBoxText, useApprovalDrafts } from '../../stores/approvalDrafts';
import { useDictationStore } from '../../stores/dictationStore';

const NOTHING: ApprovalDraft = { picks: [], text: '' };

/** `timesSaid` on each card when words last went from it. */
const saidAt = new Map<string, number>();
export const noteSaid = (item: NotifyItem) => { saidAt.set(item.id, timesSaid(item)); };
/** Words went and the card doesn't show them yet, so a pick sent now would go as if nothing had been said. */
export const wordsGoing = (item: NotifyItem) => timesSaid(item) <= (saidAt.get(item.id) ?? -1);

export interface ApprovalReply {
  /** The draft's key: the card's id, or its own for an Override, which starts a new answer. */
  card: string;
  /** One label per question, '' where nothing is picked: only picks that still stand on this version. */
  picks: string[];
  text: string;
  /** Picks `label` on question `at`; '' clears it. Nothing is sent. */
  pick: (at: number, label: string) => void;
  /** Send has something to send, or will once this card's dictated words are in. */
  canSend: boolean;
  /** Words are being dictated into the box, so it will have some to send. */
  dictating: boolean;
  /** "Send 2 of 3 answers" while picks leave some questions unanswered; null otherwise. */
  partial: string | null;
  /**
   * Send, on a card one of whose boxes is taking dictation: the recording ends and the card's Send is
   * pressed again once the words are in. False when none is, so the caller sends now.
   */
  finishDictation: () => boolean;
  /** What Send sends now, and how to clear what was sent once it is accepted. */
  read: () => { command: NotifyAnswerCommand | NotifyCommentCommand | null; sent: ApprovalDraft };
  /** Clears what `read` gave to send. A card that comes back with an answer to words keeps its picks. */
  clearAfter: (command: NotifyAnswerCommand | NotifyCommentCommand, sent: ApprovalDraft, text?: string) => void;
  /** Whether the draft was still what was sent, and so is gone. `text` is the reply as it went, when files were added to it. */
  clear: (sent: ApprovalDraft, text?: string) => boolean;
}

/** The person's unsent reply to a card, the same on every screen that shows it. */
export function useApprovalReply(item: NotifyItem, override = false): ApprovalReply {
  const card = override ? `${item.id}:override` : item.id;
  const draft = carriedDraft(item, useApprovalDrafts((state) => state.drafts[card]) ?? NOTHING);
  const picks = standingPicks(item, draft);
  const dictating = useDictationStore((state) => dictatingBox(card, state) !== null);
  return {
    card,
    picks,
    text: draft.text,
    pick: (at, label) => {
      setApprovalDraft(card, withPick(item, carriedDraft(item, approvalDraft(card)), at, label));
    },
    dictating,
    partial: override ? null : partialSendLabel(item, picks, draft.text),
    canSend: dictating || (override ? notedAnswer(item, picks, draft.text) !== null : !wordsGoing(item) && canSendReply(item, picks, draft.text)),
    finishDictation: () => {
      const { finishAndSend, ...dictation } = useDictationStore.getState();
      const box = dictatingBox(card, dictation);
      return box !== null && finishAndSend(box);
    },
    read: () => {
      const sent = approvalDraft(card);
      const going = standingPicks(item, carriedDraft(item, sent));
      if (!override) return { command: wordsGoing(item) ? null : submitCommand(item, going, sent.text), sent };
      const answer = notedAnswer(item, going, sent.text);
      return { command: answer && notifyAnswerCommand(item, answer), sent };
    },
    clearAfter: (command, sent) => {
      if (command.type === 'answer') {
        clearSentDraft(card, sent);
        return;
      }
      if (command.text) noteSaid(item);
      if (approvalDraft(card).text === sent.text) setBoxText(card, 'reply', '');
    },
    clear: (sent, text) => clearSentDraft(card, sent, text),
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
