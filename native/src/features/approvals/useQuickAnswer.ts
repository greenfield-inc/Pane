import * as Haptics from 'expo-haptics';

import { pickedAnswer } from '@shared/approvalReply';
import { notifyAnswerCommand, type NotifyItem } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { useMachineNotifyCommand, useNotifyCommand } from '@/features/notify/hooks';
import { useApprovalReply } from '@/features/notify/replyDrafts';
import { failureHaptic, toastFailure } from '@/ui';
import { dismissToast, showToast } from '@/ui/toast';

import { approvalFrom } from './approvalRules';

/** How long a computer holds an answer before its agent gets it (NOTIFY_UNDO_MS in its notifyQueue.ts). */
const UNDO_MS = 3_000;

/**
 * One tap on the list answers an approval with one of its options, on the machine that holds it
 * (`machine`: another saved one; null: the one the phone is on). Undo takes it back for as long as
 * the computer holds it.
 */
export function useQuickAnswer(item: NotifyItem, machine: RemotePaneConnectionProfile | null) {
  const here = useNotifyCommand();
  const there = useMachineNotifyCommand(machine);
  const command = machine ? there : here;
  const reply = useApprovalReply(item);
  const undo = () => {
    command.mutateAsync([{ type: 'undo', id: item.id }]).catch((error: unknown) => toastFailure('Couldn’t undo', error));
  };
  return {
    busy: command.isPending,
    send: (label: string) => {
      const answer = pickedAnswer(item, [label]);
      if (!answer || command.isPending) return;
      const { sent } = reply.read();
      command.mutateAsync([notifyAnswerCommand(item, answer)]).then(() => {
        // What was typed on it here is done with; Undo brings it back.
        if (!machine) reply.clear(sent);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        const toast = showToast({ message: `Sent to ${approvalFrom(item)}`, tone: 'success', duration: UNDO_MS, action: { label: 'Undo', onPress: undo } });
        setTimeout(() => dismissToast(toast), UNDO_MS);
      }, (error: unknown) => {
        failureHaptic();
        toastFailure('Your answer wasn’t sent', error);
      });
    },
  };
}
