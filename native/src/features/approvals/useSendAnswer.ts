import * as Haptics from 'expo-haptics';

import type { ApprovalDraft } from '@shared/approvalReply';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { notifyAnswerCommand, type NotifyAnswer, type NotifyItem } from '@shared/types/notify';

import { useNotifyCommand } from '@/features/notify/hooks';
import { isReply } from '@/features/notify/notifyQuestions';
import type { ApprovalReply } from '@/features/notify/replyDrafts';
import { toastFailure } from '@/ui';
import { dismissToast, showToast } from '@/ui/toast';

/** How long a computer holds an answer before its agent gets it (NOTIFY_UNDO_MS in its notifyQueue.ts). */
const UNDO_MS = 3_000;

/** Each sent answer's toast, so an Undo on its card takes it away too. */
const sentToasts = new Map<string, number>();

function dismissSent(itemId: string): void {
  const toast = sentToasts.get(itemId);
  if (toast !== undefined) dismissToast(toast);
  sentToasts.delete(itemId);
}

/**
 * Sends an answer from a card in a Session. A toast says it went, with Undo for as long as the
 * computer holds it. A typed reply has no Undo: the card then says who is reading it.
 */
export function useSendAnswer(item: NotifyItem, reply: Pick<ApprovalReply, 'read' | 'clear'>) {
  const command = useNotifyCommand();
  const undo = () => {
    dismissSent(item.id);
    command.mutateAsync([{ type: 'undo', id: item.id }]).catch((error: unknown) => toastFailure('Couldn’t undo', error));
  };
  const deliver = (answer: NotifyAnswer, sent: ApprovalDraft) => {
    command.mutateAsync([notifyAnswerCommand(item, answer)]).then(() => {
      reply.clear(sent);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (isReply(answer)) return;
      const toast = showToast({ message: `Sent to ${item.source.session?.name ?? item.source.name}`, tone: 'success', duration: UNDO_MS, action: { label: 'Undo', onPress: undo } });
      sentToasts.set(item.id, toast);
      // A sheet opening over the toast starts its time again; its Undo must not outlast the computer's hold.
      setTimeout(() => { if (sentToasts.get(item.id) === toast) dismissSent(item.id); }, UNDO_MS);
    }, (error: unknown) => {
      // The connection dropped with the answer on its way: the computer may have it.
      if (error instanceof RemoteUnconfirmedResultError) toastFailure('Pane couldn’t confirm your answer arrived. The card shows it once it has', undefined);
      else toastFailure('Your answer wasn’t sent', error);
    });
  };
  return {
    busy: command.isPending,
    /** Sends what the draft holds now. */
    send: () => {
      const { answer, sent } = reply.read();
      if (answer && !command.isPending) deliver(answer, sent);
    },
    /** Sends these picks instead; Undo brings back what the draft held. */
    sendPicks: (picks: string[]) => {
      if (!command.isPending) deliver({ picks }, reply.read().sent);
    },
    undo,
  };
}
