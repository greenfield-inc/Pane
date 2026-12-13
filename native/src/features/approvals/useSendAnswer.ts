import * as Haptics from 'expo-haptics';
import { AccessibilityInfo, Platform } from 'react-native';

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

/** How often a sent answer looks whether its row has scrolled in or out of view. */
const LOOK_MS = 200;

/** Ends each sent answer's toast, so an Undo on its card takes it away too. */
const sentToasts = new Map<string, () => void>();
const dismissSent = (itemId: string) => sentToasts.get(itemId)?.();

/** The list's rows by approval, each saying whether its own Undo is on screen now. */
const undoRows = new Map<string, () => boolean>();
export function offersUndo(itemId: string, onScreen: () => boolean): () => void {
  undoRows.set(itemId, onScreen);
  return () => { if (undoRows.get(itemId) === onScreen) undoRows.delete(itemId); };
}

/** Says what went, with Undo, until the computer stops holding it. One Undo at a time: the toast shows only while the row's is out of sight. */
function showSent(itemId: string, message: string, undo: () => void): void {
  dismissSent(itemId);
  const until = Date.now() + UNDO_MS;
  let toast: number | undefined;
  const hide = () => { if (toast !== undefined) dismissToast(toast); toast = undefined; };
  const look = () => {
    const left = until - Date.now();
    if (left <= 0) end();
    else if (undoRows.get(itemId)?.()) hide();
    else toast ??= showToast({ message, tone: 'success', duration: left, action: { label: 'Undo', onPress: undo } });
  };
  const timer = setInterval(look, LOOK_MS);
  const end = () => { clearInterval(timer); hide(); sentToasts.delete(itemId); };
  sentToasts.set(itemId, end);
  look();
  // The toast would have said it. Android reads the row's own line.
  if (toast === undefined && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
}

/**
 * Sends an answer, from the Approvals list, an approval's page or its card in a Session, to the
 * computer that holds it (`machine`: another saved one; null: the one the phone is on). Its row on the
 * list, or else a toast, says what went, with Undo for as long as that computer holds it. A typed reply has no Undo: the card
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
    /** Sends these picks instead; Undo brings back what the draft held. */
    sendPicks: (picks: string[]) => {
      const answer = pickedAnswer(item, picks);
      if (answer && !busy) deliver(answer, reply.read().sent);
    },
    undo,
    undoing: taking.isPending,
  };
}
