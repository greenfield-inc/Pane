import * as Haptics from 'expo-haptics';
import { AccessibilityInfo } from 'react-native';

import { pickedAnswer, type ApprovalDraft } from '@shared/approvalReply';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { notifyAnswerCommand, type NotifyAnswer, type NotifyItem } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { useApprovalState, useMachineNotifyCommand, useNotifyCommand, useUndoAnswer } from '@/features/notify/hooks';
import { isReply } from '@/features/notify/notifyQuestions';
import type { ApprovalReply } from '@/features/notify/replyDrafts';
import { toastFailure } from '@/ui';
import { dismissToast, showToast } from '@/ui/toast';

import { answeredLine } from './approvalRules';
import { undoInView } from './undoInView';

/** How long a computer holds an answer before its agent gets it (NOTIFY_UNDO_MS in its notifyQueue.ts). */
export const UNDO_MS = 3_000;

/** How often a sent answer looks whether its own Undo came into view or left it. The first look gives a page or card the time to draw it. */
const LOOK_MS = 100;

/** Less than this is too short to read a toast and tap its Undo, so none comes up. */
const WORTH_SHOWING_MS = 500;

/** Ends each sent answer's toast, so an Undo on its card takes it away too. */
const sentToasts = new Map<string, () => void>();
const dismissSent = (itemId: string) => sentToasts.get(itemId)?.();

/** Says what went, with Undo, until the computer stops holding it. One Undo at a time: the toast shows only while the one on the approval's row, page or card is out of sight. `stateNow` reads the approval's state where the phone can: once the answer is no longer held, it ends early. */
function showSent(itemId: string, message: string, undo: () => void, stateNow: () => NotifyItem['state'] | undefined): void {
  dismissSent(itemId);
  const until = Date.now() + UNDO_MS;
  let toast: number | undefined;
  let said = false;
  let wasSent = false;
  const hide = () => { if (toast !== undefined) dismissToast(toast); toast = undefined; };
  const look = () => {
    const left = until - Date.now();
    const sent = stateNow() === 'sent';
    // A list that couldn't be read again still says waiting, so only one that said sent can say it's over.
    if (left <= 0 || (wasSent && !sent)) return end();
    wasSent = sent;
    if (undoInView(itemId)) {
      hide();
      // A toast is read out; without one, this says it.
      if (!said && left >= WORTH_SHOWING_MS) AccessibilityInfo.announceForAccessibility(`${message}${/[.!?]$/.test(message) ? '' : '.'} You can undo it for three seconds.`);
    } else if (left >= WORTH_SHOWING_MS) toast ??= showToast({ message, tone: 'success', duration: left, action: { label: 'Undo', onPress: undo } });
    said = true;
  };
  const timer = setInterval(look, LOOK_MS);
  const end = () => { clearInterval(timer); hide(); sentToasts.delete(itemId); };
  sentToasts.set(itemId, end);
}

/**
 * Sends an answer, from the Approvals list, an approval's page or its card in a Session, to the
 * computer that holds it (`machine`: another saved one; null: the one the phone is on). Its row, page or
 * card, or else a toast, says what went, with Undo for as long as that computer holds it. A typed reply has no Undo: the card
 * then says who is reading it.
 */
export function useSendAnswer(item: NotifyItem, reply: Pick<ApprovalReply, 'read' | 'clear'>, machine: RemotePaneConnectionProfile | null = null) {
  const here = useNotifyCommand();
  const there = useMachineNotifyCommand(machine);
  const command = machine ? there : here;
  const taking = useUndoAnswer(machine);
  const stateNow = useApprovalState();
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
      showSent(item.id, answeredLine(item, answer), undo, () => (machine ? undefined : stateNow(item.id)));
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
