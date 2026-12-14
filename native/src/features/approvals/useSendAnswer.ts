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
import { answerTaken, answerUndone, undoLeft, UNDO_MS, WORTH_OFFERING_MS } from './undoTime';

/** How often a sent answer looks whether its own Undo came into view or left it. The first look gives a page or card the time to draw it. */
const LOOK_MS = 100;

/** How long “Couldn’t undo” stays. The answer stands and nothing is left to do, so unlike other failures it closes by itself, off the list under it. */
const NOT_UNDONE_MS = 6_000;

/** Ends each sent answer's toast, so an Undo on its card takes it away too. */
const sentToasts = new Map<string, () => void>();
const dismissSent = (itemId: string) => sentToasts.get(itemId)?.();

/** Says what went, with Undo, until the computer stops holding it. One Undo at a time: the toast shows only while the one on the approval's row, page or card is out of sight. `stateNow` reads the approval's state where the phone can: once the answer is no longer held, it ends early. Too late for an Undo, it only says what went. */
function showSent(itemId: string, message: string, undo: () => void, stateNow: () => NotifyItem['state'] | undefined): void {
  dismissSent(itemId);
  const until = Date.now() + undoLeft(itemId);
  let toast: number | undefined;
  let said = false;
  let wasSent = false;
  const hide = () => { if (toast !== undefined) dismissToast(toast); toast = undefined; };
  const look = () => {
    const left = until - Date.now();
    const state = stateNow();
    const over = state === 'answered' || state === 'expired';
    if (!said && (over || left < WORTH_OFFERING_MS)) {
      end();
      showToast({ message, tone: 'success' });
      return;
    }
    // A list that couldn't be read again still says waiting, so that means undone only after it said sent.
    if (left <= 0 || over || (wasSent && state !== 'sent')) return end();
    wasSent = state === 'sent';
    if (undoInView(itemId)) {
      hide();
      // A toast is read out; without one, this says it.
      if (!said) AccessibilityInfo.announceForAccessibility(`${message}${/[.!?]$/.test(message) ? '' : '.'} You can undo it for ${left > UNDO_MS / 2 ? 'three seconds' : 'a moment'}.`);
    } else if (left >= WORTH_OFFERING_MS) toast ??= showToast({ message, tone: 'success', duration: left, action: { label: 'Undo', onPress: undo } });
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
  const taken = () => answerTaken(item.id);
  const here = useNotifyCommand(taken);
  const there = useMachineNotifyCommand(machine, taken);
  const command = machine ? there : here;
  const taking = useUndoAnswer(machine);
  const stateNow = useApprovalState(machine);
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
      showSent(item.id, answeredLine(item, answer), undo, () => stateNow(item.id));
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
