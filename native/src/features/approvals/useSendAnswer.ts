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

/** How long a computer holds an answer before its agent gets it (NOTIFY_UNDO_MS in its notifyQueue.ts). */
export const UNDO_MS = 3_000;

/** Each sent answer's toast, so an Undo on its card takes it away too. */
const sentToasts = new Map<string, number>();

function dismissSent(itemId: string): void {
  const toast = sentToasts.get(itemId);
  if (toast !== undefined) dismissToast(toast);
  sentToasts.delete(itemId);
}

/**
 * Sends an answer, from the Approvals list, an approval's page or its card in a Session, to the
 * computer that holds it (`machine`: another saved one; null: the one the phone is on). A toast says
 * what went, with Undo for as long as that computer holds it. A typed reply has no Undo: the card
 * then says who is reading it.
 */
export function useSendAnswer(item: NotifyItem, reply: Pick<ApprovalReply, 'read' | 'clear'>, machine: RemotePaneConnectionProfile | null = null) {
  const here = useNotifyCommand();
  const there = useMachineNotifyCommand(machine);
  const command = machine ? there : here;
  const taking = useUndoAnswer(machine);
  const undo = () => {
    dismissSent(item.id);
    taking.mutateAsync(item.id).catch((error: unknown) => toastFailure('Couldn’t undo', error));
  };
  const deliver = (answer: NotifyAnswer, sent: ApprovalDraft) => {
    command.mutateAsync([notifyAnswerCommand(item, answer)]).then(() => {
      // The draft is kept for the computer the phone is on. What was typed there is done with; Undo brings it back.
      if (!machine) reply.clear(sent);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (isReply(answer)) return;
      const toast = showToast({ message: answeredLine(item, answer), tone: 'success', duration: UNDO_MS, action: { label: 'Undo', onPress: undo } });
      sentToasts.set(item.id, toast);
      // A sheet opening over the toast starts its time again; its Undo must not outlast the computer's hold.
      setTimeout(() => { if (sentToasts.get(item.id) === toast) dismissSent(item.id); }, UNDO_MS);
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
    /** Sends these picks instead; Undo brings back what the draft held. */
    sendPicks: (picks: string[]) => {
      const answer = pickedAnswer(item, picks);
      if (answer && !busy) deliver(answer, reply.read().sent);
    },
    undo,
    undoing: taking.isPending,
  };
}
