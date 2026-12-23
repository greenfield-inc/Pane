import * as Haptics from 'expo-haptics';

import { pickedAnswer, type ApprovalDraft } from '@shared/approvalReply';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { notifyAnswerCommand, type NotifyAnswer, type NotifyItem } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { useMachineNotifyCommand, useNotifyCommand, useUndoAnswer } from '@/features/notify/hooks';
import { isReply } from '@/features/notify/notifyQuestions';
import type { ApprovalReply } from '@/features/notify/replyDrafts';
import { toastFailure } from '@/ui';
import { dismissToast, showToast } from '@/ui/toast';

import { answeredLine } from './approvalRules';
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
 * then says who is reading it.
 */
export function useSendAnswer(item: NotifyItem, reply: Pick<ApprovalReply, 'read' | 'clear'>, machine: RemotePaneConnectionProfile | null = null) {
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
  const deliver = (answer: NotifyAnswer, sent: ApprovalDraft) => {
    command.mutateAsync([notifyAnswerCommand(item, answer)]).then(() => {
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
  const busy = command.isPending || taking.isPending;
  return {
    busy,
    /** Sends what the draft holds now. */
    send: () => {
      const { answer, sent } = reply.read();
      if (answer && !busy) deliver(answer, sent);
    },
    /** Sends these picks instead, with `text` as the reply; Undo brings back what the draft held. */
    sendPicks: (picks: string[], text = '') => {
      const answer = pickedAnswer(item, picks, text);
      if (answer && !busy) deliver(answer, reply.read().sent);
    },
    undo,
    undoing: taking.isPending,
  };
}
