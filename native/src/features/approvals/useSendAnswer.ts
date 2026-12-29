import * as Haptics from 'expo-haptics';

import { joined, standingPicks, type ApprovalDraft } from '@shared/approvalReply';
import { submitCommand, submittedLine, timesSaid } from '@shared/approvalTalk';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { NotifyAnswerCommand, NotifyCommentCommand, NotifyItem } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { useMachineNotifyCommand, useNotifyCommand, useUndoAnswer } from '@/features/notify/hooks';
import { isReply } from '@/features/notify/notifyQuestions';
import { carried, draftOf, setBoxText, type ApprovalReply } from '@/features/notify/replyDrafts';
import { toastFailure } from '@/ui';
import { dismissToast, showToast } from '@/ui/toast';

import { answeredLine } from './approvalRules';
import { commentGoing, useCommentGoing, useCommentsGoing } from './commentsGoing';
import { answerTaken, answerUndone, undoLeft, WORTH_OFFERING_MS } from './undoTime';

/** How long “Couldn’t undo” stays. The answer stands and nothing is left to do, so unlike other failures it closes by itself, off the list under it. */
const NOT_UNDONE_MS = 6_000;

/** Ends each sent answer's toast, so a second send of the same approval replaces it. */
const sentToasts = new Map<string, number>();
const dismissSent = (itemId: string) => {
  const toast = sentToasts.get(itemId);
  if (toast !== undefined) dismissToast(toast);
  sentToasts.delete(itemId);
};

/** One toast says what went, with Undo for as long as the computer holds it (D-653); too late for an Undo, it only says what went. */
function showSent(itemId: string, message: string, undo: () => void): void {
  dismissSent(itemId);
  const left = undoLeft(itemId);
  if (left < WORTH_OFFERING_MS) return void showToast({ message, tone: 'success' });
  sentToasts.set(itemId, showToast({ message, tone: 'success', duration: left, action: { label: 'Undo', onPress: undo } }));
}

/**
 * Sends an answer, from the Approvals list, an approval's page or its card in a Session, to the
 * computer that holds it (`machine`: another saved one; null: the one the phone is on). A toast says
 * what went, with Undo for as long as that computer holds it. A typed reply has no Undo: the card
 * then says who is reading it. On a computer that takes comments, words go with Submit as a
 * submission its agent answers first, and `comment` leaves the card with the person.
 */
export function useSendAnswer(item: NotifyItem, reply: Pick<ApprovalReply, 'card' | 'read' | 'clear'>, machine: RemotePaneConnectionProfile | null = null) {
  const taken = () => answerTaken(item.id);
  const here = useNotifyCommand(taken);
  const there = useMachineNotifyCommand(machine, taken);
  const command = machine ? there : here;
  const taking = useUndoAnswer(machine);
  const undo = () => {
    dismissSent(item.id);
    taking.mutateAsync(item.id).then(() => answerUndone(item.id), (error: unknown) => {
      // With no reply the Undo may have worked: that one stays until the person has read it.
      toastFailure('Couldn’t undo', error, error instanceof RemoteUnconfirmedResultError ? undefined : NOT_UNDONE_MS);
    });
  };
  /** Empties the reply box, unless something was typed in it since. */
  const clearWords = (sent: ApprovalDraft) => { if (draftOf(reply.card).text === sent.text) setBoxText(reply.card, 'reply', ''); };
  const deliver = (going: NotifyAnswerCommand | NotifyCommentCommand, sent: ApprovalDraft) => {
    command.mutateAsync([going]).then(() => {
      if (going.type === 'comment') {
        if (going.text) useCommentsGoing.setState({ [item.id]: { text: going.text, after: timesSaid(item) } });
        // The card comes back with its picks as they were.
        if (!machine) clearWords(sent);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        showToast({ message: submittedLine(item), tone: 'success' });
        return;
      }
      const { answer } = going;
      // The draft is kept for the computer the phone is on. What was typed there is done with; Undo brings it back.
      if (!machine) reply.clear(sent);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (isReply(answer)) return;
      showSent(item.id, answeredLine(item, answer), undo);
    }, (error: unknown) => {
      // The connection dropped with the answer on its way: the computer may have it.
      if (error instanceof RemoteUnconfirmedResultError) toastFailure('Pane couldn’t confirm your answer arrived. The approval shows it once it has', undefined);
      else toastFailure('Your answer wasn’t sent', error);
    });
  };
  const sending = command.isPending || taking.isPending;
  // A pick sent while the person's words are on their way could reach the computer first, and be the answer.
  const busy = useCommentGoing(item) !== undefined || sending;
  const waits = () => sending || commentGoing(item) !== undefined;
  return {
    /** An answer or its Undo is on its way. */
    sending,
    /** That, or a comment is: nothing more goes until the card shows it. */
    busy,
    /** Sends what the draft holds now. */
    send: () => {
      const { sent } = reply.read();
      const going = submitCommand(item, standingPicks(item, carried(item, sent)), sent.text);
      if (going && !waits()) deliver(going, sent);
    },
    /** Sends these picks instead, with `text` as the reply; Undo brings back what the draft held. */
    sendPicks: (picks: string[], text = '') => {
      const going = submitCommand(item, picks, text);
      if (going && !waits()) deliver(going, reply.read().sent);
    },
    /** Sends what the reply box holds as a comment. It shows in the talk at once; the box gets it back if it is refused. */
    comment: () => {
      const { sent } = reply.read();
      const text = sent.text.trim();
      if (!text || waits()) return;
      clearWords(sent);
      useCommentsGoing.setState({ [item.id]: { text, after: timesSaid(item) } });
      command.mutateAsync([{ type: 'comment', id: item.id, text, version: item.version ?? 1 }])
        .then(() => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success), (error: unknown) => {
          setBoxText(reply.card, 'reply', joined(sent.text, draftOf(reply.card).text));
          useCommentsGoing.setState({ [item.id]: undefined });
          if (error instanceof RemoteUnconfirmedResultError) toastFailure('Pane couldn’t confirm your comment arrived. The approval shows it once it has', undefined);
          else toastFailure('Your comment wasn’t sent', error);
        });
    },
    undo,
    undoing: taking.isPending,
  };
}
